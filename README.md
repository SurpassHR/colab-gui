# Colab GUI Workbench

面向多 Google 账号的 Colab 桌面端开发工作台（macOS 与 Linux Niri Wayland），底层由单一 Go 守护进程调度 `google-colab-cli`，并通过标准 HTTP REST + WebSocket/SSE API 为后续独立 Web GUI 模式预留清晰接口。

## 核心能力

- **多 Google 账号彻底隔离**：使用 `colab --auth=adc --config <account>/sessions.json` 与 `GOOGLE_APPLICATION_CREDENTIALS=<account>/adc.json`，不依赖系统钥匙串单账号凭证。
- **Compute Units 额度与速率监控**：按账号展示余额、消耗速率（CU/hr）、活跃分配数及预估可用时长（60 秒缓存 + 会话启停即时刷新）。
- **网页授权挂载 Google Drive + 浏览器 Cookie 快速导入**：桌面端按账号隔离 Chromium 分区（`persist:account-<id>`），支持扫描 Chrome / Chromium / Brave / Edge / Firefox Profile 定向导入 Google 域 Cookie，并在需要时一键回退至独立外部 Chrome/Chromium 配置目录。
- **单连接 SSH 多路复用**：每个 Colab 会话仅建立 1 条 `colab ssh --proxy-mode` 复用 `ssh.Client`（自动使用或生成 `ed25519` 密钥），统一承载：
  - 持久可重连的交互式 SSH 终端（256 KB 环形输出缓冲）
  - 类 VS Code 的端口自动发现与动态 TCP 端口转发（默认 `127.0.0.1`，可切换 `0.0.0.0`）
  - 远端 VM 资源监控（CPU / 内存 / GPU / 显存 / 硬盘）与 Colab VM 内部网络速率/延迟探测
  - MCP 控制接口：agent 可通过 Streamable HTTP 或 stdio 桥接管理会话、终端、文件、端口与监控

## MCP（Agent 控制）

后端启动后会在配置目录写入 `desktop.json`（含 MCP URL 与访问 token，权限 `0600`）。

- **Streamable HTTP（推荐）**：客户端直接连接 `desktop.json` 中的 `url`（`http://127.0.0.1:<port>/mcp`），请求头带 `Authorization: Bearer <token>`。
- **stdio 桥接（仅支持 stdio 的客户端）**：先启动 colab-gui（桌面端或 `colab-gui-server`），再配置：

```json
{
  "mcpServers": {
    "colab-gui": {
      "command": "/path/to/colab-gui-server",
      "args": ["--mcp-stdio"]
    }
  }
}
```

工具命名统一为 `colab_*`，覆盖账号、会话（含远端会话接管）、命令执行、持久终端、端口转发、文件读写、遥测、Drive 挂载与设置。破坏性操作（删除账号/文件、停止会话）需要显式传入 `confirm: true`。
- **侧边树状文件管理**：懒加载浏览 `/content` 与 `/content/drive`，支持拖拽上传与右键 / `⋯` 菜单下载、复制路径、删除。
- **可拖拽模块化布局**：基于 Dockview 的 5 类独立面板（账号与会话、远端文件、SSH 终端、端口转发、资源与网络），固定为 `IDE 双栏` 布局，并为各面板设置最小宽高约束以保证内容完整显示。

## 前置依赖

- `google-colab-cli`（已验证 `0.8.1`，位于 `PATH` 或 `~/.local/bin/colab`）
- Go `1.24+`
- Node.js `20+` 与 `pnpm`

## 常用命令

```bash
# 运行全部单元测试（Go -race + Frontend + Desktop）
make test

# 构建全部产物（Go 后端二进制 + 前端静态资源 + Electron 主进程）
make build

# 启动桌面端应用
make dev

# 构建并安装本机应用（macOS 安装到 /Applications/Colab GUI.app）
make install

# 仅在浏览器中预览前端 Demo（Mock 模式）
cd frontend && pnpm dev
```

## Linux（Niri / Wayland）说明

Electron 主进程在 Linux 下自动启用 Wayland 支持（`--ozone-platform-hint=auto` 与 `UseOzonePlatform,WaylandWindowDecorations`），不依赖 WebKitGTK 或 X11。

## 目录结构

- `backend/` — Go 后端（单二进制，暴露标准 HTTP REST / WebSocket / SSE API，预留 `--host` 与 `--token` 供未来 Web GUI 模式复用）
- `frontend/` — React 19 + TypeScript + Vite + Tailwind CSS v4 + Dockview + xterm.js
- `desktop/` — 轻量 Electron 外壳（本地拉起 Go 后端、按账号隔离浏览器窗口与 Cookie 注入）
- `docs/superpowers/` — 设计文档与实现计划

## 发布与自动更新

推送形如 `v<version>` 的 Git Tag 会触发 `.github/workflows/release.yml`，在 macOS（x64 / arm64）、Linux（x64）与 Windows（x64 NSIS）构建 Electron 安装包、`latest-mac.yml` / `latest-linux.yml` 更新元数据，并自动创建 GitHub Release。

```bash
git tag v0.2.0
git push origin v0.2.0
```

已安装的应用启动时会自动检查 GitHub Release（之后每 6 小时检查一次）。检测到新版本后会显示更新提示，点击「立即更新」即可下载并在完成后自动重启安装。macOS 未签名构建更新时可能需要在系统设置中允许打开应用；Windows 安装与自动更新由 NSIS 安装包支持。

如通过浏览器下载的 macOS 安装包（未配置 Apple Developer ID 签名与公证）在首次打开时提示「已损坏，无法打开」，可执行以下命令移除隔离属性后再打开：

```bash
xattr -cr "/Applications/Colab GUI.app"
```
