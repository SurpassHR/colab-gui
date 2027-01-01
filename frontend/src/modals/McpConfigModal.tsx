import { useMemo, useState } from 'react';
import { Check, Copy, Info } from 'lucide-react';
import type { McpStatus } from '../api/types';
import { ModalDialog } from '../components/ModalDialog';
import { useDemo } from '../demo/mockStore';

interface McpConfigModalProps {
  open: boolean;
  onClose: () => void;
  mcp?: McpStatus;
}

interface CodeBlock {
  id: string;
  title: string;
  language: string;
  code: string;
}

interface AgentTab {
  id: string;
  label: string;
  hint: string;
  blocks: CodeBlock[];
}

const FALLBACK_BIN = '/absolute/path/to/colab-gui-server';
const DISCOVERY_FALLBACK = '~/.config/colab-gui/desktop.json';

function mcpServersJson(bin: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        'colab-gui': {
          command: bin,
          args: ['--mcp-stdio'],
        },
      },
    },
    null,
    2,
  );
}

export function McpConfigModal({ open, onClose, mcp }: McpConfigModalProps) {
  const { pushToast } = useDemo();
  const [activeTab, setActiveTab] = useState('prompt');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const endpoint = mcp?.endpoint ?? 'http://127.0.0.1:<port>/mcp';
  const discoveryFile = mcp?.discoveryFile || DISCOVERY_FALLBACK;
  const bin = mcp?.binaryPath || FALLBACK_BIN;

  const tabs = useMemo<AgentTab[]>(
    () => [
      {
        id: 'prompt',
        label: '复制给 Agent',
        hint: '把这段提示词直接发给任意 coding agent，让它按自身客户端的配置格式自动完成 MCP 接入。',
        blocks: [
          {
            id: 'agent-prompt',
            title: '通用 Agent 自配置提示词',
            language: 'text',
            code: `请把本机正在运行的 colab-gui MCP 服务配置到你自己的 MCP 客户端配置中，使其在后续会话中可用。

连接信息：
- 推荐方式：stdio 桥接
- 可执行文件：${bin}
- 启动参数：--mcp-stdio
- 发现文件：${discoveryFile}
- HTTP 端点（备用）：${endpoint}

要求：
1. 先确认 colab-gui 正在运行；若发现文件不存在，请提示我启动 colab-gui 后再继续。
2. 优先使用 stdio 桥接；根据你自身客户端的正确配置格式和位置写入名为 "colab-gui" 的 MCP 服务：
   - OpenCode V2：~/.config/opencode/opencode.json 的 mcp.servers 下，type 为 local，command 为 ["${bin}", "--mcp-stdio"]；
   - Codex：~/.codex/config.toml 的 [mcp_servers.colab-gui]；
   - Claude Code / Cursor / Antigravity 等：使用各自的 mcpServers JSON 配置或官方 CLI。
3. 修改配置前先备份，并保留其它已有的 MCP 服务和无关配置。
4. 配置后做一次验证（例如列出可用工具，应能看到 colab_* 工具），然后告诉我修改了哪个文件以及验证结果。
5. 不要把 token 写入日志或输出到对话中。`,
          },
        ],
      },
      {
        id: 'claude',
        label: 'Claude Code',
        hint: '推荐使用 stdio 桥接；先启动 colab-gui，再在终端执行命令或写入项目配置。',
        blocks: [
          {
            id: 'claude-cmd',
            title: '命令行一键添加',
            language: 'bash',
            code: `claude mcp add colab-gui -- ${bin} --mcp-stdio`,
          },
          {
            id: 'claude-json',
            title: '项目 .mcp.json',
            language: 'json',
            code: mcpServersJson(bin),
          },
        ],
      },
      {
        id: 'codex',
        label: 'Codex',
        hint: '写入 ~/.codex/config.toml；同样通过 stdio 桥接自动读取运行中的 colab-gui。',
        blocks: [
          {
            id: 'codex-toml',
            title: '~/.codex/config.toml',
            language: 'toml',
            code: `[mcp_servers.colab-gui]
command = "${bin}"
args = ["--mcp-stdio"]`,
          },
        ],
      },
      {
        id: 'cursor',
        label: 'Cursor',
        hint: '写入项目 .cursor/mcp.json 或 Cursor 全局 MCP 配置。',
        blocks: [
          {
            id: 'cursor-json',
            title: '.cursor/mcp.json',
            language: 'json',
            code: mcpServersJson(bin),
          },
        ],
      },
      {
        id: 'antigravity',
        label: 'Antigravity',
        hint: '写入本地插件 mcp_config.json（或全局 ~/.gemini/config/mcp_config.json）。',
        blocks: [
          {
            id: 'antigravity-json',
            title: 'mcp_config.json',
            language: 'json',
            code: mcpServersJson(bin),
          },
        ],
      },
      {
        id: 'opencode',
        label: 'OpenCode',
        hint: 'OpenCode V2 支持 CLI 或配置文件，推荐本地 stdio 桥接；配置保存后会自动热重载，无需重启。',
        blocks: [
          {
            id: 'opencode-cli',
            title: '命令行添加（写入全局配置）',
            language: 'bash',
            code: `opencode mcp add colab-gui --global -- ${bin} --mcp-stdio`,
          },
          {
            id: 'opencode-json',
            title: '~/.config/opencode/opencode.json 或项目 opencode.json',
            language: 'json',
            code: JSON.stringify(
              {
                $schema: 'https://opencode.ai/config.json',
                mcp: {
                  servers: {
                    'colab-gui': {
                      type: 'local',
                      command: [bin, '--mcp-stdio'],
                    },
                  },
                },
              },
              null,
              2,
            ),
          },
        ],
      },
      {
        id: 'http',
        label: 'HTTP 直连',
        hint: '适用于支持 Streamable HTTP 的客户端。端口和 token 每次启动 colab-gui 后会变化，重启后需重新获取。',
        blocks: [
          {
            id: 'http-json',
            title: 'Streamable HTTP 配置',
            language: 'json',
            code: JSON.stringify(
              {
                mcpServers: {
                  'colab-gui': {
                    type: 'http',
                    url: endpoint,
                    headers: {
                      Authorization: 'Bearer <token>',
                    },
                  },
                },
              },
              null,
              2,
            ),
          },
          {
            id: 'http-token',
            title: '读取当前 token（从发现文件）',
            language: 'bash',
            code: `python3 -c 'import json, os; d = json.load(open(os.path.expanduser("${discoveryFile}"))); print(d["token"])'`,
          },
        ],
      },
      {
        id: 'remote',
        label: '远程 SSH',
        hint: '给另一台机器上的 agent 使用：通过 SSH 远程执行 stdio 桥接，MCP 流量仍走 SSH 隧道。',
        blocks: [
          {
            id: 'remote-json',
            title: '远程 Agent MCP 配置',
            language: 'json',
            code: JSON.stringify(
              {
                mcpServers: {
                  'colab-gui': {
                    command: 'ssh',
                    args: ['user@mac-host', bin, '--mcp-stdio'],
                  },
                },
              },
              null,
              2,
            ),
          },
        ],
      },
    ],
    [bin, discoveryFile, endpoint],
  );

  const currentTab = tabs.find((t) => t.id === activeTab) ?? tabs[0];

  const copyBlock = (block: CodeBlock) => {
    navigator.clipboard
      ?.writeText(block.code)
      .then(() => {
        setCopiedId(block.id);
        pushToast({ title: `已复制：${block.title}`, tone: 'info' });
        window.setTimeout(() => setCopiedId((id) => (id === block.id ? null : id)), 1600);
      })
      .catch(() => {
        pushToast({ title: '复制失败，请手动选择文本复制', tone: 'error' });
      });
  };

  return (
    <ModalDialog
      open={open}
      title="MCP 配置向导"
      subtitle="让其他 agent（Claude Code / Codex / Cursor / Antigravity 等）连接当前 colab-gui 的 MCP 服务。"
      onClose={onClose}
      wide
    >
      <div className="space-y-4">
        <div className="flex items-start gap-2 rounded-md bg-canvas px-3 py-2 text-[11.5px] text-text-secondary">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-accent" />
          <div className="space-y-1">
            <div>使用前请先启动 colab-gui；stdio 桥接会自动读取发现文件，无需手动填写端口和 token。</div>
            {mcp?.binaryPath ? (
              <div>
                已自动使用当前后端二进制路径：
                <code className="select-text font-mono text-text-secondary">{mcp.binaryPath}</code>
              </div>
            ) : (
              <div className="text-text-muted">
                请将配置中的 <code className="font-mono text-text-secondary">{FALLBACK_BIN}</code> 替换为本机实际路径：
                开发仓库默认在 <code className="font-mono text-text-secondary">backend/bin/colab-gui-server</code>，打包版位于应用{' '}
                <code className="font-mono text-text-secondary">Resources/backend/colab-gui-server</code>。
              </div>
            )}
          </div>
        </div>

        <div className="flex gap-1 overflow-x-auto border-b border-white/10 pb-0">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`shrink-0 border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
                activeTab === tab.id
                  ? 'border-amber-accent text-amber-accent'
                  : 'border-transparent text-text-secondary hover:text-text-primary'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="space-y-3">
          <p className="text-[11.5px] text-text-secondary">{currentTab.hint}</p>
          {currentTab.blocks.map((block) => (
            <div key={block.id} className="overflow-hidden rounded-md border border-white/10 bg-canvas">
              <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-raised/60 px-3 py-1.5">
                <span className="text-[11px] font-medium text-text-secondary">{block.title}</span>
                <button
                  type="button"
                  onClick={() => copyBlock(block)}
                  className="inline-flex h-6 shrink-0 items-center gap-1 rounded bg-canvas px-2 text-[10.5px] text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
                  title="复制内容"
                >
                  {copiedId === block.id ? (
                    <Check className="h-3 w-3 text-teal-accent" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedId === block.id ? '已复制' : '复制'}
                </button>
              </div>
              <pre className="workbench-scroll select-text max-h-64 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-text-primary">
                <code>{block.code}</code>
              </pre>
            </div>
          ))}
        </div>

        <div className="rounded-md bg-canvas/70 px-3 py-2 text-[10.5px] text-text-muted">
          token 等同于完整控制权限（可执行命令、删除文件、停止会话），请勿分享给不受信任的 agent 或暴露到公网。
        </div>
      </div>
    </ModalDialog>
  );
}
