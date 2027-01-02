import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Account, AppTemplate, DeploymentInfo, SessionInfo } from '../api/types';
import { NewSessionModal } from './NewSessionModal';

const mockCreateSession = vi.fn();
const mockDeployTemplate = vi.fn();
const mockStopSession = vi.fn();
const mockReloadLiveState = vi.fn().mockResolvedValue(undefined);

const MOCK_ACCOUNTS: Account[] = [
  {
    id: 'acc-alice',
    email: 'alice.ml@gmail.com',
    displayName: 'Alice Lin',
    initials: 'AL',
    avatarColor: '#f59e0b',
    usage: {
      paidComputeUnitsBalance: 142.8,
      consumptionRateHourly: 0,
      assignmentsCount: 0,
      fetchedAt: '2027-01-01T00:00:00Z',
    },
    sessions: [],
  },
  {
    id: 'acc-bob',
    email: 'bob.research@gmail.com',
    displayName: 'Bob Zhang',
    initials: 'BZ',
    avatarColor: '#2dd4bf',
    usage: {
      paidComputeUnitsBalance: 64.5,
      consumptionRateHourly: 0,
      assignmentsCount: 0,
      fetchedAt: '2027-01-01T00:00:00Z',
    },
    sessions: [],
  },
];

const MOCK_COMFYUI: AppTemplate = {
  schemaVersion: 1,
  id: 'comfyui',
  name: 'ComfyUI',
  description: '声明式 ComfyUI 推理模板',
  category: 'inference',
  builtin: true,
  runtime: {
    accelerator: 'L4',
    highMem: false,
    sessionNamePrefix: 'comfyui',
    requireDrive: true,
    mountPath: '/content/drive',
  },
  params: [
    {
      key: 'INSTALL_MANAGER',
      label: '安装 ComfyUI-Manager',
      type: 'boolean',
      default: true,
      required: false,
    },
    {
      key: 'EXTRA_ARGS',
      label: '额外启动参数',
      type: 'string',
      default: '--preview-method auto',
      required: false,
    },
    {
      key: 'HF_TOKEN',
      label: 'Hugging Face Token',
      type: 'secret',
      required: false,
    },
  ],
  lifecycle: {
    runMode: 'service',
    startScript: 'echo start',
  },
  ports: [
    {
      remotePort: 8188,
      localPort: 0,
      bindAddress: '127.0.0.1',
      label: 'ComfyUI',
      protocol: 'http',
    },
  ],
};

const MOCK_TRAINER: AppTemplate = {
  schemaVersion: 1,
  id: 'ai-toolkit',
  name: 'AI Toolkit',
  description: '训练模板',
  category: 'training',
  runtime: {
    accelerator: 'A100',
    highMem: true,
    sessionNamePrefix: 'train',
    requireDrive: true,
    mountPath: '/content/drive',
  },
  params: [
    {
      key: 'EPOCHS',
      label: '训练轮数',
      type: 'number',
      default: 10,
      required: true,
    },
    {
      key: 'API_KEY',
      label: 'API Key',
      type: 'secret',
      required: true,
    },
  ],
  lifecycle: {
    runMode: 'task',
    startScript: 'echo train',
  },
};

let mockTemplates: AppTemplate[] = [MOCK_COMFYUI];

vi.mock('../demo/mockStore', () => ({
  useDemo: () => ({
    accounts: MOCK_ACCOUNTS,
    templates: mockTemplates,
    createSession: mockCreateSession,
    deployTemplate: mockDeployTemplate,
    apiClient: null,
    stopSession: mockStopSession,
    reloadLiveState: mockReloadLiveState,
  }),
}));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

