# 应用模板快捷部署设计文档

- **日期**：2027-01-01
- **状态**：待审阅（Draft for Approval）
- **目标仓库**：`/Users/xmsthc/Projects/Code/colab-gui`

---

## 1. 背景与意图

Google Colab VM 是无状态的临时容器，每次新建会话都会重置本地盘。对于 `ComfyUI`、`ai-toolkit`、`fizgig` 等 AI 推理与训练工作负载，重复拉取代码、安装 Python 依赖、配置模型路径既耗时又容易出错；而若直接把代码仓库和 Python `venv` 放在 Google Drive FUSE 上原地运行，海量小文件的随机 I/O 会导致启动和 `import` 慢到不可用。

本设计的目标是在 `colab-gui` 现有的多账号会话管理、Drive 交互式挂载、单连接 SSH 多路复用、端口自动转发和 MCP 能力之上，新增一套**声明式应用模板快捷部署**能力：

- 用户在「申请新的 Colab 会话」弹窗中选择**空白创建**或**模板创建**，点一次申请即可自动完成会话创建、Drive 挂载衔接、从 Drive 快照极速恢复或首次安装、在终端区域打开实时部署日志面板，以及服务就绪后的自动端口转发。
- 模板采用自描述的声明式 JSON 格式，重点服务于 **Agent 通过 MCP 理解规范并维护模板**。仓库与后端仅内置一份默认声明模板（`comfyui`）作为开箱参考范本，其余环境（如 `ai-toolkit`、`fizgig`）由 Agent 通过 MCP 按需创建和迭代。

---

## 2. 目标、非目标与反目标

### 2.1 核心目标（Goals）
1. **新建会话一体化入口**：在「申请新的 Colab 会话」弹窗顶部增加「空白创建 / 模板创建」切换；选择模板后自动带出模板推荐的加速器、High-RAM、会话名前缀与动态参数表单（用户可手动覆盖）。
2. **面向 Agent & MCP 的声明式模板体系**：模板以独立 JSON 文件存放在 `~/.config/colab-gui/templates/<id>.json`，随附一份默认 `comfyui` 声明模板以及通过 MCP 暴露的自描述 Schema 工具，让 Agent 无需阅读源码即可正确编写、校验和修改推理或训练模板。
3. **Drive 冷热分层与单文件环境快照**：代码与增量 Python 环境运行在 VM 本地 `/content`，大体积模型权重、数据集、工作流与训练产物通过软链接或配置文件直接留在 Drive；首次安装成功后自动将本地环境打包为带 Python/CUDA 版本指纹的单文件 `.tar.zst`（回退 `.tar.gz`）快照存至 Drive，后续新建会话直接流式解压跳过重装，并支持随时手动或经 MCP 更新快照。
4. **端到端自动编排**：自动衔接现有 `drivemount` 交互式授权流程，在后台持久拉起服务（或前台运行训练任务），支持可选健康检查，并在服务就绪后复用 `ports.Manager.Forward(..., ReuseExisting: true)` 自动转发端口。
5. **终端区域实时部署日志面板**：在 Dockview 中心终端区自动打开「部署日志」标签页（`within` 停靠），采用只读 `@xterm/xterm` 流式渲染 ANSI 日志，后端维护 256 KB 环形缓冲支持刷新回放；顶部状态栏展示当前阶段、已转发本地 URL 一键打开/复制，以及更新快照、打开 SSH 终端、重新部署和停止/取消操作。
6. **完整 MCP 工具覆盖**：新增 10 个 `colab_*` 工具，覆盖模板 Schema 查询、模板 CRUD、部署启动、部署列表与增量日志读取、停止部署与保存快照。

### 2.2 非目标（Non-Goals）
- 不在 GUI 中构建重型模板编辑器或可视化脚本编排器（模板编辑与维护交给 Agent + MCP）。
- 不内置 `ai-toolkit`、`fizgig` 等多个重型特定应用模板（仅内置 `comfyui` 一份默认声明模板作为规范参考）。
- 不在首版实现远程模板市场或 Git 模板仓库同步。
- 不把远端应用进程绑定到前端窗口生命周期（刷新页面或关闭日志标签不会终止远端服务）。

### 2.3 反目标（Anti-Goals，出现即视为设计失败）
- 将 Python `venv` 或代码仓库直接放在 Google Drive FUSE 上原地运行。
- 为部署任务另外建立独立的 `colab ssh` 进程（必须复用 `sshbus.Bus` 单连接多路复用，避免触发 Colab `HTTP 429`）。
- 把默认 `comfyui` 模板硬编码为特殊执行分支（默认模板与用户/Agent 创建的模板必须走同一套声明式引擎）。
- 将 `secret` 类型参数写入日志、模板磁盘文件、部署列表或 SSE/WebSocket 状态响应。

