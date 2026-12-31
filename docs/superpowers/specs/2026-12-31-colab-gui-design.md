# Colab GUI 工作台设计文档

- **日期**：2026-12-31
- **状态**：待审阅（Draft for Approval）
- **目标仓库**：`/Users/xmsthc/Projects/Code/colab-gui`

---

## 1. 背景与意图

在日常使用 Google Colab（尤其是同时管理多个 Google 账号）时，现有工具存在明显割裂：

- **`google-colab-cli`** 擅长快速申请 CPU/GPU/TPU 会话并通过交互式 SSH 命令行操作，但在挂载 Google Drive（`colab drivemount`）时体验很差——在当前实测的 `0.8.1` 版本中，它默认将单一 OAuth 凭证存放在系统钥匙串且共用同一份 `sessions.json`，同时挂载授权只能拉起系统默认浏览器，多账号场景下极易因浏览器主账号不匹配导致 `credentials-propagation` HTTP 400 失败；在无桌面 Linux 上也容易受系统钥匙串锁定影响。
- **网页版 Colab** 挂载 Google Drive 很顺畅，但缺少交互式 SSH 命令行工作流。

**Colab GUI** 的目标是将两者融合成一个统一、模块化的开发者工作台：通过 Go 后端统一调度 `google-colab-cli` 并做好多账号隔离，结合可靠的网页授权挂载 Google Drive、可重连的交互式 SSH 终端、类 VS Code 的端口转发、侧边树状文件管理和实时资源监控。**首版聚焦桌面端应用（macOS 与 Linux Niri）**，同时保持前后端完全通过标准 HTTP/WebSocket 通信、桌面能力与业务逻辑解耦，为后续按需扩展无桌面 Linux 的独立 Web GUI 预留干净接口。

---

## 2. 目标、非目标与反目标

### 2.1 核心目标（Goals — v1）
1. **多 Google 账号并发管理与额度可视**：支持添加、存储、切换和并发操作多个 Google 账号，账号间凭证与会话状态彻底隔离，并实时展示每个账号的 **Compute Units 余额、当前消耗速率（CU/hr）与活跃实例数**，方便按额度选号开新会话。
2. **CLI 驱动的会话生命周期管理**：按账号创建（CPU / GPU: `T4`, `L4`, `G4`, `A100`, `H100` / TPU: `V5E1`, `V6E1` / High-RAM）、列出、查看状态、重启内核、打开对应网页版 Colab（`colab url`）以及停止会话。
3. **可靠的网页认证挂载 Google Drive 与快速登录**：
   - 在任意运行中的会话上触发 `colab drivemount` 并实时拦截授权链接。
   - 桌面端自动在该账号专属的隔离浏览器窗口中打开授权页，确保登录态与当前 CLI 账号严格一致，完成授权后自动或一键恢复凭证传递并挂载 `/content/drive`。
   - 支持从系统已安装的浏览器（Chrome / Chromium / Brave / Edge / Firefox）按 Profile 定向导入 Google 域 Cookie 到对应账号的内置隔离浏览器，免去重复输密码与 2FA，实现快速认证。
4. **持久可重连的交互式 SSH 终端**：支持同时开启多个（甚至跨账号的）交互式 SSH 终端标签或分屏；界面刷新或连接重连时，Go 后端保持底层终端会话存活并保留滚动输出，重连后原样接上。
5. **类 VS Code 的端口转发（Port Forwarding）**：支持自动发现 Colab VM 中用户进程监听的 TCP 端口（如 TensorBoard、Gradio、Streamlit、FastAPI、Vite 等），一键转发或手动添加任意远端端口到本地端口，并支持复制地址、在浏览器打开以及动态启停。
6. **侧边树状文件管理**：展示远端 `/content`（挂载 Drive 后包含 `/content/drive`）目录树，支持本地拖拽文件直接上传到目标目录，以及右键菜单下载文件（附带复制路径、删除、刷新等基础操作）。
7. **实时状态监控**：
   - 远端 Colab VM：CPU 使用率、内存占用、GPU 型号/利用率/显存占用、硬盘已用/总量。
   - 账号计算单元（Compute Units）：余额、每小时消耗速率（CU/hr）、活跃分配数及预估剩余可用时长。
   - 本机网络：本机实时上下行网速、到 Colab 服务（`colab.research.google.com`）的连通状态与延迟（ms）。
