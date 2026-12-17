import { useState, type FormEvent } from 'react';
import { describeApiError, runDiagnostics } from '../api/client';
import type { DiagnosticsResponse, TargetConfig } from '../api/types';
import { ChecksTable } from './ChecksTable';
import { StatusPill } from './StatusPill';

export function DiagnosticsPanel({
  target,
  onTargetChange,
  serverDiagnosticsRunning,
  onRunCompleted,
}: {
  target: TargetConfig;
  onTargetChange: (next: TargetConfig) => void;
  serverDiagnosticsRunning: boolean;
  onRunCompleted: () => void;
}) {
  const [timeoutInput, setTimeoutInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);
  const [result, setResult] = useState<DiagnosticsResponse | null>(null);

  const parsedTimeout = timeoutInput.trim() === '' ? undefined : Number(timeoutInput);
  const timeoutInvalid =
    parsedTimeout !== undefined && (!Number.isFinite(parsedTimeout) || parsedTimeout <= 0);
  const timeoutExceedsProxy = parsedTimeout !== undefined && Number.isFinite(parsedTimeout) && parsedTimeout > 120_000;

  const isLocked = loading || serverDiagnosticsRunning;
  const canSubmit = target.templateDir.trim().length > 0 && !isLocked && !timeoutInvalid;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) {
      return;
    }
    setLoading(true);
    setErrorInfo(null);
    try {
      const response = await runDiagnostics({
        templateDir: target.templateDir,
        profile: target.profile,
        ...(parsedTimeout !== undefined ? { timeoutMs: Math.round(parsedTimeout) } : {}),
      });
      setResult(response);
      onRunCompleted();
    } catch (err) {
      setErrorInfo(describeApiError(err));
      onRunCompleted();
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <form className="card" onSubmit={handleSubmit}>
        <div className="card-header">
          <div>
            <h2 className="card-title">Dry-Run Diagnostics</h2>
            <div className="muted" style={{ fontSize: '12px' }}>
              Executes <code>scripts/healthcheck.sh --dry-run</code> (adding <code>--skip-smart</code> when VM profile is
              enabled) behind an overlap lock. Raw script output is never persisted or returned.
            </div>
          </div>
        </div>

        <div className="form-row">
          <label className="field field-grow">
            <span className="field-label">Template Path (required)</span>
            <input
              className="input input-mono"
              type="text"
              placeholder="/srv/hub/client-hub-template"
              value={target.templateDir}
              onChange={(e) => onTargetChange({ ...target, templateDir: e.target.value })}
            />
          </label>

          <label className="checkbox-pill">
            <input
              type="checkbox"
              checked={target.profile === 'vm'}
              onChange={(e) => onTargetChange({ ...target, profile: e.target.checked ? 'vm' : 'hardware' })}
            />
            <span>VM profile (VirtualBox / skip SMART)</span>
          </label>

          <label className="field" style={{ maxWidth: '190px' }}>
            <span className="field-label">Timeout ms (optional)</span>
            <input
              className="input input-mono"
              type="number"
              min={1}
              step={1000}
              placeholder="30000"
              value={timeoutInput}
              onChange={(e) => setTimeoutInput(e.target.value)}
            />
          </label>
        </div>

        {timeoutInvalid ? (
          <div className="banner banner-fail" role="alert">
            <div className="banner-title">Invalid timeoutMs</div>
            <div className="banner-body">Enter a positive integer in milliseconds, or leave blank for the 30000 ms default.</div>
          </div>
        ) : null}

        {timeoutExceedsProxy ? (
          <div className="banner banner-warn">
            <div className="banner-title">Timeout exceeds 120s Vite proxy window</div>
            <div className="banner-body">
              Requests longer than 120000 ms may time out in the dev proxy while the server continues running under the overlap lock.
            </div>
          </div>
        ) : null}

        <div className="form-actions">
          <span className="subtle" style={{ fontSize: '12px' }}>
            {!target.templateDir.trim()
              ? 'Enter a template directory path to enable diagnostics.'
              : 'Runs under single-execution lock on apps/server.'}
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
            <span className={`pill ${errorInfo.errorCode === 'DIAGNOSTICS_ALREADY_RUNNING' ? 'pill-warn' : 'pill-fail'}`}>
              {errorInfo.errorCode}
            </span>
          </div>
          <div className="banner-body">{errorInfo.detail}</div>
        </div>
      ) : null}

      {!result && !loading ? (
        <div className="empty-state">No diagnostics run yet. Trigger diagnostics to view normalized pass, fail, and skip checks.</div>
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
            <span className="meta-chip">
              Template <strong className="mono">{result.templateVersion}</strong>{' '}
              <span className="mono subtle">({result.templateCommit.slice(0, 7)})</span>
            </span>
            <span className="meta-chip">
              Duration <strong className="mono">{result.durationMs} ms</strong>
            </span>
          </div>

          <h3 className="section-heading">Normalized Health Checks</h3>
          <ChecksTable checks={result.checks} />
        </section>
      ) : null}
    </div>
  );
}