---

## 3. 声明式模板规范与存储（面向 Agent & MCP）

### 3.1 存储位置、权限与初始化策略
- **存储目录**：`~/.config/colab-gui/templates/<id>.json`（由 `config.Store.TemplatesDir()` 提供，目录权限 `0700`，文件权限 `0600`；沿用现有 `WriteFilePrivate` 原子写入机制）。
- **零新增 Go 依赖**：统一使用标准库 `encoding/json`，不引入第三方 YAML 库。
- **模板 ID 校验**：正则 `^[a-z0-9][a-z0-9_-]{0,63}$`，严禁路径穿越字符。
- **内置模板初始化与删除约束**：后端启动时检查 `comfyui.json` 是否存在；仅当不存在时自动写入默认 `comfyui` 声明模板。若文件已存在，视为用户或 Agent 已接管维护，**绝不强制覆盖**（模板对象保留 `builtin: true` 字段供标识）。`DELETE /api/templates/{id}` 与 `colab_delete_template` 拒绝删除 `builtin: true` 的参考模板（返回 `400 Bad Request`），避免重启时被静默重新生成；需要调整时直接通过 `PUT` / `colab_upsert_template` 覆盖更新。

### 3.2 模板 JSON Schema

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :---: | :--- |
| `schemaVersion` | `int` | 是 | 固定为 `1` |
| `id` | `string` | 是 | 唯一标识，匹配 `^[a-z0-9][a-z0-9_-]{0,63}$` |
| `name` | `string` | 是 | 界面展示名称 |
| `description` | `string` | 否 | 简短用途说明 |
| `category` | `string` | 否 | `inference` \| `training` \| `dev` \| `other`（默认 `other`） |
| `builtin` | `bool` | 否 | 是否为默认参考模板（新建模板默认为 `false`） |
| `runtime` | `object` | 否 | 会话与挂载默认值 |
| `params` | `array` | 否 | 启动前动态参数定义列表 |
| `env` | `map[string]string` | 否 | 静态环境变量（支持占位符插值） |
| `drive` | `object` | 否 | Drive 目录准备、软链接与渲染配置文件 |
| `snapshot` | `object` | 否 | 单文件环境快照打包与恢复配置 |
| `lifecycle` | `object` | 是 | 安装、启动、停止脚本与运行模式 |
| `ports` | `array` | 否 | 部署后自动转发的端口列表 |
| `healthcheck` | `object` | 否 | 服务就绪检测（`service` 模式使用） |

子结构明细：

- **`runtime`**
  - `accelerator`: `CPU` | `T4` | `L4` | `G4` | `A100` | `H100` | `V5E1` | `V6E1`（默认 `T4`）
  - `highMem`: `bool`（默认 `false`）
  - `sessionNamePrefix`: `string`（如 `comfyui`，新建会话弹窗据此建议默认会话名）
  - `requireDrive`: `bool`（默认 `false`）
  - `mountPath`: `string`（为空时取全局设置 `defaultMountPath`，通常为 `/content/drive`）
- **`params[]`**
  - `key`: `string`，匹配 `^[A-Z][A-Z0-9_]{0,63}$`
  - `label`: `string`，弹窗表单展示标签
  - `type`: `string` | `number` | `boolean` | `secret`
  - `default`: 任意标量（`secret` 类型禁止设置非空磁盘默认值）
  - `required`: `bool`
  - `description`: `string`，参数说明
- **`drive`**
  - `ensureDirs[]`: `string`，挂载后自动 `mkdir -p` 的目录列表（支持占位符）
  - `symlinks[]`: `{ target, link }`。执行顺序：先 `mkdir -p <target>`；若 `<link>` 已是指向 `<target>` 的符号链接则跳过；若 `<link>` 是空目录则移除；若 `<link>` 是非空本地目录或普通文件则安全重命名为 `<link>.colab-bak`（若备份名已存在则追加时间戳）后再执行 `ln -sfn <target> <link>`。
  - `files[]`: `{ path, content }`。渲染占位符后写入 `/content/...` 路径（如 `extra_model_paths.yaml`）。`path` 必须位于 `/content` 下。
- **`snapshot`**
  - `enabled`: `bool`
  - `autoSaveOnFirstInstall`: `bool`（默认 `true`，仅在首次安装完成且 Drive 已挂载时自动触发）
  - `archiveDir`: `string`（如 `{{driveRoot}}/colab-apps/comfyui/snapshots`）
  - `archivePrefix`: `string`（默认 `env`）
  - `paths[]`: `string`，要打包的本地路径列表；严格校验每个路径必须位于 `/content` 下，且不得为 `/content` 根目录本身或 `/content/drive` 及其子路径
  - `excludes[]`: `string`，传递给 `tar --exclude` 的模式列表（如指向 Drive 的软链接目录、`__pycache__`、临时缓存）
  - `fingerprintCmd`: `string`（可选）。未填时默认执行 Python/CUDA 指纹采集命令，输出 `py<major><minor>-cu<cuda>`（无 CUDA 时为 `nocuda`）；结果会清理为仅保留 `[a-zA-Z0-9._-]`
