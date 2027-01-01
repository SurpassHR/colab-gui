.PHONY: test test-backend test-frontend test-desktop build build-backend build-frontend build-desktop dev

test: test-backend test-frontend test-desktop

test-backend:
	cd backend && go test -race ./...

test-frontend:
	cd frontend && pnpm test

test-desktop:
	cd desktop && pnpm test

build: build-backend build-frontend build-desktop

build-backend:
	cd backend && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o bin/colab-gui-server ./cmd/colab-gui-server

build-frontend:
	cd frontend && pnpm build

build-desktop:
	cd desktop && pnpm build

dev: build-backend build-frontend build-desktop
	cd desktop && pnpm start