8. **可拖拽停靠的模块化布局**：账号与会话、SSH 终端、树状文件管理、端口转发、实时监控五个模块均可自由拖拽停靠、分屏、合并成标签页或折叠，并提供 3 套内置一键预设布局（自动记住用户自定义排版）。
9. **为后续 Web GUI 预留清晰接口**：所有业务能力（账号、会话、挂载、终端、端口转发、文件、监控）均通过 Go 后端标准 HTTP REST + WebSocket API 提供，不绑定 Electron 专属 IPC；桌面端仅通过最小适配层承接隔离浏览器窗口能力，后续增加独立 Web GUI 无需重构核心前后端。

### 2.2 首版非目标（Non-Goals for v1）
- **首版不交付独立 Web GUI 运行模式**：不在首版打包 `embed.FS` 静态网页托管、独立远程登录鉴权页或 Web 端手动粘贴授权码流程，但保留全部后端 HTTP/WebSocket 契约与前端桌面适配层抽象，后续随时可加。
- **不在首版实现桌面端直连远端 Linux 的 Go 后端**：首版桌面端仅管理并连接本地拉起的 Go 后端。
- **不重新实现完整的 Jupyter Notebook 单元格编辑器**：需要网页 Notebook 交互时，直接通过 `colab url` 打开对应会话的网页版 Colab。
- **不原生在 Windows 上托管 `google-colab-cli`**：上游 `google-colab-cli` 当前仅官方支持 macOS 和 Linux。
- **不提供用户自定义 OAuth Client JSON 配置流程**（设计默认项）：首版直接复用已安装 `google-colab-cli` 内置的公开 OAuth 客户端配置，避免引入额外的本地回调服务和复杂配置界面。
- **不整包拷贝浏览器完整 User Data 目录、首版不支持 Safari Cookie 导入**（设计默认项）：不同 Chromium 主版本间直接拷贝完整用户目录易损坏且体积庞大并带入无关网站隐私数据，因此首版仅定向导入 Google/Colab/Drive 域 Cookie；Safari 受 macOS TCC“完全磁盘访问权限”限制，暂不纳入首版。
- **不做多用户 SaaS / 团队权限系统**：定位为个人开发者本地工作台。

### 2.3 反目标（Anti-Goals，出现即视为设计失败）
- **桌面端挂载 Drive 仍直接丢给系统默认浏览器**：违背桌面端解决多账号串号的核心价值。
- **依赖 `colab` 默认全局单钥匙串或共用 `sessions.json`**：会导致切账号互相覆盖或环境异常。
- **多终端、端口转发、监控各自独立建立 `colab ssh` 连接**：Colab 服务端对单个 Runtime 限制并发 SSH 连接数（实测源码上限 1–5，超出直接返回 `HTTP 429 already-active-session`），必须复用单一 SSH 连接。
- **把核心业务逻辑写死在 Electron IPC 里**：会破坏未来扩展独立 Web GUI 的接口预留。
- **服务端本身依赖重型 Python Web 运行时**：后端守护进程必须是单一编译型 Go 二进制（仅以子进程方式调用本机已装的 `colab` CLI）。
- **在 Linux Niri（Wayland）下依赖脆弱的 WebKitGTK 或强假设 X11**：必须原生兼容 Wayland。

---

## 3. 运行环境与外部依赖约束

- **首版目标系统**：macOS（Apple Silicon / Intel）、Linux 桌面环境（Wayland，重点兼容 Niri 合成器）。
- **后续预留环境**：无桌面 Linux（后续启用独立 Web GUI 模式时，Windows 与其他设备可直接浏览器访问）。
- **外部 CLI 依赖**：本机已安装 `google-colab-cli`（已基于本机 `0.8.1` 源码验证接口），`colab` 可执行文件位于 `PATH` 或通过配置项指定路径。

---

## 4. 已确定的架构与技术栈

### 4.1 总体拓扑（首版桌面端 + 预留 Web GUI 接口）