- **`lifecycle`**
  - `workdir`: `string`（默认 `/content`）
  - `runMode`: `"service"` | `"task"`（默认 `"service"`）
    - `"service"`：常驻后台服务（如 ComfyUI、ai-toolkit WebUI），由编排器以 `nohup setsid` 后台启动，记录 PID 文件 `/tmp/colab-app-<deployId>.pid` 与日志文件 `/tmp/colab-app-<deployId>.log`，并通过 `tail -n +1 -f` 流式回传日志。
    - `"task"`：一次性或训练脚本任务，前台流式执行至退出，以进程退出码判定 `completed` 或 `failed`。
  - `installScript`: `string`（可选，幂等 shell 脚本；仅在未命中匹配快照或用户显式 `skipSnapshot=true` 时执行）
  - `startScript`: `string`（必填，启动脚本）
  - `stopScript`: `string`（可选，自定义停止脚本；未填时默认向记录的 PID 进程组发送 `SIGTERM`，宽限 5 秒后发送 `SIGKILL`）
- **`ports[]`**
  - `{ remotePort, localPort, bindAddress, label, protocol }`
  - `remotePort`: `1..65535`（必填）
  - `localPort`: `0` 表示与远端一致或自动顺延（调用现有 `ports.Manager.Forward` 默认逻辑）
  - `bindAddress`: `"127.0.0.1"`（默认）或 `"0.0.0.0"`
  - `label`: 面板标签
  - `protocol`: `"http"`（默认）| `"tcp"`
- **`healthcheck`**（可选，主要用于 `service` 模式）
  - `type`: `"http"` | `"tcp"` | `"none"`（默认 `"none"`）
  - `url`: `http` 类型探测地址（如 `http://127.0.0.1:8188/system_stats`）
  - `port`: `tcp` 类型探测端口
  - `timeoutSec`: 默认 `180`
  - `intervalSec`: 默认 `2`

### 3.3 占位符插值与参数注入
- **支持占位符**：`{{mountPath}}`、`{{driveRoot}}`（固定等于 `{{mountPath}}/MyDrive`）、`{{sessionName}}`、`{{accountId}}`、`{{templateId}}`、`{{param.<KEY>}}`。
- **环境变量导出**：部署执行远端脚本前，编排器将所有 `env` 与 `params`（含解析后的 `default` 与用户输入值）通过 shell 安全引用以 `export KEY='value'` 形式注入脚本进程环境，避免在脚本里直接拼字符串引发转义漏洞或命令注入。
- **敏感信息（`secret`）保护**：
  - 模板文件中 `secret` 类型参数禁止保存默认值。
  - **禁止在 `{{param.<KEY>}}` 占位符中引用 `secret` 参数**（校验与渲染阶段均拒绝，避免明文写入 `drive.files[].content`、环境变量或脚本源码）；`secret` 参数仅允许在运行时通过环境变量 `export KEY='value'` 注入远端脚本进程。
  - 运行时仅保存在内存中对应部署的临时执行上下文，任务终态时清空。
  - 日志环形缓冲与输出流对已知 `secret` 非空值（长度 `>= 4`）执行 `***` 脱敏替换。
  - `GET /api/deployments`、`GET /api/deployments/{id}` 与 SSE/WS 状态载荷绝不返回 `secret` 参数值。

### 3.4 默认内置 `comfyui` 声明模板
作为唯一的内置参考范本，`comfyui.json` 示例完整展示推荐实践：

