import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, ExternalLink, Globe, Shield } from 'lucide-react';
import { ModalDialog } from '../components/ModalDialog';
import { Select } from '../components/Select';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge } from '../platform/bridge';
import { useT } from '../i18n';

interface AddAccountModalProps {
  open: boolean;
  onClose: () => void;
}

const ISOLATED_VALUE = '__isolated__';

export function AddAccountModal({ open, onClose }: AddAccountModalProps) {
  const t = useT();
  const { isLiveMode, apiClient, browserProfiles, addAccount, reloadLiveState, pushToast } = useDemo();
  const chromiumProfiles = browserProfiles.filter((p) => p.browser !== 'firefox');

  const [selectedProfileId, setSelectedProfileId] = useState<string>(
    chromiumProfiles[0]?.id ?? ISOLATED_VALUE,
  );
  const [emailInput, setEmailInput] = useState('');
  const [authCode, setAuthCode] = useState('');
  const [draftId, setDraftId] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    if (
      chromiumProfiles.length > 0 &&
      selectedProfileId !== ISOLATED_VALUE &&
      !chromiumProfiles.some((p) => p.id === selectedProfileId)
    ) {
      setSelectedProfileId(chromiumProfiles[0].id);
    }
  }, [chromiumProfiles, selectedProfileId]);

  const selectedProfile =
    selectedProfileId === ISOLATED_VALUE
      ? undefined
      : chromiumProfiles.find((p) => p.id === selectedProfileId) ?? chromiumProfiles[0];

  const resetState = () => {
    setDraftId(null);
    setAuthUrl(null);
    setAuthCode('');
    setAuthError(null);
    setBusy(false);
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  const launchBrowserAuth = async (targetDraftId: string, url: string) => {
    await getPlatformBridge().openAuthWindow({
      accountId: targetDraftId,
      url,
      mode: 'chrome',
      browser: selectedProfile?.browser,
      profileDirectory: selectedProfile?.profileDirectory,
    });
  };

  const handleOpenChromeAuth = async () => {
    setAuthError(null);
    if (!isLiveMode || !apiClient) {
      addAccount(
        selectedProfile?.emailHint || emailInput,
        selectedProfile ? `${selectedProfile.browser} · ${selectedProfile.profileName}` : t('modals.addAccount.isolatedChrome'),
      );
      handleClose();
      return;
    }

    setBusy(true);
    try {
      const started = await apiClient.startAccountAuth();
      setDraftId(started.draftId);
      setAuthUrl(started.authUrl);
      await launchBrowserAuth(started.draftId, started.authUrl);
      pushToast({
        title: selectedProfile
          ? t('modals.addAccount.authWindowOpenedProfile', { profile: selectedProfile.profileName })
          : t('modals.addAccount.authWindowOpenedIsolated'),
        detail: t('modals.addAccount.authWindowDetail'),
        tone: 'info',
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteAuth = async () => {
    setAuthError(null);
    if (!isLiveMode || !apiClient || !draftId) return;
    const code = authCode.trim();
    if (!code) {
      setAuthError(t('modals.addAccount.authCodeRequired'));
      return;
    }
    setBusy(true);
    try {
      await apiClient.completeAccountAuth(draftId, code, {
        browser: selectedProfile?.browser,
        browserProfileDirectory: selectedProfile?.profileDirectory,
      });
      await reloadLiveState();
      pushToast({
        title: t('modals.addAccount.accountConnected'),
        detail: selectedProfile
          ? t('modals.addAccount.connectedProfileDetail', { profile: selectedProfile.profileName })
          : t('modals.addAccount.savedAdc'),
        tone: 'success',
      });
      handleClose();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      title={t('modals.addAccount.title')}
      subtitle={t('modals.addAccount.subtitle')}
      onClose={handleClose}
    >
      <div className="space-y-4">
        <div className="rounded-lg bg-canvas/70 p-3.5">
          <div className="flex items-center gap-2 text-xs font-medium text-text-primary">
            <Globe className="h-4 w-4 text-amber-accent" />
            <span>{t('modals.addAccount.profileTitle')}</span>
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-text-secondary">
            {t('modals.addAccount.profileDesc')}
          </p>

          <div className="mt-3 space-y-2">
            <Select
              value={selectedProfile ? selectedProfile.id : ISOLATED_VALUE}
              onChange={(value) => {
                setSelectedProfileId(value);
                setAuthError(null);
              }}
              options={[
                ...chromiumProfiles.map((p) => ({
                  value: p.id,
                  label: `${p.browser.toUpperCase()} · ${p.profileName}${
                    p.emailHint ? ` (${p.emailHint})` : ''
                  }${p.profileDirectory ? ` [${p.profileDirectory}]` : ''}`,
                })),
                { value: ISOLATED_VALUE, label: t('modals.addAccount.isolatedOption') },
              ]}
              filterable
              ariaLabel={t('modals.addAccount.profileAriaLabel')}
            />
          </div>
        </div>

        {isLiveMode && draftId ? (
          <div className="space-y-2.5 rounded-lg bg-teal-soft/40 p-3.5">
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-teal-accent">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {t('modals.addAccount.authPageOpened')}
              </span>
              {authUrl && (
                <button
                  type="button"
                  onClick={() => void launchBrowserAuth(draftId, authUrl)}
                  className="inline-flex items-center gap-1 text-[11px] text-amber-accent hover:underline"
                >
                  <ExternalLink className="h-3 w-3" />
                  {t('modals.addAccount.reopen')}
                </button>
              )}
            </div>
            <label className="block text-[11.5px] text-text-secondary">
              {t('modals.addAccount.authCodePrompt')}
            </label>
            <input
              type="text"
              value={authCode}
              onChange={(e) => {
                setAuthCode(e.target.value);
                setAuthError(null);
              }}
              placeholder="4/0A..."
              autoFocus
              className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
            />
          </div>
        ) : !isLiveMode ? (
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">
              {t('modals.addAccount.demoEmail')}
            </label>
            <input
              type="email"
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              className="h-9 w-full rounded-md bg-canvas px-3 text-xs text-text-primary focus:bg-raised focus:outline-none"
            />
          </div>
        ) : null}

        <div className="flex items-start gap-2 rounded-md bg-raised/50 px-3 py-2 text-[11.5px] text-text-secondary">
          <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-accent" />
          <span>
            {t('modals.addAccount.credentialNotePrefix')}{' '}
            <code className="font-mono text-text-primary">0600</code>{' '}
            {t('modals.addAccount.credentialNoteMiddle')}{' '}
            <code className="font-mono text-text-primary">adc.json</code>{' '}
            {t('modals.addAccount.credentialNoteSuffix')}
          </span>
        </div>

        {authError && (
          <div className="flex items-start gap-2 rounded-md bg-danger-soft px-3 py-2 text-[11.5px] text-danger">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-all">{authError}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={handleClose}
            className="h-8 rounded-md px-3 text-xs text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            {t('modals.addAccount.cancel')}
          </button>
          {isLiveMode && draftId ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCompleteAuth()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-teal-accent px-3.5 text-xs font-semibold text-[#0d1514] transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {busy ? t('modals.addAccount.verifying') : t('modals.addAccount.completeAuth')}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleOpenChromeAuth()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-amber-accent px-3.5 text-xs font-semibold text-[#111419] transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              <Globe className="h-3.5 w-3.5" />
              {busy ? t('modals.addAccount.opening') : t('modals.addAccount.openChromeAuth')}
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