```text
[ 首版：桌面端应用（macOS / Linux Niri） ]
  Electron 轻量外壳
    ├── 主进程：自动拉起本地 Go 后端（仅监听 127.0.0.1 回环端口）
    ├── 隔离授权窗口：按账号绑定独立 Chromium Partition（+ 独立 Chrome Profile 回退）
    └── 渲染进程：React 工作台 UI，全部业务经 HTTP REST + WebSocket 访问 Go 后端
                  （仅隔离授权窗口 / 打开外部网页通过可选的 DesktopBridge 适配层调用）

[ 后续按需扩展：Web GUI 模式（接口已预留） ]
  Go 后端额外挂载前端静态资源 + 远程访问 Token 鉴权，前端检测无 DesktopBridge 时切回浏览器授权提示即可上线
```

### 4.2 技术栈选型（已确定）
- **核心后端（`backend/`）**：**Go**（1.24+），编译为单二进制，对外暴露标准 HTTP REST + WebSocket API。
  - SSH 多路复用与端口转发：`golang.org/x/crypto/ssh`（基于单个 `colab ssh --proxy-mode` 通道承载多 PTY 终端、动态 TCP 端口转发与轻量监控探针）。
  - 交互式子进程 PTY：`github.com/creack/pty`（驱动交互式 `colab drivemount`）。
  - 本机网络采样：`github.com/shirou/gopsutil/v4/net`。
- **前端界面（`frontend/`）**：**React + TypeScript + Vite + Tailwind CSS**。
  - 交互式终端：`@xterm/xterm` + `@xterm/addon-fit` + `@xterm/addon-web-links`（可选 WebGL 加速）。
  - 模块化可拖拽停靠布局：`dockview`（`dockview-react`）。
  - 桌面能力适配层：前端通过统一的 `PlatformBridge` 接口调用隔离网页授权，首版对接 Electron `preload`，无 Electron 环境时自然降级为普通浏览器模式（为 Web GUI 预留）。
- **桌面端外壳（`desktop/`）**：**Electron（TypeScript）**，仅做轻量外壳。
  - Linux 下启用原生 Wayland 支持（适配 Niri 合成器，如 `--ozone-platform-hint=auto` / Wayland 运行参数）。
  - 仅通过受控 `preload` 暴露最小桌面能力（`isDesktop`、按账号打开隔离授权窗口 / 打开网页 Colab 窗口、切换独立 Chrome 回退模式）。

---

## 5. 核心机制详细设计

### 5.1 多账号隔离机制（兼容 `google-colab-cli 0.8.1`）

已核验 `google-colab-cli 0.8.1` 的 `auth.py`、`state.py`、`commands/automation.py`、`commands/ssh.py`：
- `--auth=adc` 会通过 `GOOGLE_APPLICATION_CREDENTIALS` 加载标准 `authorized_user` JSON，**完全不触碰 OS 钥匙串**（彻底避开单钥匙串多账号冲突，也天然兼容未来的无桌面 Linux）。
- `--config <path>` 按账号完全隔离 `sessions.json` 及其文件锁。

**本地目录结构**（根目录默认 `~/.config/colab-gui/`，支持环境变量 `COLAB_GUI_CONFIG_DIR` 覆盖，目录权限 `0700`，敏感文件权限 `0600`）：
```text
~/.config/colab-gui/
├── settings.json                     # 应用配置（代理、colab 路径、默认挂载点等）
├── accounts.json                     # 账号索引：{ id, email, displayName, avatarUrl, createdAt }
├── ssh/
│   └── id_ed25519(.pub)              # 若用户无 ~/.ssh/id_ed25519|id_ecdsa 时自动生成（Colab 拒绝 RSA）
└── accounts/
    └── <account_id>/
        ├── adc.json                  # authorized_user OAuth 凭证（仅后端可读，绝不下发前端）
        ├── sessions.json             # 传给 `colab --config` 的独立会话文件
        └── browser-profile/          # （回退模式使用）外部独立 Chrome/Chromium 用户目录
```

**OAuth 客户端配置来源（设计默认项）**：
- Go 后端在首次添加账号时，通过本机 `colab` 可执行文件首行 shebang 指向的 Python 解释器动态读取已安装的 `colab_cli/oauth_config.json`（兼容 `uv`、`pipx`、`venv`、`conda`、`pip` 等全部安装方式），**不在代码仓库中硬编码任何 OAuth Client Secret**。