```json
{
  "schemaVersion": 1,
  "id": "comfyui",
  "name": "ComfyUI",
  "description": "默认声明式参考模板：冷热分层挂载 Google Drive 模型与输出，使用 uv 复用 Colab 预装 PyTorch 并自动保存单文件环境快照。",
  "category": "inference",
  "builtin": true,
  "runtime": {
    "accelerator": "L4",
    "highMem": false,
    "sessionNamePrefix": "comfyui",
    "requireDrive": true,
    "mountPath": "/content/drive"
  },
  "params": [
    {
      "key": "INSTALL_MANAGER",
      "label": "安装 ComfyUI-Manager",
      "type": "boolean",
      "default": true,
      "required": false,
      "description": "首次安装时一并克隆 ComfyUI-Manager 插件"
    },
    {
      "key": "EXTRA_ARGS",
      "label": "额外启动参数",
      "type": "string",
      "default": "--preview-method auto",
      "required": false,
      "description": "追加传递给 main.py 的启动参数"
    },
    {
      "key": "HF_TOKEN",
      "label": "Hugging Face Token",
      "type": "secret",
      "required": false,
      "description": "可选，下载受限模型时注入为环境变量"
    }
  ],
  "env": {
    "COMFYUI_DIR": "/content/ComfyUI",
    "COMFYUI_VENV": "/content/.venvs/comfyui",
    "PIP_DISABLE_PIP_VERSION_CHECK": "1"
  },
  "drive": {
    "ensureDirs": [
      "{{driveRoot}}/colab-apps/comfyui/snapshots",
      "{{driveRoot}}/colab-apps/comfyui/models/checkpoints",
      "{{driveRoot}}/colab-apps/comfyui/models/loras",
      "{{driveRoot}}/colab-apps/comfyui/models/vae",
      "{{driveRoot}}/colab-apps/comfyui/models/controlnet",
      "{{driveRoot}}/colab-apps/comfyui/output",
      "{{driveRoot}}/colab-apps/comfyui/input",
      "{{driveRoot}}/colab-apps/comfyui/user"
    ],
    "symlinks": [
      { "target": "{{driveRoot}}/colab-apps/comfyui/output", "link": "/content/ComfyUI/output" },
      { "target": "{{driveRoot}}/colab-apps/comfyui/input", "link": "/content/ComfyUI/input" },
      { "target": "{{driveRoot}}/colab-apps/comfyui/user", "link": "/content/ComfyUI/user" }
    ],
    "files": [
      {
        "path": "/content/ComfyUI/extra_model_paths.yaml",
        "content": "colab_drive:\n  base_path: {{driveRoot}}/colab-apps/comfyui/models\n  checkpoints: checkpoints\n  loras: loras\n  vae: vae\n  controlnet: controlnet\n"
      }
    ]
  },
  "snapshot": {
    "enabled": true,
    "autoSaveOnFirstInstall": true,
    "archiveDir": "{{driveRoot}}/colab-apps/comfyui/snapshots",
    "archivePrefix": "env",
    "paths": ["/content/ComfyUI", "/content/.venvs/comfyui"],
    "excludes": [
      "content/ComfyUI/output",
      "content/ComfyUI/input",
      "content/ComfyUI/user",
      "content/ComfyUI/extra_model_paths.yaml",
      "**/__pycache__"
    ],
    "fingerprintCmd": "python3 -c \"import sys; import torch; print(f'py{sys.version_info.major}{sys.version_info.minor}-cu{(torch.version.cuda or \"nocuda\").replace(\".\",\"\")}')\" 2>/dev/null || python3 -c \"import sys; print(f'py{sys.version_info.major}{sys.version_info.minor}-nocuda')\""
  },
  "lifecycle": {
    "workdir": "/content/ComfyUI",
    "runMode": "service",
    "installScript": "set -euo pipefail\nif ! command -v uv >/dev/null 2>&1; then\n  pip install -q uv\nfi\nif [ ! -d /content/ComfyUI/.git ]; then\n  git clone --depth 1 https://github.com/comfyanonymous/ComfyUI.git /content/ComfyUI\nfi\nif [ ! -x /content/.venvs/comfyui/bin/python ]; then\n  uv venv --system-site-packages /content/.venvs/comfyui\nfi\nuv pip install --python /content/.venvs/comfyui/bin/python -r /content/ComfyUI/requirements.txt --exclude torch --exclude torchvision --exclude torchaudio 2>/dev/null || uv pip install --python /content/.venvs/comfyui/bin/python -r /content/ComfyUI/requirements.txt\nif [ \"${INSTALL_MANAGER:-true}\" = \"true\" ] && [ ! -d /content/ComfyUI/custom_nodes/ComfyUI-Manager/.git ]; then\n  mkdir -p /content/ComfyUI/custom_nodes\n  git clone --depth 1 https://github.com/ltdrdata/ComfyUI-Manager.git /content/ComfyUI/custom_nodes/ComfyUI-Manager\nfi\n",
    "startScript": "set -euo pipefail\nexec /content/.venvs/comfyui/bin/python /content/ComfyUI/main.py --listen 127.0.0.1 --port 8188 --extra-model-paths-config /content/ComfyUI/extra_model_paths.yaml ${EXTRA_ARGS:-}\n"
  },
  "ports": [
    {
      "remotePort": 8188,
      "localPort": 0,
      "bindAddress": "127.0.0.1",
      "label": "ComfyUI",
      "protocol": "http"
    }
  ],
  "healthcheck": {
    "type": "http",
    "url": "http://127.0.0.1:8188/system_stats",
    "timeoutSec": 180,
    "intervalSec": 2
  }
}
```

---

## 4. 后端架构、编排状态机与快照机制