beforeEach(() => {
  mockTemplates = [MOCK_COMFYUI];
  MOCK_ACCOUNTS[0].sessions = [];
  mockCreateSession.mockReset();
  mockDeployTemplate.mockReset();
  mockStopSession.mockReset();
  mockReloadLiveState.mockClear();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

const CREATED_SESSION: SessionInfo = {
  name: 'comfyui-01',
  accountId: 'acc-alice',
  accelerator: 'L4',
  highMem: false,
  status: 'running',
  driveMounted: false,
  mountPath: '/content/drive',
  uptimeMinutes: 0,
  webUrl: 'https://colab.research.google.com/notebooks/empty.ipynb',
};

const STARTED_DEPLOYMENT: DeploymentInfo = {
  deployId: 'deploy-1',
  accountId: 'acc-alice',
  sessionName: 'comfyui-01',
  templateId: 'comfyui',
  templateName: 'ComfyUI',
  runMode: 'service',
  phase: 'pending',
  status: 'pending',
  snapshotEnabled: false,
  forwardedPorts: [],
  updatedAt: '2027-01-01T00:00:00Z',
};

describe('NewSessionModal', () => {
  it('keeps blank mode behavior unchanged by default', async () => {
    const onClose = vi.fn();
    const onDeploymentStarted = vi.fn();
    mockCreateSession.mockResolvedValue({ ...CREATED_SESSION, name: 'my-blank', accelerator: 'T4' });

    render(
      <NewSessionModal
        open={true}
        defaultAccountId="acc-alice"
        onClose={onClose}
        onDeploymentStarted={onDeploymentStarted}
      />,
    );

    const blankTab = screen.getByRole('button', { name: '空白创建' });
    expect(blankTab.getAttribute('aria-pressed')).toBe('true');

    const nameInput = screen.getByPlaceholderText('例如：my-session') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'my-blank' } });

    fireEvent.click(screen.getByRole('button', { name: '申请会话' }));

    await waitFor(() => {
      expect(mockCreateSession).toHaveBeenCalledWith('acc-alice', 'my-blank', 'T4', false);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(mockDeployTemplate).not.toHaveBeenCalled();
    expect(onDeploymentStarted).not.toHaveBeenCalled();
  });

  it('opens directly in template mode with the requested template preselected', () => {
    mockTemplates = [MOCK_COMFYUI, MOCK_TRAINER];
    render(
      <NewSessionModal
        open={true}
        defaultAccountId="acc-alice"
        defaultTemplateId="ai-toolkit"
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: '模板创建' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '空白创建' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: /A100 GPU/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText(/训练轮数/)).toBeTruthy();
    const nameInput = screen.getByPlaceholderText('例如：my-session') as HTMLInputElement;
    expect(nameInput.value.startsWith('train-')).toBe(true);
  });

  it('prompts to close existing sessions when allocation is refused and retries creation', async () => {
    const onClose = vi.fn();
    const onDeploymentStarted = vi.fn();
    MOCK_ACCOUNTS[0].sessions = [
      {
        name: 'old-session',
        accountId: 'acc-alice',
        accelerator: 'CPU',
        highMem: false,
        status: 'running',
        driveMounted: false,
        mountPath: '/content/drive',
        uptimeMinutes: 12,
        webUrl: 'https://colab.research.google.com/',
      },
    ];
    mockCreateSession
      .mockRejectedValueOnce(
        new Error('colab: allocation refused: colab new -s comfyui-01 failed: exit status 1'),
      )
      .mockResolvedValueOnce({ ...CREATED_SESSION, name: 'comfyui-01' });
    mockDeployTemplate.mockResolvedValue(STARTED_DEPLOYMENT);

    render(
      <NewSessionModal
        open={true}
        defaultAccountId="acc-alice"
        defaultTemplateId="comfyui"
        onClose={onClose}
        onDeploymentStarted={onDeploymentStarted}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));

    await waitFor(() => {
      expect(screen.getByText('当前账号会话已满')).toBeTruthy();
    });
    expect(screen.getByText('old-session')).toBeTruthy();
    expect(mockDeployTemplate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /关闭选中并继续/ }));

    await waitFor(() => {
      expect(mockStopSession).toHaveBeenCalledWith('acc-alice', 'old-session');
      expect(mockCreateSession).toHaveBeenCalledTimes(2);
      expect(mockDeployTemplate).toHaveBeenCalled();
      expect(onDeploymentStarted).toHaveBeenCalledWith(STARTED_DEPLOYMENT);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('prefills accelerator, session name suggestion, and dynamic params in template mode', async () => {
    const onClose = vi.fn();
    const onDeploymentStarted = vi.fn();

    let resolveSession!: (s: SessionInfo | null) => void;
    mockCreateSession.mockImplementation(
      () =>
        new Promise<SessionInfo | null>((resolve) => {
          resolveSession = resolve;
        }),
    );
    mockDeployTemplate.mockResolvedValue(STARTED_DEPLOYMENT);

    render(
      <NewSessionModal
        open={true}
        defaultAccountId="acc-alice"
        onClose={onClose}
        onDeploymentStarted={onDeploymentStarted}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));

    expect(screen.getByText('需要 Drive')).toBeTruthy();
    expect(screen.getByText(/8188/)).toBeTruthy();

    const nameInput = screen.getByPlaceholderText('例如：my-session') as HTMLInputElement;
    expect(nameInput.value.startsWith('comfyui-')).toBe(true);

    const l4Button = screen.getByRole('button', { name: /L4 GPU/ });
    expect(l4Button.getAttribute('aria-pressed')).toBe('true');

    const managerCheckbox = screen.getByLabelText(/安装 ComfyUI-Manager/) as HTMLInputElement;
    expect(managerCheckbox.type).toBe('checkbox');
    expect(managerCheckbox.checked).toBe(true);

    const extraArgsInput = screen.getByLabelText(/额外启动参数/) as HTMLInputElement;
    expect(extraArgsInput.type).toBe('text');
    expect(extraArgsInput.value).toBe('--preview-method auto');

    const hfTokenInput = screen.getByLabelText(/Hugging Face Token/) as HTMLInputElement;
    expect(hfTokenInput.type).toBe('password');
    expect(hfTokenInput.getAttribute('autocomplete')).toBe('off');

    fireEvent.change(extraArgsInput, { target: { value: '--lowvram' } });
    fireEvent.click(managerCheckbox);
    fireEvent.change(hfTokenInput, { target: { value: 'hf_secret_12345' } });

    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /正在申请会话…/ })).toBeTruthy();
    });
    expect(onClose).not.toHaveBeenCalled();

    const createdName = nameInput.value;
    resolveSession({ ...CREATED_SESSION, name: createdName });

    await waitFor(() => {
      expect(mockDeployTemplate).toHaveBeenCalledWith('acc-alice', createdName, {
        templateId: 'comfyui',
        params: {
          INSTALL_MANAGER: false,
          EXTRA_ARGS: '--lowvram',
          HF_TOKEN: 'hf_secret_12345',
        },
      });
      expect(onDeploymentStarted).toHaveBeenCalledWith(STARTED_DEPLOYMENT);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('preserves manually edited session name when switching templates', () => {
    mockTemplates = [MOCK_COMFYUI, MOCK_TRAINER];

    render(
      <NewSessionModal open={true} defaultAccountId="acc-alice" onClose={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));

    const nameInput = screen.getByPlaceholderText('例如：my-session') as HTMLInputElement;
    expect(nameInput.value.startsWith('comfyui-')).toBe(true);

    fireEvent.change(nameInput, { target: { value: 'custom-run' } });
    fireEvent.click(screen.getByRole('button', { name: /AI Toolkit/ }));

    expect(nameInput.value).toBe('custom-run');
    expect(screen.getByRole('button', { name: /A100 GPU/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps modal open and shows error when createSession rejects', async () => {
    const onClose = vi.fn();
    const onDeploymentStarted = vi.fn();
    mockCreateSession.mockRejectedValue(new Error('quota exceeded'));

    render(
      <NewSessionModal
        open={true}
        defaultAccountId="acc-alice"
        onClose={onClose}
        onDeploymentStarted={onDeploymentStarted}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));
    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('quota exceeded');
    });
    expect(mockDeployTemplate).not.toHaveBeenCalled();
    expect(onDeploymentStarted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps modal open and shows error when createSession returns null', async () => {
    const onClose = vi.fn();
    const onDeploymentStarted = vi.fn();
    mockCreateSession.mockResolvedValue(null);

    render(
      <NewSessionModal
        open={true}
        defaultAccountId="acc-alice"
        onClose={onClose}
        onDeploymentStarted={onDeploymentStarted}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));
    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
    expect(mockDeployTemplate).not.toHaveBeenCalled();
    expect(onDeploymentStarted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps modal open and shows error when deployTemplate fails', async () => {
    const onClose = vi.fn();
    const onDeploymentStarted = vi.fn();
    mockCreateSession.mockResolvedValue(CREATED_SESSION);
    mockDeployTemplate.mockResolvedValue(null);

    render(
      <NewSessionModal
        open={true}
        defaultAccountId="acc-alice"
        onClose={onClose}
        onDeploymentStarted={onDeploymentStarted}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));
    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));

    await waitFor(() => {
      expect(mockDeployTemplate).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('alert')).toBeTruthy();
    });
    expect(onDeploymentStarted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('clears secret inputs on close and never persists secrets to localStorage', () => {
    const { rerender } = render(
      <NewSessionModal open={true} defaultAccountId="acc-alice" onClose={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));
    const hfTokenInput = screen.getByLabelText(/Hugging Face Token/) as HTMLInputElement;
    fireEvent.change(hfTokenInput, { target: { value: 'hf_top_secret' } });
    expect(localStorage.length).toBe(0);

    rerender(<NewSessionModal open={false} defaultAccountId="acc-alice" onClose={vi.fn()} />);
    rerender(<NewSessionModal open={true} defaultAccountId="acc-alice" onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));
    const reopenedInput = screen.getByLabelText(/Hugging Face Token/) as HTMLInputElement;
    expect(reopenedInput.value).toBe('');
  });

  it('renders number params and validates required params before submitting', async () => {
    mockTemplates = [MOCK_TRAINER];
    mockCreateSession.mockResolvedValue({ ...CREATED_SESSION, name: 'train-01', accelerator: 'A100' });
    mockDeployTemplate.mockResolvedValue({ ...STARTED_DEPLOYMENT, templateId: 'ai-toolkit' });

    render(<NewSessionModal open={true} defaultAccountId="acc-alice" onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));

    const epochsInput = screen.getByLabelText(/训练轮数/) as HTMLInputElement;
    expect(epochsInput.type).toBe('number');
    expect(epochsInput.value).toBe('10');

    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('API Key');
    });
    expect(mockCreateSession).not.toHaveBeenCalled();

    const apiKeyInput = screen.getByLabelText(/API Key/) as HTMLInputElement;
    fireEvent.change(epochsInput, { target: { value: '25' } });
    fireEvent.change(apiKeyInput, { target: { value: 'sk-test-123' } });

    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));
    await waitFor(() => {
      expect(mockDeployTemplate).toHaveBeenCalledWith('acc-alice', expect.stringMatching(/^train-/), {
        templateId: 'ai-toolkit',
        params: {
          EPOCHS: 25,
          API_KEY: 'sk-test-123',
        },
      });
    });
  });

  it('keeps manually selected account when defaultAccountId is set', async () => {
    mockCreateSession.mockResolvedValue({ ...CREATED_SESSION, accountId: 'acc-bob', name: 'bob-sess' });
    mockDeployTemplate.mockResolvedValue({ ...STARTED_DEPLOYMENT, accountId: 'acc-bob', sessionName: 'bob-sess' });

    const { rerender } = render(
      <NewSessionModal open={true} defaultAccountId="acc-alice" onClose={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /alice\.ml@gmail\.com/ }));
    fireEvent.click(screen.getByRole('option', { name: /bob\.research@gmail\.com/ }));
    expect(screen.getByRole('button', { name: /bob\.research@gmail\.com/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '申请会话' }));
    await waitFor(() => {
      expect(mockCreateSession).toHaveBeenCalledWith('acc-bob', '', 'T4', false);
    });

    mockCreateSession.mockClear();
    rerender(<NewSessionModal open={false} defaultAccountId="acc-alice" onClose={vi.fn()} />);
    rerender(<NewSessionModal open={true} defaultAccountId="acc-alice" onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));
    fireEvent.click(screen.getByRole('button', { name: /alice\.ml@gmail\.com/ }));
    fireEvent.click(screen.getByRole('option', { name: /bob\.research@gmail\.com/ }));
    expect(screen.getByRole('button', { name: /bob\.research@gmail\.com/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));
    await waitFor(() => {
      expect(mockCreateSession).toHaveBeenCalledWith('acc-bob', expect.stringMatching(/^comfyui-/), 'L4', false);
      expect(mockDeployTemplate).toHaveBeenCalledWith(
        'acc-bob',
        'bob-sess',
        expect.objectContaining({ templateId: 'comfyui' }),
      );
    });
  });

  it('reuses created session on retry after deployTemplate returns null or rejects', async () => {
    const onClose = vi.fn();
    const onDeploymentStarted = vi.fn();
    mockCreateSession.mockResolvedValue(CREATED_SESSION);
    mockDeployTemplate
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('ssh refused'))
      .mockResolvedValueOnce(STARTED_DEPLOYMENT);

    render(
      <NewSessionModal
        open={true}
        defaultAccountId="acc-alice"
        onClose={onClose}
        onDeploymentStarted={onDeploymentStarted}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));
    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('comfyui-01');
    });
    expect(mockCreateSession).toHaveBeenCalledTimes(1);
    expect(mockDeployTemplate).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));
    await waitFor(() => {
      const alertText = screen.getByRole('alert').textContent ?? '';
      expect(alertText).toContain('comfyui-01');
      expect(alertText).toContain('ssh refused');
    });
    expect(mockCreateSession).toHaveBeenCalledTimes(1);
    expect(mockDeployTemplate).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));
    await waitFor(() => {
      expect(onDeploymentStarted).toHaveBeenCalledWith(STARTED_DEPLOYMENT);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(mockCreateSession).toHaveBeenCalledTimes(1);
    expect(mockDeployTemplate).toHaveBeenCalledTimes(3);
  });

  it('clears createdSession when switching templates after a failed deployTemplate', async () => {
    mockTemplates = [MOCK_COMFYUI, MOCK_TRAINER];
    const trainerSession: SessionInfo = {
      ...CREATED_SESSION,
      name: 'train-01',
      accelerator: 'A100',
      highMem: true,
    };
    const trainerDeployment: DeploymentInfo = {
      ...STARTED_DEPLOYMENT,
      deployId: 'deploy-train',
      sessionName: 'train-01',
      templateId: 'ai-toolkit',
      templateName: 'AI Toolkit',
    };
    mockCreateSession
      .mockResolvedValueOnce(CREATED_SESSION)
      .mockResolvedValueOnce(trainerSession);
    mockDeployTemplate
      .mockRejectedValueOnce(new Error('comfy deploy failed'))
      .mockResolvedValueOnce(trainerDeployment);

    const onDeploymentStarted = vi.fn();
    render(
      <NewSessionModal
        open={true}
        defaultAccountId="acc-alice"
        onClose={vi.fn()}
        onDeploymentStarted={onDeploymentStarted}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));
    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('comfy deploy failed');
    });
    expect(mockCreateSession).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /AI Toolkit/ }));
    fireEvent.change(screen.getByLabelText(/API Key/), { target: { value: 'sk-train-123' } });
    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));

    await waitFor(() => {
      expect(mockCreateSession).toHaveBeenCalledTimes(2);
      expect(mockCreateSession).toHaveBeenLastCalledWith('acc-alice', 'train-01', 'A100', true);
      expect(mockDeployTemplate).toHaveBeenLastCalledWith('acc-alice', 'train-01', {
        templateId: 'ai-toolkit',
        params: {
          EPOCHS: 10,
          API_KEY: 'sk-train-123',
        },
      });
      expect(onDeploymentStarted).toHaveBeenCalledWith(trainerDeployment);
    });
  });

  it('ignores stale in-flight submit results after closing modal', async () => {
    const onClose = vi.fn();
    const onDeploymentStarted = vi.fn();
    let resolveSession!: (s: SessionInfo | null) => void;
    mockCreateSession.mockImplementation(
      () =>
        new Promise<SessionInfo | null>((resolve) => {
          resolveSession = resolve;
        }),
    );
    mockDeployTemplate.mockResolvedValue(STARTED_DEPLOYMENT);

    const { rerender } = render(
      <NewSessionModal
        open={true}
        defaultAccountId="acc-alice"
        onClose={onClose}
        onDeploymentStarted={onDeploymentStarted}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));
    fireEvent.click(screen.getByRole('button', { name: '申请并部署' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /正在申请会话…/ })).toBeTruthy();
    });

    rerender(
      <NewSessionModal
        open={false}
        defaultAccountId="acc-alice"
        onClose={onClose}
        onDeploymentStarted={onDeploymentStarted}
      />,
    );
    rerender(
      <NewSessionModal
        open={true}
        defaultAccountId="acc-alice"
        onClose={onClose}
        onDeploymentStarted={onDeploymentStarted}
      />,
    );

    resolveSession(CREATED_SESSION);
    await new Promise((r) => setTimeout(r, 20));

    expect(mockDeployTemplate).not.toHaveBeenCalled();
    expect(onDeploymentStarted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('applies template defaults when templates load asynchronously in template mode', async () => {
    mockTemplates = [];

    const { rerender } = render(
      <NewSessionModal open={true} defaultAccountId="acc-alice" onClose={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: '模板创建' }));
    expect(screen.getByText(/暂无可用模板/)).toBeTruthy();

    mockTemplates = [MOCK_COMFYUI];
    rerender(<NewSessionModal open={true} defaultAccountId="acc-alice" onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /L4 GPU/ }).getAttribute('aria-pressed')).toBe('true');
      const nameInput = screen.getByPlaceholderText('例如：my-session') as HTMLInputElement;
      expect(nameInput.value.startsWith('comfyui-')).toBe(true);
      const extraArgsInput = screen.getByLabelText(/额外启动参数/) as HTMLInputElement;
      expect(extraArgsInput.value).toBe('--preview-method auto');
      const managerCheckbox = screen.getByLabelText(/安装 ComfyUI-Manager/) as HTMLInputElement;
      expect(managerCheckbox.checked).toBe(true);
    });
  });
});