**添加账号流程**（标准 REST 接口，天然兼容未来 Web GUI）：
1. 前端调用 `POST /api/accounts/auth/start`，Go 后端按 `colab_cli.auth.PUBLIC_SCOPES` 与重定向地址 `https://sdk.cloud.google.com/applicationdefaultauthcode.html` 生成授权 URL 与临时 `accountDraftId`。
2. 桌面端通过 `PlatformBridge` 在 `persist:account-<id>` 隔离窗口中打开授权 URL（同时为后续 Drive 挂载预热同账号 Cookie）；用户完成授权并复制授权码（或在 Electron 落地页自动提取授权码）提交至 `POST /api/accounts/auth/complete`。
3. Go 后端用授权码换取 `refresh_token`，调用 Google `userinfo` 接口获取邮箱与头像，写入 `<account_id>/adc.json` 并登记到 `accounts.json`。
4. 后续该账号下所有 `colab` 子进程均以如下方式调用：
   - 环境变量：`GOOGLE_APPLICATION_CREDENTIALS=<dir>/adc.json` + 代理环境变量
   - 参数：`colab --auth=adc --config <dir>/sessions.json <subcommand> ...`

### 5.2 Google Drive 网页认证挂载流程

1. 用户在某运行中会话点击**挂载 Drive**（默认路径 `/content/drive`，支持修改），调用 `POST /api/accounts/:id/sessions/:name/drivemount`。
2. Go 后端在 PTY 中启动 `colab --auth=adc --config <dir>/sessions.json drivemount -s <session> <path>`，创建临时 `mountJobId` 并流式解析输出。
3. 分支处理（事件经统一 WebSocket/SSE 推送，保留给未来 Web GUI 复用）：
   - 若该会话/账号无需再次授权，`drivemount` 自动完成，后端推送 `drive_mounted` 事件。
   - 若输出中捕获到 Google Drive 授权 URL（`Google Drive Authorization needed` / `Please visit:` 后的 `https://...`），后端推送 `drive_auth_required { mountJobId, accountId, sessionName, email, authUrl }`：
     - **桌面端主策略（设计默认项）**：Electron 使用 `session.fromPartition("persist:account-" + accountId)` 打开独立 `BrowserWindow`（清理 UA 中的 `Electron/...` 标识以贴近标准 Chrome）访问 `authUrl`。用户在该账号已隔离的登录态下点击允许后，由前端触发（或自动检测回调完成后触发）`POST /api/mounts/:jobId/confirm`。
     - **桌面端回退策略（设计默认项）**：若遇到 Google 拒绝嵌入式窗口登录（`disallowed_useragent`）或账号启用了硬件 Passkey，用户在弹窗中可一键切换（或在设置中默认启用）**独立外部 Chrome/Chromium 配置模式**，即启动本机 Chrome/Chromium 并指定 `--user-data-dir=<account_dir>/browser-profile --app=<authUrl>`，同样保证按账号完全隔离 Cookie 且 100% 为原生浏览器环境。实现阶段第一步将先对 Electron 内置窗口登录 Google 做真机验证。
4. 收到 confirm 后，Go 后端向 `drivemount` 的 PTY 写入 `\n`，`colab` 完成 `credentials-propagation`（`dryrun=false`）并执行完毕；成功后后端推送挂载结果并通知文件树刷新 `/content/drive`。

#### 5.2.1 系统浏览器 Cookie 导入（快速认证）

为避免在内置隔离浏览器中反复输入 Google 账号密码与 2FA，添加账号或首次挂载 Drive 前，用户可点击**从系统浏览器导入登录态**：

1. **浏览器与 Profile 自动扫描**：在 macOS 和 Linux 上扫描常见浏览器的配置文件（**Chrome、Chromium、Brave、Edge、Firefox**）。对 Chromium 系浏览器读取 `Local State` 中的 `profile.info_cache`，展示每个 Profile 的名称与关联邮箱提示，方便用户精准挑选要绑定到哪个 Colab GUI 账号（支持不同 Chrome Profile 分别导入到不同 Colab GUI 账号）。
2. **安全快照与最小权限导入**：
   - 先将目标 Profile 的 Cookie SQLite 数据库复制到临时文件（避免与正在运行的浏览器争抢文件锁），导入完成后立即删除临时文件。
   - **Firefox**：直接读取 `cookies.sqlite`（无需钥匙串解密）。
   - **Chromium 系（Chrome / Chromium / Brave / Edge）**：通过系统标准安全接口读取解密密钥（macOS 经 Keychain `Safe Storage` 弹出标准系统授权提示；Linux 经 GNOME Keyring / KWallet 或默认回退密钥，绝不绕过系统权限检查），且**不落盘保存浏览器主密钥**。
   - **严格域名过滤**：仅提取与 Google 认证、Colab 和 Drive 相关的域名 Cookie（如 `.google.com`、`accounts.google.com`、`colab.research.google.com`、`drive.google.com`、`googleusercontent.com`），绝不导入网银或其他第三方网站 Cookie。
   - 经 Electron 主进程调用 `session.fromPartition("persist:account-" + accountId).cookies.set(...)` 写入对应账号的隔离分区。