### 4.1 包划分与复用原则
- **`backend/internal/templates`**：
  - 管理 `~/.config/colab-gui/templates/<id>.json` 的读写、删除与首次启动初始化（写入 `comfyui.json`）。
  - 执行模板结构与安全边界校验（ID 格式、路径位于 `/content`、端口合法性、`params` 键名与 `secret` 无默认值等）。
  - 提供自描述 `SchemaSpec()` 方法，输出完整字段说明、占位符清单、快照规则、运行模式差异与示例结构供 MCP 工具 `colab_get_template_schema` 返回。
- **`backend/internal/deploy`**：
  - 管理部署实例（与现有 `terminal.Manager`、`ports.Manager` 一致，首版为纯内存状态；刷新前端页面时通过后端 256 KB 环形缓冲回放恢复，不做跨后端重启持久化或远端孤儿进程接管）、环形日志缓冲（复用 `terminal.RingBuffer`）、WebSocket 订阅者广播与阶段状态机。
  - 所有远端命令与流式日志均通过既有 `sshbus.Bus` 获取复用 `*ssh.Client` 后创建 SSH `Session` 执行，严禁额外启动 `colab ssh`。
  - 通过依赖接口对接 `drivemount.Manager` 与 `ports.Manager`（含 `Unforward`），保持包间低耦合、易单测。

### 4.2 编排状态机
完整阶段流转如下：

```text
pending
  ├── (requireDrive 且未挂载) → awaiting_drive
  └── (无需 Drive 或已挂载)  ─┐
                              ▼
                     ┌─ restoring_snapshot  (snapshot.enabled && !skipSnapshot && 命中匹配指纹快照)
                     └─ installing          (未命中 / skipSnapshot=true)
                              │
                              ▼ (仅当执行了 installing && autoSaveOnFirstInstall && Drive 已挂载)
                        saving_snapshot
                              │
                              ▼
                           linking          (ensureDirs → symlinks → files 占位符渲染)
                              │
                              ▼
                           starting         (service: 后台拉起 + 持续 tail 日志; task: 前台流式执行)
                              │
         ┌────────────────────┴────────────────────┐
         ▼ (service 模式)                          ▼ (task 模式)
   waiting_ready (healthcheck)                (若有声明端口，在 starting 阶段尝试建立转发)
         │                                         │
         ▼                                         ▼
  forwarding_ports (ReuseExisting: true)   completed (exit 0) / failed (exit != 0)
         │
         ▼
      running
```

状态分类：
- **活跃态（持有同会话互斥锁）**：`pending`、`awaiting_drive`、`restoring_snapshot`、`installing`、`saving_snapshot`、`linking`、`starting`、`waiting_ready`、`forwarding_ports`、`running`。
- **终态（释放互斥锁）**：`completed`（任务正常完成）、`failed`、`canceled`、`stopped`。

`service` 进程存活监控与容错降级：
- **`service` 存活监控**：服务进入 `running` 后，后端继续通过现有 SSH 日志流监控远端 PID（`tail --pid=$PID -n +1 -f`）；若进程在运行期崩溃、OOM 或被手动杀死，状态自动从 `running` 迁移至 `failed`（非零退出）或 `stopped`（退出码 `0`），并释放同会话互斥锁。
- **`saving_snapshot` 失败降级**：首次安装已成功但自动保存快照失败（如 Drive 空间不足或 FUSE 瞬时异常）时，**不中止部署**，将错误记入日志和 `warnings[]` 字段并继续进入 `linking`/`starting`。
- **`forwarding_ports` 失败降级**：健康检查已通过但端口转发失败（如指定 `localPort` 触发 `ports.ErrPortInUse`）时，**不杀死已就绪的远端服务**，将错误记入日志与 `warnings[]` / `portErrors[]`，照常进入 `running` 并在界面提示用户手动转发或更换端口。
- **端口转发生命周期归属**：部署仅记录本次**新建**的转发规则 ID（复用 `ReuseExisting: true` 命中且原本已存在的转发不归本部署所有）；在部署被取消/停止或退出到 `stopped`/`failed` 时，自动调用 `ports.Unforward` 清理本部署新建的转发规则。

### 4.3 Drive 挂载衔接机制
- 部署进入 `awaiting_drive` 阶段时，调用 `mounts.StartMount(ctx, accountId, sessionName, mountPath)`。
- 若 `drivemount` 内置 `verify` 检测到 Drive 已经挂载，会直接返回已挂载状态并发出 `drive_mounted`，部署状态机无感通过、不会弹出授权窗口。
- 若需要用户完成 Google 授权，`drivemount` 通过现有 `EventHub` 推送 `drive_auth_required`，前端现有 `DriveMountModal` 自动弹出；同时 `server.go` 将 `drivemount` 发出的 `drive_mounted`、`drive_mount_failed` 和取消动作同步通知 `deploy.Manager`（或在 `drivemount.Manager` 增加轻量回调/多监听者注册），挂载完成后部署自动续跑进入快照检查/安装阶段，若用户取消或挂载失败则部署直接进入 `canceled`/`failed` 并写入明确错误原因。

