import { useEffect, useState } from 'react';
import { Cpu } from 'lucide-react';
import type { Accelerator } from '../api/types';
import { ModalDialog } from '../components/ModalDialog';
import { useDemo } from '../demo/mockStore';

interface NewSessionModalProps {
  open: boolean;
  defaultAccountId: string;
  onClose: () => void;
}

const ACCELERATORS: Array<{ id: Accelerator; label: string; rate: string }> = [
  { id: 'CPU', label: 'CPU', rate: '0.07 CU/hr' },
  { id: 'T4', label: 'T4 GPU', rate: '1.96 CU/hr' },
  { id: 'L4', label: 'L4 GPU', rate: '4.82 CU/hr' },
  { id: 'G4', label: 'G4 GPU', rate: '6.45 CU/hr' },
  { id: 'A100', label: 'A100 GPU', rate: '11.77 CU/hr' },
  { id: 'H100', label: 'H100 GPU', rate: '18.40 CU/hr' },
  { id: 'V5E1', label: 'TPU v5e-1', rate: '3.12 CU/hr' },
  { id: 'V6E1', label: 'TPU v6e-1', rate: '6.80 CU/hr' },
];

export function NewSessionModal({ open, defaultAccountId, onClose }: NewSessionModalProps) {
  const { accounts, createSession } = useDemo();
  const [accountId, setAccountId] = useState(defaultAccountId || accounts[0]?.id || '');
  const [name, setName] = useState('exp-demo');
  const [accelerator, setAccelerator] = useState<Accelerator>('T4');
  const [highMem, setHighMem] = useState(false);

  useEffect(() => {
    if (open && defaultAccountId) setAccountId(defaultAccountId);
  }, [open, defaultAccountId]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!accountId) return;
    createSession(accountId, name, accelerator, highMem);
    onClose();
  };

  return (
    <ModalDialog
      open={open}
      title="申请新的 Colab 会话"
      subtitle="调用 colab --auth=adc --config <account>/sessions.json new。"
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">所属 Google 账号</label>
            <select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="h-9 w-full rounded-md border border-border-strong bg-canvas px-2.5 text-xs text-text-primary focus:border-amber-accent focus:outline-none"
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.email} ({a.usage.paidComputeUnitsBalance.toFixed(1)} CU)
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">会话名称</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="train-a100"
              className="h-9 w-full rounded-md border border-border-strong bg-canvas px-3 font-mono text-xs text-text-primary focus:border-amber-accent focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-text-secondary">加速器规格</label>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {ACCELERATORS.map((item) => {
              const selected = accelerator === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setAccelerator(item.id)}
                  className={`rounded-md border px-2.5 py-2 text-left transition-colors ${
                    selected
                      ? 'border-amber-accent bg-amber-soft text-text-primary'
                      : 'border-border-subtle bg-canvas text-text-secondary hover:border-border-strong hover:text-text-primary'
                  }`}
                >
                  <div className="font-mono text-xs font-semibold">{item.label}</div>
                  <div className="mt-0.5 text-[10.5px] tabular-nums text-text-muted">{item.rate}</div>
                </button>
              );
            })}
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between rounded-md border border-border-subtle bg-canvas/70 px-3 py-2.5 text-xs">
          <div>
            <div className="font-medium text-text-primary">请求 High-RAM 高内存规格</div>
            <div className="text-[11px] text-text-muted">需要 Colab Pro / Pro+ 权益（L4 / TPU 忽略此项）</div>
          </div>
          <input
            type="checkbox"
            checked={highMem}
            onChange={(e) => setHighMem(e.target.checked)}
            className="h-4 w-4 accent-amber-accent"
          />
        </label>

        <div className="flex items-center justify-end gap-2 border-t border-border-subtle pt-3">
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-md px-3 text-xs text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            取消
          </button>
          <button
            type="submit"
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-amber-accent px-3.5 text-xs font-semibold text-[#111419] transition-opacity hover:opacity-90"
          >
            <Cpu className="h-3.5 w-3.5" />
            申请会话
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