3. **快速认证流程与降级说明**：
   - 导入后打开该账号的隔离窗口进行账号授权（获取 `adc.json`）或 Drive 挂载授权时，Google 账号已处于登录态，通常只需点一次“允许/继续”即可完成。
   - 若个别账号启用了 Google 设备绑定会话凭证（DBSC）或触发风控二次校验，内置隔离窗口会自动退回常规交互式确认流程，不影响后续使用。

### 5.3 单连接 SSH 多路复用总线与持久可重连终端

经核验 `colab_cli/commands/ssh.py`：
- Colab 仅接受 `ed25519` 或 `ecdsa` 公钥（拒绝 `ssh-rsa`），且对单个 Runtime 限制并发 WebSocket SSH 连接数（触发 `HTTP 429 already-active-session`）。
- **核心架构**：Go 后端为每个活跃的 `(accountId, sessionName)` 仅建立 **1 条**底层 `colab --auth=adc --config <dir>/sessions.json ssh --proxy-mode -s <session> --identity <ed25519Key>` 管道，并在其上通过 `golang.org/x/crypto/ssh` 维护单一复用的 `*ssh.Client`（自动保活与断线重建）。
- 同一条复用 SSH 连接承载三类能力，彻底避免 `HTTP 429`：
  1. **多路持久可重连 PTY 终端**（`sshClient.NewSession()` + `RequestPty` + `cd /content && exec $SHELL -l`）
  2. **动态 TCP 端口转发**（`sshClient.Dial("tcp", "127.0.0.1:<remotePort>")`）
  3. **轻量远端监控与监听端口发现探针**（`sshClient.NewSession()` 执行单次状态读取）

**持久终端管理 API 与行为**：
- `POST /api/terminals`：为指定 `(accountId, sessionName)` 创建持久终端，返回唯一 `terminalId`。
- `GET /api/terminals`：列出当前存活的所有后端终端实例（用于页面刷新、连接恢复或 Dockview 布局恢复时自动重挂）。
- `WS /api/ws/terminals/:terminalId`：挂载客户端流；连接建立时后端先回放该终端环形缓冲区中的历史输出（**设计默认项：默认 256 KB 环形缓冲**），再继续转发实时 PTY I/O，并通过 JSON 控制帧同步窗口尺寸变更（`{ type: "resize", cols, rows }` -> `sshSession.WindowChange`）。
- `DELETE /api/terminals/:terminalId`：显式终止该远端 SSH shell 会话并释放资源。
- **断线与刷新行为**：界面刷新或 WebSocket 断开时，Go 后端**仅解绑连接、不杀死远端 shell**；重连后无缝恢复历史输出与交互。前端 UI 明确区分“折叠/隐藏面板”与“关闭并终止终端进程”。

### 5.4 类 VS Code 的端口转发（Port Forwarding）

- **自动发现远端监听端口**：复用 SSH 连接上的周期探针读取 Colab VM 中正在监听的 TCP 端口及进程名（`ss -tlnp` / `/proc/net/tcp` + `/proc/net/tcp6`），过滤系统与 Colab 内部保留端口（如 `22`、Jupyter/Runtime 内核内部端口），实时将用户进程端口（如 `6006` TensorBoard、`7860` Gradio、`8000` FastAPI、`8501` Streamlit、`5173` Vite 等）推送到前端 **Ports（端口转发）**面板。
- **动态转发与管理**：
  - 支持在自动发现列表中**一键转发**，也支持点击 `+ 转发端口` 手动输入远端端口（本地端口默认与远端一致，若本机已被占用则自动顺延或允许手动指定）。
  - **设计默认项**：默认策略为“自动发现并列在面板中 + 一键转发”，同时在设置中提供可选的“自动转发新发现端口”开关，避免误占本机端口。
  - Go 后端通过 `net.Listen("tcp", "<bindAddr>:<localPort>")` 接收本地连接，并直接经该会话复用的 `sshClient.Dial("tcp", "127.0.0.1:<remotePort>")` 双向透传，增删端口零重启、毫秒级生效。
  - 每条转发规则默认绑定 `127.0.0.1:<localPort>`（可选切换 `0.0.0.0:<localPort>`），面板展示完整地址、状态、远端进程名，并提供一键**在浏览器打开**、**复制地址**和**停止转发**按钮。