### 4.4 环境快照恢复与原子保存
- **压缩工具探测与降级**：远端优先检查 `zstd`；若缺失则尝试 `apt-get update -qq && apt-get install -y -qq zstd`（无权限或失败时静默降级为 `gzip`）。快照文件名格式为 `<archivePrefix>-<fingerprint>.tar.zst`（或 `.tar.gz`）。
- **路径打包规范**：统一使用 `tar -C /` 搭配去掉前导 `/` 的相对路径列表打包与解压（例如 `/content/ComfyUI` → `content/ComfyUI`），避免绝对路径解压歧义。
- **恢复策略**：检查 `<archiveDir>/<archivePrefix>-<fingerprint>.tar.zst`（其次 `.tar.gz`）是否存在；若命中则流式解压至 `/` 并跳过 `installScript`；若未命中或本地指纹发生变化则回退执行幂等 `installScript`。
- **原子保存与回滚备份**：
  1. 先打包到同目录下的临时文件 `<target>.tmp-<rand>`。
  2. 打包退出码为 0 后，若已有旧快照 `<target>`，先执行 `mv -f <target> <target>.prev` 保留上一版备份。
  3. 再执行 `mv -f <target>.tmp-<rand> <target>` 原子替换，最后删除残余临时文件（若失败则清理 `.tmp-<rand>` 并保持原快照完好）。
- **手动/MCP 更新快照**：调用 `POST /api/deployments/{deployId}/snapshot`（或 `colab_save_deployment_snapshot`）时，允许在运行中会话上安全执行快照打包，过程日志实时追加到同一部署的环形缓冲和 WebSocket 日志流。若该部署当前正处于 `installing`、`restoring_snapshot` 或 `saving_snapshot` 阶段，返回 `409 Conflict` 防止并发冲突。

### 4.5 并发互斥、重新部署与生命周期清理
- 同一 `(accountId, sessionName)` 同时只允许存在 **1 个** 活跃（含 `running`）部署任务；默认重复发起部署返回 `409 Conflict`。
- **重新部署（`replaceExisting: true`）**：`POST /api/accounts/{id}/sessions/{name}/deploy` 与 `colab_deploy_template` 支持可选布尔字段 `replaceExisting`（默认 `false`）。设为 `true` 时，后端先原子停止同会话上的当前活跃部署（并清理其新建的端口转发），等待退出后再启动新部署；`skipSnapshot` 默认仍为 `false`（复用已有快照），如需强制重装由调用方显式传 `skipSnapshot: true`。
- 停止会话（`handleStopSession` / `colab_stop_session`）或 SSH 断连（`bus.OnDisconnect`）时，联动取消正在进行的部署上下文、清理归属本部署的端口转发，并将关联的 `running` 部署标记为 `stopped` 或 `failed`（与现有 `portsMgr.CleanupSession` 行为一致）。

