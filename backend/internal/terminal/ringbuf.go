package terminal

import "sync"

const DefaultRingBufferSize = 256 * 1024

type RingBuffer struct {
	mu      sync.Mutex
	buf     []byte
	cap     int
	head    int
	full    bool
	written uint64
}

func NewRingBuffer(capacity int) *RingBuffer {
	if capacity <= 0 {
		capacity = DefaultRingBufferSize
	}
	return &RingBuffer{
		buf: make([]byte, capacity),
		cap: capacity,
	}
}

func (r *RingBuffer) Write(p []byte) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(p) >= r.cap {
		copy(r.buf, p[len(p)-r.cap:])
		r.head = 0
		r.full = true
		r.written += uint64(len(p))
		return len(p)
	}
	r.written += uint64(len(p))
	end := r.head + len(p)
	if end <= r.cap {
		copy(r.buf[r.head:], p)
		r.head = end % r.cap
		if end == r.cap {
			r.full = true
		}
	} else {
		first := r.cap - r.head
		copy(r.buf[r.head:], p[:first])
		copy(r.buf[0:], p[first:])
		r.head = len(p) - first
		r.full = true
	}
	return len(p)
}

func (r *RingBuffer) Bytes() []byte {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.full {
		out := make([]byte, r.head)
		copy(out, r.buf[:r.head])
		return out
	}
	out := make([]byte, r.cap)
	n := copy(out, r.buf[r.head:])
	copy(out[n:], r.buf[:r.head])
	return out
}

func (r *RingBuffer) Len() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.full {
		return r.cap
	}
	return r.head
}

func (r *RingBuffer) Written() uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.written
}

// ReadFrom returns bytes written after the absolute offset. Offsets older than
// the retained window are clamped to the oldest available byte.
func (r *RingBuffer) ReadFrom(offset uint64) ([]byte, uint64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	all := r.bytesLocked()
	oldest := r.written - uint64(len(all))
	if offset < oldest {
		offset = oldest
	}
	if offset >= r.written {
		return nil, r.written
	}
	start := int(offset - oldest)
	out := make([]byte, len(all)-start)
	copy(out, all[start:])
	return out, r.written
}

func (r *RingBuffer) bytesLocked() []byte {
	if !r.full {
		out := make([]byte, r.head)
		copy(out, r.buf[:r.head])
		return out
	}
	out := make([]byte, r.cap)
	n := copy(out, r.buf[r.head:])
	copy(out[n:], r.buf[:r.head])
	return out
}