- **接口**：
  - `GET /api/accounts/:id/sessions/:name/ports`（返回自动发现端口列表 + 已激活转发规则）
  - `POST /api/accounts/:id/sessions/:name/ports/forward`（`{ remotePort, localPort?, bindAddress?, label? }`）
  - `DELETE /api/accounts/:id/sessions/:name/ports/:forwardId`

### 5.5 侧边树状文件管理

- **目录浏览**：默认根目录为 `/content`（挂载 Drive 后自动包含 `/content/drive`），按节点展开懒加载。Go 后端直接读取 `<dir>/sessions.json` 中该会话的 `url` 与 `token`，调用 Colab Runtime 的 Jupyter Contents REST API（`GET <url>/api/contents/<path>?content=1&authuser=0`，携带 `colab-runtime-proxy-token`）获取文件名、类型、大小与修改时间（异常时可回退至 `colab ls`）。
- **拖拽上传**：支持将本地单个或多个文件直接拖放到文件树的任意目录节点（或根区域），通过 `POST /api/accounts/:id/sessions/:name/files/upload?path=<remoteDir>` 流式上传并展示上传进度条；完成后自动刷新对应目录节点。
- **右键下载与常用操作**：右键文件节点弹出菜单，提供**下载文件**（`GET /api/accounts/:id/sessions/:name/files/download?path=<remotePath>` 流式下载到本地），同时提供复制远端路径、删除文件、刷新目录等基础操作。

### 5.6 实时监控（远端 VM + 本机网络）

- 通过 `WS /api/ws/telemetry`（按当前选中会话订阅，默认每 2–3 秒采样）推送统一指标结构：
  - **远端 Colab VM**：通过当前活跃会话复用的 SSH 连接执行轻量探针（采集 `/proc/stat`、`/proc/meminfo`、`df -B1 /content`，有 GPU 时采集 `nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits`，同时顺带返回监听端口快照；CPU/TPU 运行时 GPU 字段优雅降级显示 `N/A`）。
  - **本机网络**：Go 后端通过 `gopsutil` 采样本机网卡实时上下行速率（`txBytesPerSec`、`rxBytesPerSec`），并每隔 5–10 秒经当前代理配置向 `https://colab.research.google.com` 发轻量连通性探测，返回 `online`、`latencyMs` 与 `proxyActive`。
  - **账号 Compute Units 额度与消耗速率**：已核验 `colab usage`（`colab_cli/consumption.py`）返回 `paidComputeUnitsBalance`（当前余额）、`consumptionRateHourly`（每小时消耗速率）与 `assignmentsCount`（活跃分配数）。Go 后端按账号提供 `GET /api/accounts/:id/usage` 并低频轮询缓存（**设计默认项：每 60 秒刷新一次，且在创建/停止会话后或手动点击刷新时立即更新**）；前端同时在 `Accounts & Sessions` 面板（按账号并排展示余额与速率，方便多账号对比选号）和 `Telemetry` 面板（展示当前账号余额、速率及当速率 > 0 时的预估剩余时长）呈现。

### 5.7 模块化可拖拽布局（Dockview）

- **5 类独立窗口模块**：
  1. `Accounts & Sessions`（账号与会话列表、各账号 Compute Units 余额与消耗速率、新建/停止会话、快捷挂载 Drive、打开网页 Colab）
  2. `SSH Terminal`（支持多实例标签与分屏，绑定后端 `terminalId`）
  3. `File Tree`（远端树状文件浏览器、拖拽上传、右键下载）
  4. `Ports`（类 VS Code 端口自动发现与本地端口转发面板）
  5. `Telemetry`（CPU / GPU / 硬盘、账号 Compute Units 余额/速率与本机网络状态面板）
