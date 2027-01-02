import { useMemo, useState } from 'react';
import { Check, Copy, Info } from 'lucide-react';
import type { McpStatus } from '../api/types';
import { ModalDialog } from '../components/ModalDialog';
import { useDemo } from '../demo/mockStore';
import { useLanguage, useT } from '../i18n';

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
  const t = useT();
  const language = useLanguage();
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
        label: t('modals.mcpConfig.tabPrompt'),
        hint: t('modals.mcpConfig.promptHint'),
        blocks: [
          {
            id: 'agent-prompt',
            title: t('modals.mcpConfig.agentPromptTitle'),
            language: 'text',
            code: t('modals.mcpConfig.agentPrompt', { bin, discoveryFile, endpoint }),
          },
        ],
      },
      {
        id: 'claude',
        label: 'Claude Code',
        hint: t('modals.mcpConfig.claudeHint'),
        blocks: [
          {
            id: 'claude-cmd',
            title: t('modals.mcpConfig.claudeCmdTitle'),
            language: 'bash',
            code: `claude mcp add colab-gui -- ${bin} --mcp-stdio`,
          },
          {
            id: 'claude-json',
            title: t('modals.mcpConfig.claudeJsonTitle'),
            language: 'json',
            code: mcpServersJson(bin),
          },
        ],
      },
      {
        id: 'codex',
        label: 'Codex',
        hint: t('modals.mcpConfig.codexHint'),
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
        hint: t('modals.mcpConfig.cursorHint'),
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
        hint: t('modals.mcpConfig.antigravityHint'),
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
        hint: t('modals.mcpConfig.opencodeHint'),
        blocks: [
          {
            id: 'opencode-cli',
            title: t('modals.mcpConfig.opencodeCliTitle'),
            language: 'bash',
            code: `opencode mcp add colab-gui --global -- ${bin} --mcp-stdio`,
          },
          {
            id: 'opencode-json',
            title: t('modals.mcpConfig.opencodeJsonTitle'),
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
        label: t('modals.mcpConfig.tabHttp'),
        hint: t('modals.mcpConfig.httpHint'),
        blocks: [
          {
            id: 'http-json',
            title: t('modals.mcpConfig.httpConfigTitle'),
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
            title: t('modals.mcpConfig.httpTokenTitle'),
            language: 'bash',
            code: `python3 -c 'import json, os; d = json.load(open(os.path.expanduser("${discoveryFile}"))); print(d["token"])'`,
          },
        ],
      },
      {
        id: 'remote',
        label: t('modals.mcpConfig.tabRemote'),
        hint: t('modals.mcpConfig.remoteHint'),
        blocks: [
          {
            id: 'remote-json',
            title: t('modals.mcpConfig.remoteConfigTitle'),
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
    [bin, discoveryFile, endpoint, language],
  );

  const currentTab = tabs.find((t) => t.id === activeTab) ?? tabs[0];

  const copyBlock = (block: CodeBlock) => {
    navigator.clipboard
      ?.writeText(block.code)
      .then(() => {
        setCopiedId(block.id);
        pushToast({ title: t('modals.mcpConfig.copiedToast', { title: block.title }), tone: 'info' });
        window.setTimeout(() => setCopiedId((id) => (id === block.id ? null : id)), 1600);
      })
      .catch(() => {
        pushToast({ title: t('modals.mcpConfig.copyFailed'), tone: 'error' });
      });
  };

  return (
    <ModalDialog
      open={open}
      title={t('modals.mcpConfig.title')}
      subtitle={t('modals.mcpConfig.subtitle')}
      onClose={onClose}
      wide
    >
      <div className="space-y-4">
        <div className="flex items-start gap-2 rounded-md bg-canvas px-3 py-2 text-[11.5px] text-text-secondary">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-accent" />
          <div className="space-y-1">
            <div>{t('modals.mcpConfig.usageNote')}</div>
            {mcp?.binaryPath ? (
              <div>
                {t('modals.mcpConfig.autoBinaryPath')}
                <code className="select-text font-mono text-text-secondary">{mcp.binaryPath}</code>
              </div>
            ) : (
              <div className="text-text-muted">
                {t('modals.mcpConfig.fallbackBinPrefix')}{' '}
                <code className="font-mono text-text-secondary">{FALLBACK_BIN}</code>{' '}
                {t('modals.mcpConfig.fallbackBinAfterBinary')}{' '}
                <code className="font-mono text-text-secondary">backend/bin/colab-gui-server</code>
                {t('modals.mcpConfig.fallbackBinAfterRepo')}{' '}
                <code className="font-mono text-text-secondary">Resources/backend/colab-gui-server</code>
                {t('modals.mcpConfig.fallbackBinSuffix')}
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
                  title={t('modals.mcpConfig.copyContent')}
                >
                  {copiedId === block.id ? (
                    <Check className="h-3 w-3 text-teal-accent" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedId === block.id ? t('modals.mcpConfig.copied') : t('modals.mcpConfig.copy')}
                </button>
              </div>
              <pre className="workbench-scroll select-text max-h-64 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-text-primary">
                <code>{block.code}</code>
              </pre>
            </div>
          ))}
        </div>

        <div className="rounded-md bg-canvas/70 px-3 py-2 text-[10.5px] text-text-muted">
          {t('modals.mcpConfig.tokenWarning')}
        </div>
      </div>
    </ModalDialog>
  );
}
