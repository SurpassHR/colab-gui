import type { Message } from '../../types';
import type { modalsZh } from '../zh/modals';

export const modalsEn: Record<keyof typeof modalsZh, Message> = {
  'modals.newSession.title': 'Request a new Colab session',
  'modals.newSession.subtitle': 'Runs colab --auth=adc --config <account>/sessions.json new.',
  'modals.newSession.creationMode': 'Creation mode',
  'modals.newSession.modeBlank': 'Blank',
  'modals.newSession.modeTemplate': 'Template',
  'modals.newSession.appTemplate': 'App template',
  'modals.newSession.noTemplates':
    'No templates available. Create one via MCP or refresh the template list.',
  'modals.newSession.categoryInference': 'Inference',
  'modals.newSession.categoryTraining': 'Training',
  'modals.newSession.categoryDev': 'Dev',
  'modals.newSession.categoryOther': 'Other',
  'modals.newSession.requireDrive': 'Drive required',
  'modals.newSession.portsSummary': 'Ports {ports}',
  'modals.newSession.googleAccount': 'Google account',
  'modals.newSession.selectAccount': 'Select Google account',
  'modals.newSession.sessionName': 'Session name',
  'modals.newSession.sessionNamePlaceholder': 'e.g. my-session',
  'modals.newSession.accelerator': 'Accelerator',
  'modals.newSession.currentAccount': 'Current account: {tier}',
  'modals.newSession.eligibleGpus': ' (available: {gpus})',
  'modals.newSession.tierRestricted': 'restricted',
  'modals.newSession.acceleratorUnavailable':
    'Current account tier ({tier}) cannot create {label}',
  'modals.newSession.unavailableForTier': 'Unavailable on current tier',
  'modals.newSession.highMemTitle': 'Request High-RAM',
  'modals.newSession.highMemDesc': 'Requires Colab Pro / Pro+ (ignored for L4 / TPU)',
  'modals.newSession.templateParams': 'Template parameters',
  'modals.newSession.selectTemplateError': 'Please select an app template.',
  'modals.newSession.requiredParam': 'Please fill in required parameter: {label}',
  'modals.newSession.invalidNumber': 'Parameter {label} must be a valid number',
  'modals.newSession.requestingSession': 'Requesting session…',
  'modals.newSession.requestFailed':
    'Failed to request session. Check the account status or try again later.',
  'modals.newSession.startingDeploy': 'Starting deployment…',
  'modals.newSession.deployFailedWithReason':
    'Session {name} was created, but starting the template deployment failed: {error}',
  'modals.newSession.deployFailed':
    'Session {name} was created, but starting the template deployment failed.',
  'modals.newSession.sessionFullAria': 'Session limit reached',
  'modals.newSession.sessionFullTitle': 'No session slots left on this account',
  'modals.newSession.sessionFullBody':
    'Select existing sessions to close; a new session will be created automatically afterwards.',
  'modals.newSession.sessionFullBodyNamed':
    'Select existing sessions to close; the new session "{name}" will be created automatically afterwards.',
  'modals.newSession.remoteOnly': 'Remote',
  'modals.newSession.selectAtLeastOne': 'Select at least one existing session to close.',
  'modals.newSession.closeFailed': 'Failed to close sessions: {failures}',
  'modals.newSession.noRunningSessions':
    'No running sessions found on this account. Refresh the list and try again, or cancel and check session status manually.',
  'modals.newSession.refreshList': 'Refresh list',
  'modals.newSession.cancel': 'Cancel',
  'modals.newSession.closeSelectedAndContinue': 'Close selected and continue',
  'modals.newSession.closeSelectedAndContinueCount': 'Close selected and continue ({count})',
  'modals.newSession.createAndDeploy': 'Create and deploy',
  'modals.newSession.createSession': 'Create session',

  'modals.addAccount.isolatedChrome': 'Isolated Chrome',
  'modals.addAccount.authWindowOpenedProfile':
    'Opened Google authorization page in {profile}',
  'modals.addAccount.authWindowOpenedIsolated':
    'Opened Google authorization page in an isolated Chrome instance',
  'modals.addAccount.authWindowDetail':
    'After approving, copy the authorization code shown on the page and paste it back here',
  'modals.addAccount.authCodeRequired':
    'Paste the authorization code shown on the Google authorization page first',
  'modals.addAccount.accountConnected': 'Google account connected',
  'modals.addAccount.connectedProfileDetail':
    'Bound to Chrome profile "{profile}". Drive mounts for this account will use it automatically',
  'modals.addAccount.savedAdc': 'Saved standalone adc.json with 0600 permissions',
  'modals.addAccount.title': 'Add Google account',
  'modals.addAccount.subtitle':
    'Authorize in native Chrome isolated per profile to avoid Google blocking built-in browser login.',
  'modals.addAccount.profileTitle':
    'Choose the Chrome profile for authorization and Drive mounting',
  'modals.addAccount.profileDesc':
    'Select a Chrome profile already signed in to the target account (no need to re-enter the password or read the keychain). Future Google Drive mounts for this account will open in the same profile automatically, avoiding account mix-ups.',
  'modals.addAccount.isolatedOption':
    'Create a new isolated Chrome environment (do not reuse an existing profile)',
  'modals.addAccount.profileAriaLabel': 'Chrome profile',
  'modals.addAccount.authPageOpened': 'Authorization page opened in native Chrome',
  'modals.addAccount.reopen': 'Reopen',
  'modals.addAccount.authCodePrompt':
    'Click "Allow" in Chrome, then copy the authorization code shown on the page and paste it below:',
  'modals.addAccount.demoEmail': 'Simulated account email (Demo mode)',
  'modals.addAccount.credentialNotePrefix': 'Credentials are stored with',
  'modals.addAccount.credentialNoteMiddle': 'permissions in a standalone',
  'modals.addAccount.credentialNoteSuffix':
    'file, without modifying the system keychain or default browser state.',
  'modals.addAccount.verifying': 'Verifying…',
  'modals.addAccount.completeAuth': 'Complete account setup',
  'modals.addAccount.opening': 'Opening…',
  'modals.addAccount.openChromeAuth': 'Open Chrome to get authorization code',
  'modals.addAccount.cancel': 'Cancel',

  'modals.mcpConfig.title': 'MCP configuration wizard',
  'modals.mcpConfig.subtitle':
    'Let other agents (Claude Code / Codex / Cursor / Antigravity, etc.) connect to the current colab-gui MCP service.',
  'modals.mcpConfig.usageNote':
    'Start colab-gui before use; the stdio bridge reads the discovery file automatically, so there is no need to fill in the port or token manually.',
  'modals.mcpConfig.autoBinaryPath': 'Automatically using the current backend binary path:',
  'modals.mcpConfig.fallbackBinPrefix': 'Replace',
  'modals.mcpConfig.fallbackBinAfterBinary':
    'in the config with the actual local path: in the dev repo it is usually at',
  'modals.mcpConfig.fallbackBinAfterRepo': ', and in the packaged app at',
  'modals.mcpConfig.fallbackBinSuffix': '.',
  'modals.mcpConfig.tabPrompt': 'Copy for Agent',
  'modals.mcpConfig.promptHint':
    'Send this prompt directly to any coding agent so it can complete the MCP setup using its own client configuration format.',
  'modals.mcpConfig.agentPromptTitle': 'Generic Agent self-configuration prompt',
  'modals.mcpConfig.agentPrompt': `Configure the locally running colab-gui MCP service into your own MCP client configuration so it is available in future sessions.

Connection info:
- Recommended: stdio bridge
- Executable: {bin}
- Launch args: --mcp-stdio
- Discovery file: {discoveryFile}
- HTTP endpoint (fallback): {endpoint}

Requirements:
1. First confirm colab-gui is running; if the discovery file does not exist, prompt me to start colab-gui before continuing.
2. Prefer the stdio bridge; write an MCP server named "colab-gui" using your client's correct configuration format and location:
   - OpenCode V2: under mcp.servers in ~/.config/opencode/opencode.json, type local, command ["{bin}", "--mcp-stdio"];
   - Codex: [mcp_servers.colab-gui] in ~/.codex/config.toml;
   - Claude Code / Cursor / Antigravity, etc.: use their own mcpServers JSON config or official CLI.
3. Back up the configuration before editing, and keep other existing MCP servers and unrelated settings.
4. Verify after configuring (e.g. list available tools and confirm the colab_* tools appear), then tell me which file you changed and the verification result.
5. Do not write tokens to logs or output them in the conversation.`,
  'modals.mcpConfig.claudeHint':
    'The stdio bridge is recommended; start colab-gui first, then run the command in a terminal or write the project config.',
  'modals.mcpConfig.claudeCmdTitle': 'One-line command',
  'modals.mcpConfig.claudeJsonTitle': 'Project .mcp.json',
  'modals.mcpConfig.codexHint':
    'Write to ~/.codex/config.toml; also reads the running colab-gui automatically via the stdio bridge.',
  'modals.mcpConfig.cursorHint':
    'Write to the project .cursor/mcp.json or the Cursor global MCP config.',
  'modals.mcpConfig.antigravityHint':
    'Write to the local plugin mcp_config.json (or global ~/.gemini/config/mcp_config.json).',
  'modals.mcpConfig.opencodeHint':
    'OpenCode V2 supports the CLI or a config file; the local stdio bridge is recommended. Config changes hot-reload automatically, no restart needed.',
  'modals.mcpConfig.opencodeCliTitle': 'Add via CLI (writes global config)',
  'modals.mcpConfig.opencodeJsonTitle':
    '~/.config/opencode/opencode.json or project opencode.json',
  'modals.mcpConfig.tabHttp': 'Direct HTTP',
  'modals.mcpConfig.httpHint':
    'For clients that support Streamable HTTP. The port and token change every time colab-gui starts, so fetch them again after a restart.',
  'modals.mcpConfig.httpConfigTitle': 'Streamable HTTP config',
  'modals.mcpConfig.httpTokenTitle': 'Read current token (from discovery file)',
  'modals.mcpConfig.tabRemote': 'Remote SSH',
  'modals.mcpConfig.remoteHint':
    'For an agent on another machine: run the stdio bridge over SSH so MCP traffic still goes through the SSH tunnel.',
  'modals.mcpConfig.remoteConfigTitle': 'Remote Agent MCP config',
  'modals.mcpConfig.copiedToast': 'Copied: {title}',
  'modals.mcpConfig.copyFailed': 'Copy failed. Select the text and copy it manually.',
  'modals.mcpConfig.copyContent': 'Copy content',
  'modals.mcpConfig.copied': 'Copied',
  'modals.mcpConfig.copy': 'Copy',
  'modals.mcpConfig.tokenWarning':
    'The token grants full control (run commands, delete files, stop sessions). Do not share it with untrusted agents or expose it publicly.',

  'modals.settings.upToDate': 'Up to date',
  'modals.settings.upToDateWithVersion': 'Up to date (v{version})',
  'modals.settings.devUpdateDisabled': 'Auto-update is disabled in development mode',
  'modals.settings.checkFailed': 'Check failed: {message}',
  'modals.settings.networkError': 'network error',
  'modals.settings.title': 'Workbench settings',
  'modals.settings.subtitle':
    'Configure the proxy, Colab CLI path, default mount path, authorization browser, and SSH terminal environment.',
  'modals.settings.proxyLabel':
    'In-app proxy override (leave empty to inherit system environment variables)',
  'modals.settings.colabBinaryLabel': 'colab executable path',
  'modals.settings.defaultMountPathLabel': 'Default Drive mount path',
  'modals.settings.authBrowserLabel': 'Google authorization browser policy',
  'modals.settings.authBrowserElectron':
    'Electron built-in isolated partition (default, strips Electron UA)',
  'modals.settings.authBrowserChrome':
    'Separate external Chrome / Chromium profile directory (fallback for risk control or Passkey)',
  'modals.settings.sshTerminalSection': 'SSH terminal environment',
  'modals.settings.defaultShell': 'Default shell',
  'modals.settings.localeLabel': 'Locale (LANG / LC_ALL)',
  'modals.settings.terminalFont': 'Terminal font',
  'modals.settings.fallbackFontLabel': 'Fallback font (for missing glyphs such as CJK)',
  'modals.settings.noFallbackFont': 'None (unspecified)',
  'modals.settings.terminalFontSizeLabel': 'Terminal font size (8–40 px)',
  'modals.settings.autoInstallZshTitle': 'Silently install zsh when missing',
  'modals.settings.autoInstallZshDesc': 'Auto-install zsh on the remote Colab VM via apt-get',
  'modals.settings.autoInstallOhMyZshTitle': 'Silently install Oh My Zsh when missing',
  'modals.settings.autoInstallOhMyZshDesc':
    'Unattended install to remote ~/.oh-my-zsh without overwriting an existing .zshrc',
  'modals.settings.syntaxHighlightingDesc':
    'Enable zsh command syntax highlighting (auto-installs the plugin to remote ~/.oh-my-zsh/custom/plugins)',
  'modals.settings.autosuggestionsDesc':
    'Show grey suggestions based on command history',
  'modals.settings.robbyrussellTitle': 'robbyrussell theme',
  'modals.settings.robbyrussellDesc': 'Set ZSH_THEME="robbyrussell"',
  'modals.settings.showWelcomeTitle': 'Show welcome page on startup',
  'modals.settings.showWelcomeDesc':
    'On: do not restore last terminal tabs on startup, pick an active session on the welcome page; Off: restore previously open terminal tabs',
  'modals.settings.autoForwardTitle': 'Auto-forward newly discovered remote ports',
  'modals.settings.autoForwardDesc':
    'Off by default; when enabled, newly detected listening ports are automatically mapped to 127.0.0.1',
  'modals.settings.appUpdateTitle': 'App version and updates',
  'modals.settings.currentVersion': 'Current version v{version}',
  'modals.settings.desktopApp': 'Desktop app',
  'modals.settings.checkingUpdates': 'Checking…',
  'modals.settings.checkUpdates': 'Check for updates',
  'modals.settings.cancel': 'Cancel',
  'modals.settings.saveSettings': 'Save settings',

  'modals.driveMount.title': 'Mount Google Drive — {session}',
  'modals.driveMount.subtitle':
    'Locked to target account {email} to avoid account mix-ups and HTTP 400 errors.',
  'modals.driveMount.systemBrowserAuth':
    'Complete Google authorization in the system default browser',
  'modals.driveMount.mountPathLabel': 'Mount path:',
  'modals.driveMount.reopenAuthPage': 'Reopen authorization page',
  'modals.driveMount.mountedDone':
    'Mounted! The file tree has been refreshed automatically; you can now browse {path}/MyDrive.',
  'modals.driveMount.authUrlLabel': 'Authorization URL:',
  'modals.driveMount.done': 'Done',
  'modals.driveMount.cancel': 'Cancel',
  'modals.driveMount.continueMount': "I've authorized, continue mounting",
  'modals.driveMount.propagating': 'Propagating credentials…',

  'modals.newFolder.nameRequired': 'Enter a folder name',
  'modals.newFolder.invalidName': 'Folder name cannot contain / or be . / ..',
  'modals.newFolder.title': 'New folder',
  'modals.newFolder.subtitle': 'Location: {path}',
  'modals.newFolder.nameLabel': 'Folder name',
  'modals.newFolder.namePlaceholder': 'e.g. datasets',
  'modals.newFolder.cancel': 'Cancel',
  'modals.newFolder.create': 'Create',

  'modals.quitConfirm.partialCloseFailed': 'Failed to close some sessions: {failures}',
  'modals.quitConfirm.title': 'Quit application',
  'modals.quitConfirm.subtitleWithSessions':
    'Select remote sessions to close; unselected sessions will keep running and may continue consuming Compute Units.',
  'modals.quitConfirm.subtitleNoSessions':
    'No running sessions. You can quit directly.',
  'modals.quitConfirm.runningSessions': {
    one: 'Running session ({count})',
    other: 'Running sessions ({count})',
  },
  'modals.quitConfirm.deselectAll': 'Deselect all',
  'modals.quitConfirm.selectAll': 'Select all',
  'modals.quitConfirm.remoteOccupied': 'Remote occupied',
  'modals.quitConfirm.cancel': 'Cancel',
  'modals.quitConfirm.quitWithoutClosing': 'Quit without closing any',
  'modals.quitConfirm.closeSelectedAndQuit': 'Close selected and quit',
  'modals.quitConfirm.closeSelectedAndQuitCount': 'Close selected and quit ({count})',
  'modals.quitConfirm.closeAllAndQuit': 'Close all and quit',

  'modals.updatePrompt.newVersionAvailable': 'New version v{version} available',
  'modals.updatePrompt.dismissAria': 'Update later',
  'modals.updatePrompt.manualDownloadNotice':
    'This macOS build is not Apple-signed. Please download the new installer manually and replace the app.',
  'modals.updatePrompt.later': 'Later',
  'modals.updatePrompt.goToDownload': 'Go to download',
  'modals.updatePrompt.updateNow': 'Update now',
  'modals.updatePrompt.downloading': 'Downloading update… {percent}%',
  'modals.updatePrompt.downloaded':
    'Update v{version} downloaded, restarting to install…',
  'modals.updatePrompt.restarting': 'The app will restart automatically',
  'modals.updatePrompt.updateFailed': 'Update failed',
  'modals.updatePrompt.close': 'Close',
  'modals.updatePrompt.retry': 'Retry',

  'modals.dialog.close': 'Close dialog',
};