- **3 套内置预设布局**（顶部工具栏一键切换，并允许随时拖拽停靠、分屏、折叠，自定义状态持久化到 `localStorage`）：
  1. **IDE 风格**：左栏账号会话 + 次左栏文件树，主区终端，底栏监控与端口转发（标签切换或并排）。
  2. **工作台风格**：左栏账号会话 + 监控卡片，中区多标签终端（底部可折叠端口栏），右栏可折叠文件树。
  3. **紧凑平铺风格**：顶部精简账号/会话切换栏，左栏文件树，右区顶部监控条 + 终端/端口标签（适配笔记本小屏与 Niri 半屏平铺）。

### 5.8 本地通信安全与代理默认值（设计默认项）

- **本地后端隔离**：首版 Go 后端仅绑定 `127.0.0.1:<port>`，并支持由 Electron 启动时注入随机一次性访问 Token（经请求头/WebSocket 校验），防止本机其他无关进程或网页误调后端 API；同时在 Go 启动参数里保留 `--host` 与 `--token` 扩展口，供后续开启 Web GUI 模式时复用。
- **代理支持**：默认继承宿主机 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY` 环境变量，并在设置面板提供可选的应用内代理覆盖，统一透传给 Go HTTP 客户端、`colab` 子进程与桌面端隔离浏览器窗口。

---

## 6. 本次由设计方拍板的默认项汇总（供审阅核对）

以下细节在未改变核心需求的前提下已预先选定默认值，如有不同偏好可直接提出修改：

1. **单连接 SSH 多路复用**：每个 Colab 会话仅通过 1 条 `colab ssh --proxy-mode` 建立复用 `ssh.Client`，统一承载多终端、端口转发与监控探针，避免触发 Colab `HTTP 429` 并发连接限制；若本机缺少 `ed25519`/`ecdsa` 密钥则自动在 `~/.config/colab-gui/ssh/` 下生成专用 `ed25519` 密钥。
2. **端口转发默认策略**：自动发现远端用户进程监听端口并展示在 `Ports` 面板中供一键转发（支持手动添加与可选“自动转发新发现端口”开关），默认绑定 `127.0.0.1`，单条规则可按需切到 `0.0.0.0`。
3. **桌面端 Google 登录双保险策略**：默认采用 Electron 独立 Partition 窗口（清理 Electron UA 标识）；若实测或使用中遇 Google 限制（`disallowed_useragent` / 硬件 Passkey），支持一键回退为按账号隔离 `--user-data-dir` 的外部本机 Chrome/Chromium 窗口。
4. **OAuth 客户端配置来源**：运行时从本机已安装的 `colab` 对应 Python 包读取内置 `oauth_config.json`，首版不包含自定义 OAuth 客户端 JSON 上传与本地回调配置。
5. **持久终端滚动缓冲**：Go 后端默认保留每个终端最近 `256 KB` 环形输出缓冲用于刷新/重连回放。
6. **本地安全与代理默认值**：首版 Go 后端仅绑定 `127.0.0.1` 并带启动随机 Token 校验（同时预留 `--host`/`--token` 给未来 Web GUI）；默认继承系统代理环境变量并支持应用内覆盖。
7. **Compute Units 刷新策略**：按账号每 `60 秒` 低频轮询缓存余额与消耗速率（创建/停止会话后及手动刷新时立即更新），当消耗速率大于 0 时自动计算展示预估剩余可用时长。
8. **系统浏览器导入范围与安全边界**：首版支持 macOS / Linux 上的 Chrome、Chromium、Brave、Edge、Firefox 按 Profile 扫描导入；采用“仅定向导入 Google/Colab/Drive 域 Cookie（不整包拷贝完整浏览器用户目录）”策略，Chromium 系走系统标准钥匙串授权、不落盘主密钥，Safari 暂不纳入首版。

---

## 7. 留给后续实现规划（Builder）决定的部分

- Go 路由与 WebSocket 具体选型（如标准库 `http.ServeMux` vs `chi`，`coder/websocket` vs `gorilla/websocket`）。
- Electron 打包工具链（`electron-builder` vs `electron-forge`）与统一构建脚本（`Makefile` / `justfile`）。
- Go 后端内部包划分、React 状态管理与组件拆分、深色开发工作台视觉 Token 细节。
- 大文件上传/下载的流式分块或经复用 SSH/SFTP 通道回退策略（避免大文件 base64 撑爆内存）。
- 单元测试、API 契约测试与前端组件测试方案。
