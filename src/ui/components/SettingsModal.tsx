import { useEffect, useRef, useState } from 'react';
import type { MutateActionResult } from '@/app/useTrackerStore';
import { checkWorkerHealth, WorkerRequestError } from '@/data/providers/worker';
import type {
  AppSettings,
  BackupPayload,
  DataMode,
  PersistedState,
  ThemeMode,
  TimezoneMode,
} from '@/domain/types';
import { backupFilename, downloadTextFile, parseBackupJson, serializeBackup } from '@/storage/backup';
import { sanitizeWorkerUrl } from '@/storage/store';

interface SettingsModalProps {
  open: boolean;
  state: PersistedState;
  hasRollback: boolean;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onImportBackup: (payload: BackupPayload) => MutateActionResult;
  onRestoreRollback: () => MutateActionResult;
  onResetAll: () => MutateActionResult;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"]):not(.sr-only)',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null,
  );
}

function SettingsModalDialog({
  state,
  hasRollback,
  onClose,
  onUpdateSettings,
  onImportBackup,
  onRestoreRollback,
  onResetAll,
}: Omit<SettingsModalProps, 'open'>) {
  const { settings } = state;
  const [workerDraft, setWorkerDraft] = useState(settings.workerUrl);
  const [healthStatus, setHealthStatus] = useState<{
    tone: 'ok' | 'warn' | 'err';
    title: string;
    detail?: string;
    hint?: string;
  } | null>(null);
  const [testing, setTesting] = useState(false);
  const [backupMessage, setBackupMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const healthAbortRef = useRef<AbortController | null>(null);
  const currentOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://<user>.github.io';

  // Move keyboard focus into dialog on open, trap Tab/Shift+Tab, close on Escape, and restore focus on close.
  useEffect(() => {
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = getFocusableElements(dialogRef.current);
        if (focusable.length === 0) {
          e.preventDefault();
          dialogRef.current.focus();
          return;
        }
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !dialogRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      healthAbortRef.current?.abort();
      previouslyFocused?.focus();
    };
  }, [onClose]);

  const handleSaveWorker = () => {
    const cleaned = sanitizeWorkerUrl(workerDraft);
    setWorkerDraft(cleaned);
    onUpdateSettings({
      workerUrl: cleaned,
      dataMode: cleaned ? 'worker' : settings.dataMode === 'worker' ? 'demo' : settings.dataMode,
    });
    setHealthStatus(
      cleaned
        ? {
            tone: 'ok',
            title: 'Worker URL saved and activated.',
            detail: 'Click Test to confirm both your Worker deployment and live Yahoo Finance upstream.',
          }
        : {
            tone: 'err',
            title: 'Worker URL cleared.',
            detail: 'Enter a valid https://...workers.dev URL to enable live 23/5 quotes.',
          },
    );
  };

  const handleTestWorker = async () => {
    const cleaned = sanitizeWorkerUrl(workerDraft);
    if (!cleaned) {
      setHealthStatus({
        tone: 'err',
        title: 'Invalid Worker URL',
        detail: 'Enter a valid http(s) Cloudflare Worker URL before testing.',
      });
      return;
    }
    healthAbortRef.current?.abort();
    const controller = new AbortController();
    healthAbortRef.current = controller;
    setTesting(true);
    setHealthStatus(null);
    try {
      const info = await checkWorkerHealth(cleaned, fetch, undefined, controller.signal);
      if (controller.signal.aborted) return;
      if (info.upstreamOk === false) {
        setHealthStatus({
          tone: 'warn',
          title: `Worker reachable (${info.service} v${info.version}), but upstream market feed failed`,
          detail: info.upstreamDetail ?? 'Yahoo Finance returned no quote data.',
          hint: 'Your Cloudflare Worker deployment is healthy, so this is a temporary Yahoo Finance issue or rate limit.',
        });
      } else {
        const sampleText = info.upstreamSample
          ? ` Live quote check OK (${info.upstreamSample.symbol}: ${info.upstreamSample.regularPrice.toFixed(2)}).`
          : '';
        setHealthStatus({
          tone: 'ok',
          title: `Connected to ${info.service} v${info.version}`,
          detail: `Worker and live Yahoo Finance feed are working.${sampleText}`,
        });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof WorkerRequestError) {
        setHealthStatus({
          tone: 'err',
          title: err.title,
          detail: err.message,
          hint: err.hint,
        });
      } else {
        setHealthStatus({
          tone: 'err',
          title: 'Unable to reach Cloudflare Worker',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      if (!controller.signal.aborted) {
        setTesting(false);
      }
    }
  };

  const handleExport = () => {
    downloadTextFile(backupFilename(), serializeBackup(state));
    setBackupMessage({ ok: true, text: `Exported ${state.watchlist.length} watchlist items.` });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    const parsed = parseBackupJson(text);
    if (!parsed.ok) {
      setBackupMessage({ ok: false, text: parsed.error });
      return;
    }
    const result = onImportBackup(parsed.payload);
    if (!result.ok) {
      setBackupMessage({ ok: false, text: result.error });
      return;
    }
    setWorkerDraft(result.settings.workerUrl);
    setHealthStatus(null);
    setBackupMessage({
      ok: true,
      text: `Restored ${parsed.payload.watchlist.length} watchlist items (rollback snapshot saved).`,
    });
  };

  const handleUndo = () => {
    const result = onRestoreRollback();
    if (!result.ok) {
      setBackupMessage({ ok: false, text: result.error });
      return;
    }
    setWorkerDraft(result.settings.workerUrl);
    setHealthStatus(null);
    setBackupMessage({ ok: true, text: 'Reverted to pre-change rollback snapshot.' });
  };

  const handleReset = () => {
    const result = onResetAll();
    if (!result.ok) {
      setBackupMessage({ ok: false, text: result.error });
      return;
    }
    setWorkerDraft(result.settings.workerUrl);
    setHealthStatus(null);
    setBackupMessage({
      ok: true,
      text: 'Reset watchlist and settings to defaults (rollback snapshot saved).',
    });
  };

  const handleModeChange = (mode: DataMode) => {
    if (mode === 'worker' && !sanitizeWorkerUrl(workerDraft || settings.workerUrl)) {
      setHealthStatus({
        tone: 'err',
        title: 'Worker URL required',
        detail: 'Enter and save your Cloudflare Worker URL below first.',
      });
      return;
    }
    onUpdateSettings({
      dataMode: mode,
      workerUrl:
        mode === 'worker' ? sanitizeWorkerUrl(workerDraft || settings.workerUrl) : settings.workerUrl,
    });
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-sheet__header">
          <h2 id="settings-title">Settings &amp; Data Source</h2>
          <button
            ref={closeBtnRef}
            type="button"
            className="icon-btn"
            aria-label="Close settings"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="modal-sheet__body">
          <section className="settings-section">
            <h3>Market Data Source</h3>
            <div className="mode-cards" role="radiogroup" aria-label="Market data mode">
              <label className={`mode-card ${settings.dataMode === 'demo' ? 'mode-card--active' : ''}`}>
                <input
                  type="radio"
                  name="dataMode"
                  checked={settings.dataMode === 'demo'}
                  onChange={() => handleModeChange('demo')}
                />
                <div>
                  <strong>Demo (Offline Sample Data)</strong>
                  <p>Deterministic 23/5 &amp; 24/7 sample quotes with zero network requests.</p>
                </div>
              </label>

              <label
                className={`mode-card ${settings.dataMode === 'browser-direct' ? 'mode-card--active' : ''}`}
              >
                <input
                  type="radio"
                  name="dataMode"
                  checked={settings.dataMode === 'browser-direct'}
                  onChange={() => handleModeChange('browser-direct')}
                />
                <div>
                  <strong>Browser Direct (Live 24/7 Crypto + Demo Equities)</strong>
                  <p>Fetches real-time crypto from Kraken directly in the browser; no backend required.</p>
                </div>
              </label>

              <label className={`mode-card ${settings.dataMode === 'worker' ? 'mode-card--active' : ''}`}>
                <input
                  type="radio"
                  name="dataMode"
                  checked={settings.dataMode === 'worker'}
                  onChange={() => handleModeChange('worker')}
                />
                <div>
                  <strong>Cloudflare Worker Proxy (Live 23/5 All Assets)</strong>
                  <p>Fetches live Yahoo Finance overnight (Blue Ocean ATS), extended, and 24/7 quotes.</p>
                </div>
              </label>
            </div>

            <div className="field-group">
              <label htmlFor="worker-url-input">Cloudflare Worker URL</label>
              <div className="inline-row">
                <input
                  id="worker-url-input"
                  type="url"
                  className="text-input"
                  placeholder="https://stock-tracker-24h-proxy.your-subdomain.workers.dev"
                  value={workerDraft}
                  onChange={(e) => setWorkerDraft(e.target.value)}
                />
                <button type="button" className="secondary-btn" onClick={handleSaveWorker}>
                  Save
                </button>
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={testing}
                  onClick={() => void handleTestWorker()}
                >
                  {testing ? 'Testing…' : 'Test'}
                </button>
              </div>
              <p className="field-hint">
                Deploy the included free proxy: <code>cd worker &amp;&amp; npx wrangler deploy</code>. If you
                restrict <code>ALLOWED_ORIGINS</code>, include <code>{currentOrigin}</code>.
              </p>
              {healthStatus && (
                <div
                  className={`diagnostic-box diagnostic-box--${healthStatus.tone}`}
                  role={healthStatus.tone === 'err' ? 'alert' : 'status'}
                  data-testid="worker-test-status"
                >
                  <strong>{healthStatus.title}</strong>
                  {healthStatus.detail && <p>{healthStatus.detail}</p>}
                  {healthStatus.hint && <p className="diagnostic-box__hint">{healthStatus.hint}</p>}
                </div>
              )}
            </div>
          </section>

          <section className="settings-section">
            <h3>Display &amp; Refresh</h3>
            <div className="settings-grid">
              <label className="field-group">
                <span>Theme</span>
                <select
                  className="select-input"
                  value={settings.theme}
                  onChange={(e) => onUpdateSettings({ theme: e.target.value as ThemeMode })}
                >
                  <option value="light">Light</option>
                  <option value="dark">Dark</option>
                  <option value="system">System</option>
                </select>
              </label>

              <label className="field-group">
                <span>Timestamps</span>
                <select
                  className="select-input"
                  value={settings.timezoneMode}
                  onChange={(e) => onUpdateSettings({ timezoneMode: e.target.value as TimezoneMode })}
                >
                  <option value="et">US Eastern (ET)</option>
                  <option value="local">Local timezone</option>
                </select>
              </label>

              <label className="field-group">
                <span>Auto-refresh (Live modes)</span>
                <select
                  className="select-input"
                  value={String(settings.refreshSeconds)}
                  onChange={(e) => onUpdateSettings({ refreshSeconds: Number(e.target.value) })}
                >
                  <option value="0">Manual only</option>
                  <option value="15">Every 15s</option>
                  <option value="30">Every 30s</option>
                  <option value="60">Every 60s</option>
                  <option value="300">Every 5 min</option>
                </select>
              </label>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={settings.showExtendedBands}
                onChange={(e) => onUpdateSettings({ showExtendedBands: e.target.checked })}
              />
              <span>Show full 24h Pre / After / Overnight bands on 1D chart</span>
            </label>
          </section>

          <section className="settings-section">
            <h3>Backup &amp; Recovery</h3>
            <div className="button-row">
              <button type="button" className="secondary-btn" onClick={handleExport}>
                Export JSON Backup
              </button>
              <button type="button" className="secondary-btn" onClick={() => fileInputRef.current?.click()}>
                Import JSON Backup…
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="sr-only"
                onChange={(e) => void handleFileChange(e)}
              />
              {hasRollback && (
                <button type="button" className="secondary-btn" onClick={handleUndo}>
                  Undo Last Change
                </button>
              )}
              <button type="button" className="danger-btn" onClick={handleReset}>
                Reset Defaults
              </button>
            </div>
            {backupMessage && (
              <p
                className={`status-note ${backupMessage.ok ? 'status-note--ok' : 'status-note--err'}`}
                role={backupMessage.ok ? 'status' : 'alert'}
                data-testid="backup-status"
              >
                {backupMessage.text}
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export function SettingsModal(props: SettingsModalProps) {
  if (!props.open) return null;
  return (
    <SettingsModalDialog
      state={props.state}
      hasRollback={props.hasRollback}
      onClose={props.onClose}
      onUpdateSettings={props.onUpdateSettings}
      onImportBackup={props.onImportBackup}
      onRestoreRollback={props.onRestoreRollback}
      onResetAll={props.onResetAll}
    />
  );
}