### 4.6 HTTP REST / WebSocket 接口与 SSE 事件

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /api/templates/schema` | 返回自描述模板 Schema、占位符与约束说明 |
| `GET /api/templates` | 列出所有模板摘要及完整配置 |
| `GET /api/templates/{id}` | 获取单个模板详情 |
| `PUT /api/templates/{id}` | 创建或更新模板（执行严格校验并原子落盘） |
| `DELETE /api/templates/{id}` | 删除非内置模板（`builtin: true` 返回 `400 Bad Request`） |
| `GET /api/deployments` | 列出部署记录（支持 `?accountId=&sessionName=` 过滤，绝不含 `secret`） |
| `POST /api/accounts/{id}/sessions/{name}/deploy` | 启动模板部署，请求体 `{ templateId, params?, skipSnapshot?, replaceExisting? }`，返回 `202 Accepted` 及部署对象 |
| `GET /api/deployments/{deployId}` | 获取部署状态、阶段、已转发端口、`warnings[]` / `portErrors[]` 及可选增量日志 |
| `POST /api/deployments/{deployId}/cancel` | 取消进行中的部署或停止运行中的服务（并清理本部署新建的端口转发） |
| `POST /api/deployments/{deployId}/snapshot` | 手动触发将当前环境快照更新保存至 Drive（并发冲突返回 `409`） |
| `GET /api/ws/deployments/{deployId}` | WebSocket 日志流：连接时先回放 256 KB 环形缓冲，随后实时推送增量输出 |

- **SSE 事件**：通过现有 `GET /api/events` 推送 `deployment_updated`，载荷包含 `{ deployId, accountId, sessionName, templateId, templateName, runMode, phase, status, error?, warnings[]?, portErrors[]?, snapshotUsed?, snapshotFingerprint?, snapshotPath?, mountJobId?, forwardedPorts[], updatedAt }`。

---

## 5. MCP 工具设计（Agent 一等公民）

在现有 `server/mcp_tools.go` 中新增 10 个 `colab_*` 工具，保持与现有工具一致的注解和确认规则：

| 工具名 | 注解 | 核心参数 | 用途 |
| :--- | :--- | :--- | :--- |
| `colab_get_template_schema` | `readOnly` | 无 | 返回完整模板 JSON Schema、占位符、运行模式、快照规则与最佳实践说明 |
| `colab_list_templates` | `readOnly` | 无 | 列出全部已注册模板 |
| `colab_get_template` | `readOnly` | `templateId` | 读取指定模板完整 JSON（如参考默认 `comfyui` 模板） |
| `colab_upsert_template` | `write` | `template`（完整模板对象） | 校验并创建或更新模板文件 |
| `colab_delete_template` | `destructive` | `templateId`, `confirm: true` | 删除非内置模板文件（`builtin: true` 拒绝删除） |
| `colab_deploy_template` | `write` | `accountId`, `sessionName`, `templateId`, `params?`, `skipSnapshot?`, `replaceExisting?` | 在指定会话触发模板部署，返回 `deployId` 与初始状态 |
| `colab_list_deployments` | `readOnly` | `accountId?`, `sessionName?` | 列出部署任务及状态 |
| `colab_get_deployment` | `readOnly` | `deployId`, `logOffset?`, `maxLogBytes?` | 查看部署状态、已转发端口及按字节偏移增量读取部署日志 |
| `colab_stop_deployment` | `write` | `deployId` | 取消部署流程或停止已启动的服务/任务 |
| `colab_save_deployment_snapshot` | `write` | `deployId` | 将当前部署环境打包更新为 Drive 快照（`.tar.zst` / `.tar.gz`） |

**Agent 典型工作流**：
1. Agent 调用 `colab_get_template_schema` 和 `colab_get_template("comfyui")` 理解声明规范与冷热分层写法。
2. Agent 调用 `colab_upsert_template` 编写或修改 `ai-toolkit`、`fizgig` 等目标模板。
3. Agent（或用户）调用 `colab_deploy_template` 部署，随后通过 `colab_get_deployment(deployId, logOffset=...)` 轮询增量日志，遇报错直接修正模板再迭代验证。

---

## 6. 前端界面与交互设计

### 6.1 「申请新的 Colab 会话」弹窗改造（`NewSessionModal`）
- **首版 GUI 入口范围**：新建会话弹窗是发起模板部署的主入口（部署后可在「部署日志」标签页重新部署；已有运行中会话的首次部署可经 MCP `colab_deploy_template` 触发）。
- 顶部增加简洁的分段切换：**空白创建**（默认）/ **模板创建**。
- 切换为「模板创建」时：
  - 展示模板选择器（包含名称、分类标签、推荐加速器、是否需要 Drive、声明端口摘要）。
  - 选中模板后自动预填推荐加速器、High-RAM 开关；若用户尚未手动输入会话名称，则根据 `sessionNamePrefix` 自动生成建议名称（如 `comfyui-01` 或时间戳短后缀），用户可随时覆盖。
  - 若模板定义了 `params`，在下方动态渲染对应表单控件（`string` → 文本框，`number` → 数字框，`boolean` → 复选开关，`secret` → 密码输入框且不落盘记忆）。
- 点击「申请并部署」后（调整 `createSession` 为返回 `Promise<SessionInfo | null>`）：
  1. 弹窗保持打开并展示「正在申请会话…」加载状态（等待 `colab new` 完成）；若创建失败，直接在弹窗内显示错误且不打开空的日志标签页。
  2. 会话就绪后立即调用 `deployTemplate` 拿到 `deployId`，随后关闭弹窗并在中心终端区打开对应的「部署日志」标签页。
  3. 若模板要求挂载 Drive 且未挂载，现有 `DriveMountModal` 会在检测到 `drive_auth_required` 事件时自动弹出；完成授权后部署日志面板无缝继续推进。

### 6.2 终端区「部署日志」面板（`DeployLogPanel`）
- 作为新的 Dockview 组件类型 `deploy-log` 注册，默认以 `direction: 'within'` 添加到中心终端标签组，与 SSH 终端并排为标签页，**不改动现有固定 5 面板结构和面板恢复菜单**。
- **顶部状态栏**：
  - 阶段与状态指示徽章（如 `等待 Drive 授权`、`正在恢复快照`、`正在安装依赖`、`等待服务就绪`、`运行中`、`已完成`、`失败`）。
  - 已转发端口地址（就绪后显示，如 `http://127.0.0.1:8188`，附带一键**浏览器打开**与**复制链接**）。
  - 操作按钮：**更新快照**（模板启用快照时可见）、**打开 SSH 终端**、**重新部署**（默认携带 `replaceExisting: true` 复用上次非敏感参数与快照策略；若模板含必填 `secret` 参数则先弹窗补填）、**停止/取消**。
