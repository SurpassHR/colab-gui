.PHONY: test test-backend test-frontend test-desktop build build-backend build-frontend build-desktop dev install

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

install: build
	@if [ "$$(uname -s)" = "Darwin" ]; then \
		ARCH="$$(uname -m)"; \
		if [ "$$ARCH" = "arm64" ]; then FLAG="--arm64"; OUT="release/mac-arm64/Colab GUI.app"; \
		else FLAG="--x64"; OUT="release/mac/Colab GUI.app"; fi; \
		cd desktop && pnpm exec electron-builder --mac --dir $$FLAG --publish never && \
		rm -rf "/Applications/Colab GUI.app" && \
		cp -R "$$OUT" "/Applications/Colab GUI.app" && \
		xattr -cr "/Applications/Colab GUI.app"; \
	elif [ "$$(uname -s)" = "Linux" ]; then \
		cd desktop && pnpm exec electron-builder --linux --dir --publish never && \
		rm -rf "$$HOME/.local/opt/colab-gui" && \
		mkdir -p "$$HOME/.local/opt" "$$HOME/.local/bin" && \
		cp -R release/linux-unpacked "$$HOME/.local/opt/colab-gui" && \
		ln -sf "$$HOME/.local/opt/colab-gui/colab-gui-desktop" "$$HOME/.local/bin/colab-gui"; \
	else \
		echo "make install is currently supported on macOS and Linux only"; exit 1; \
	fi
