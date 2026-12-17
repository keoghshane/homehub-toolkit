import { useState, type FormEvent } from 'react';
import { describeApiError, runDiagnostics } from '../api/client';
import type { DiagnosticsResponse, OperatorSettings } from '../api/types';
import { ChecksTable } from './ChecksTable';
import { StatusPill } from './StatusPill';

export function DiagnosticsPanel({
  settings,
  result,
  onResult,
  serverDiagnosticsRunning,
  onOpenSettings,
  onRunCompleted,
}: {
  settings: OperatorSettings;
  result: DiagnosticsResponse | null;
  onResult: (next: DiagnosticsResponse | null) => void;
  serverDiagnosticsRunning: boolean;
  onOpenSettings: () => void;
  onRunCompleted: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);

  const parsedTimeout = settings.timeoutMs.trim() === '' ? undefined : Number(settings.timeoutMs);
  const timeoutInvalid =
    parsedTimeout !== undefined && (!Number.isFinite(parsedTimeout) || parsedTimeout <= 0);
  const hasTemplate = settings.templateDir.trim().length > 0;
  const isLocked = loading || serverDiagnosticsRunning;
  const canSubmit = hasTemplate && !isLocked && !timeoutInvalid;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) {
      return;
    }
    setLoading(true);
    setErrorInfo(null);
    try {
      const response = await runDiagnostics({
        templateDir: settings.templateDir,
        profile: settings.profile,
        ...(parsedTimeout !== undefined ? { timeoutMs: Math.round(parsedTimeout) } : {}),
      });
      onResult(response);
      onRunCompleted();
    } catch (err) {
      setErrorInfo(describeApiError(err));
      onRunCompleted();
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <form className="card" onSubmit={handleSubmit}>
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">Dry-run diagnostics</h2>
            <button type="button" className="quiet-link" onClick={onOpenSettings}>
              Settings →
            </button>
          </div>
          <div className="card-subtitle">
            Executes <code>scripts/healthcheck.sh --dry-run</code> (adding <code>--skip-smart</code> when VM profile is
            enabled) behind an overlap lock. Raw output is never persisted or returned.
          </div>
        </div>

        <div className="target-summary-strip">
          <div className="target-summary-items">
            <span className="meta-chip">
              Template <strong className="mono">{settings.templateDir.trim() || 'Not configured'}</strong>
            </span>
            <span className="meta-chip">
              Profile{' '}
              <strong className="mono">
                {settings.profile === 'vm' ? 'vm (VirtualBox / skip SMART)' : 'hardware'}
              </strong>
            </span>
            <span className="meta-chip">
              Timeout{' '}
              <strong className="mono tabular-nums">
                {parsedTimeout !== undefined && !timeoutInvalid ? `${Math.round(parsedTimeout)} ms` : '30000 ms (default)'}
              </strong>
            </span>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenSettings}>
            Edit in Settings
          </button>
        </div>

        {!hasTemplate ? (
          <div className="banner banner-warn">
            <div className="banner-header">
              <span className="banner-title">Template path required</span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenSettings}>
                Configure in Settings
              </button>
            </div>
            <div className="banner-body">
              Set the local <code>client-hub-template</code> directory path in Settings before running diagnostics.
            </div>
          </div>
        ) : null}

        {timeoutInvalid ? (
          <div className="banner banner-fail" role="alert">
            <div className="banner-title">Invalid timeout setting</div>
            <div className="banner-body">Update Diagnostics Timeout ms in Settings to a positive integer or clear it.</div>
          </div>
        ) : null}

        <div className="form-actions">
          <span className="subtle" style={{ fontSize: '12.5px' }}>
            Runs under single-execution lock on <code>apps/server</code>.
          </span>
          <button className="btn" type="submit" disabled={!canSubmit}>
            {loading ? 'Running Diagnostics...' : serverDiagnosticsRunning ? 'Lock Active...' : 'Run Diagnostics'}
          </button>
        </div>
      </form>

      {errorInfo ? (
        <div
          className={`banner ${errorInfo.errorCode === 'DIAGNOSTICS_ALREADY_RUNNING' ? 'banner-warn' : 'banner-fail'}`}
          role="alert"
        >
          <div className="banner-header">
            <span className="banner-title">{errorInfo.title}</span>
            <StatusPill
              status={errorInfo.errorCode === 'DIAGNOSTICS_ALREADY_RUNNING' ? 'warn' : 'fail'}
              label={errorInfo.errorCode}
              icon="none"
            />
          </div>
          <div className="banner-body">{errorInfo.detail}</div>
        </div>
      ) : null}

      {!result && !loading ? (
        <div className="empty-state">
          No diagnostics run triggered in this session. Click <strong>Run Diagnostics</strong> to inspect pass, fail, and skip checks.
        </div>
      ) : null}

      {result ? (
        <section className="card" aria-label="Diagnostics Results">
          <div className="meta-strip">
            <StatusPill status={result.status} />
            <span className="meta-chip">
              Run <strong className="mono">{result.runId}</strong>
            </span>
            <span className="meta-chip">
              Profile <strong className="mono">{result.profile}</strong>
            </span>
            <span className="meta-chip">
              Args <strong className="mono">{result.commandArgs.join(' ')}</strong>
            </span>
            {result.containers ? (
              <span className="meta-chip">
                Applications{' '}
                <strong className="mono tabular-nums">
                  {result.containers.running}/{result.containers.total} running
                </strong>
              </span>
            ) : null}
            {result.diskRoot ? (
              <span className="meta-chip">
                Root storage <strong className="mono tabular-nums">{result.diskRoot.usedPercent}% used</strong>
              </span>
            ) : null}
            <span className="meta-chip">
              Template <strong className="mono">{result.templateVersion}</strong>{' '}
              <span className="mono subtle">({result.templateCommit.slice(0, 7)})</span>
            </span>
            <span className="meta-chip">
              Duration <strong className="mono tabular-nums">{result.durationMs} ms</strong>
            </span>
          </div>

          <h3 className="section-heading">Normalized health checks</h3>
          <ChecksTable checks={result.checks} />
        </section>
      ) : null}
    </div>
  );
}