- **日志主体区**：复用 `@xterm/xterm` 只读模式连接 `WS /api/ws/deployments/{deployId}`，原生支持 ANSI 颜色、进度条回车刷新（`\r`）；页面刷新或关闭标签后可从左侧会话列表的部署状态入口重新打开该部署日志标签并从 256 KB 环形缓冲回放完整历史。

### 6.3 前端 Demo（Mock 模式）支持
- 在 `mockStore.tsx` 中内置默认 `comfyui` 模板及模拟部署流水线（分阶段推进日志流、模拟快照恢复/安装与自动端口转发），确保纯前端 `pnpm dev` Demo 模式同样可完整体验交互流程。

---

## 7. 本次由设计方拍板的默认项汇总（供审阅核对）

1. **存储格式与无新依赖**：模板采用独立 JSON 文件存放于 `~/.config/colab-gui/templates/<id>.json`，直接复用 Go 标准库 `encoding/json` 和现有原子写工具。
2. **默认内置范围**：仅自动写入一份 `comfyui.json` 默认声明模板作为规范参考范本，已存在时不覆盖用户或 Agent 的修改。
3. **快照压缩与安全替换**：优先使用 `.tar.zst`（缺失且安装失败时自动降级 `.tar.gz`），文件名携带 Python/CUDA 指纹；先写同目录 `.tmp-*` 再把旧快照移至 `.prev` 后原子替换；首次安装完成后默认自动保存快照。
4. **双运行模式**：支持 `service`（常驻后台服务 + 可选健康检查 + 自动端口转发）与 `task`（前台脚本任务 + 退出码判定），兼顾推理 WebUI 与训练任务。
5. **同会话单活跃部署互斥**：同一 `(accountId, sessionName)` 同时只允许 1 个活跃部署任务，冲突返回 `409 Conflict`。
6. **日志面板实现**：以 Dockview `deploy-log` 标签页停靠在中心终端区，复用只读 `@xterm/xterm` + 256 KB 环形缓冲，刷新不丢日志。
7. **自描述 Schema**：通过 `GET /api/templates/schema` 和 `colab_get_template_schema` 提供完整机器可读规范，降低 Agent 编写与维护模板的试错成本。
8. **参数与密钥安全**：`env` 与 `params` 以环境变量注入远端脚本；`secret` 类型参数禁止设置磁盘默认值、禁止用于 `{{param.<KEY>}}` 占位符插值、日志脱敏、状态接口永不回传。
9. **运行态生命周期与内存模型**：与现有 `terminal.Manager`、`ports.Manager` 保持一致，部署状态仅保存在内存中（前端刷新可从 256 KB 环形缓冲回放，不做跨后端重启持久化）；`service` 进入 `running` 后继续监控远端 PID 并在崩溃/退出时释放同会话互斥锁；停止/失败时仅自动清理本部署新建的端口转发（不误关复用的既有转发）。
10. **非致命阶段降级与重新部署契约**：首次安装后 `saving_snapshot` 失败以及健康检查通过后 `forwarding_ports` 失败均降级为 `warnings[]` / `portErrors[]` 提示而不杀死已就绪服务；`replaceExisting: true` 用于原子替换当前部署；`builtin: true` 参考模板禁止删除（避免重启静默复活）。
11. **弹窗与入口范围**：`NewSessionModal` 提交后等待 `createSession` 返回并拿到 `deployId` 再关闭弹窗打开日志标签（失败时留在弹窗报错）；首版 GUI 部署入口聚焦在新建会话弹窗（及日志页重新部署），已有运行中会话的首次部署可经 MCP `colab_deploy_template` 触发。

---

## 8. 留给后续实现规划（Builder）决定的部分

- 默认 `comfyui` 模板安装脚本中过滤 Colab 预装 `torch`/`torchvision`/`torchaudio` 的精确命令写法（如按 `uv` 版本支持参数或预处理临时 `requirements` 文件）。
- `drivemount.Manager` 通知 `deploy.Manager` 的具体回调签名（单回调包装 vs 观察者列表）。
- `DeployLogPanel` 与 `NewSessionModal` 的视觉样式细节及组件拆分方式。
- Go 后端（`templates`、`deploy`、`server`/MCP）与前端（Vitest）单元测试及 Mock 注入方案。
