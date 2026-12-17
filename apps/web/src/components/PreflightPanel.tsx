import { useState, type FormEvent } from 'react';
import { describeApiError, runPreflight } from '../api/client';
import type { EnvTierBucket, OperatorSettings, PreflightResponse, RunDetail } from '../api/types';
import { formatCompactLocalTime } from '../utils/format';
import { ChecksTable } from './ChecksTable';
import { StatusPill } from './StatusPill';

const TIER_ORDER: readonly EnvTierBucket[] = [
  'required',
  'optional',
  'feature-dependent',
  'derived',
  'unclassified',
];

export function PreflightPanel({
  settings,
  result,
  onResult,
  latestSavedRun,
  onOpenSettings,
  onRunCompleted,
}: {
  settings: OperatorSettings;
  result: PreflightResponse | null;
  onResult: (next: PreflightResponse | null) => void;
  latestSavedRun: RunDetail | null;
  onOpenSettings: () => void;
  onRunCompleted: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);

  const hasTemplate = settings.templateDir.trim().length > 0;
  const canSubmit = hasTemplate && !loading;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) {
      return;
    }
    setLoading(true);
    setErrorInfo(null);
    try {
      const response = await runPreflight({
        templateDir: settings.templateDir,
        dataDir: settings.dataDir,
        profile: settings.profile,
      });
      onResult(response);
      onRunCompleted();
    } catch (err) {
      setErrorInfo(describeApiError(err));
    } finally {
      setLoading(false);
    }
  }

  const savedPlaceholderKeys = latestSavedRun
    ? latestSavedRun.checks
        .filter((c) => c.check.startsWith('env.placeholder.'))
        .map((c) => c.check.slice('env.placeholder.'.length))
    : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <form className="card" onSubmit={handleSubmit}>
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">Deployment preflight</h2>
            <button type="button" className="quiet-link" onClick={onOpenSettings}>
              Settings →
            </button>
          </div>
          <div className="card-subtitle">
            Validates template path, git tag/commit, 4-tier <code>.env</code> schema (without values), writable{' '}
            <code>db-dumps</code>, and <code>compose.vm.yaml</code> when VM profile is active.
          </div>
        </div>

        <div className="target-summary-strip">
          <div className="target-summary-items">
            <span className="meta-chip">
              Template <strong className="mono">{settings.templateDir.trim() || 'Not configured'}</strong>
            </span>
            <span className="meta-chip">
              Data dir <strong className="mono">{settings.dataDir.trim() || '/srv/hub/data (default)'}</strong>
            </span>
            <span className="meta-chip">
              Profile{' '}
              <strong className="mono">
                {settings.profile === 'vm' ? 'vm (VirtualBox / skip SMART)' : 'hardware'}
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
              Set the local <code>client-hub-template</code> directory path in Settings before running preflight.
            </div>
          </div>
        ) : null}

        <div className="form-actions">
          <span className="subtle" style={{ fontSize: '12.5px' }}>
            Target path and profile are configured in Settings (zero secrets accepted).
          </span>
          <button className="btn" type="submit" disabled={!canSubmit}>
            {loading ? 'Running Preflight...' : 'Run Preflight'}
          </button>
        </div>
      </form>

      {errorInfo ? (
        <div className="banner banner-fail" role="alert">
          <div className="banner-header">
            <span className="banner-title">{errorInfo.title}</span>
            <StatusPill status="fail" label={errorInfo.errorCode} icon="none" />
          </div>
          <div className="banner-body">{errorInfo.detail}</div>
        </div>
      ) : null}

      {!result && !loading && latestSavedRun ? (
        <section className="card" aria-label="Latest Saved Preflight Checks">
          <div className="card-header">
            <div className="card-title-row">
              <h3 className="card-title">Latest saved preflight summary</h3>
              <span className="time-cell" title={latestSavedRun.startedAt}>
                {formatCompactLocalTime(latestSavedRun.startedAt)}
              </span>
            </div>
            <div className="card-subtitle">
              Loaded from SQLite run <code className="mono">{latestSavedRun.id}</code>. Click{' '}
              <strong>Run Preflight</strong> for a live 4-tier environment schema breakdown with line numbers.
            </div>
          </div>

          {savedPlaceholderKeys.length > 0 ? (
            <div className="banner banner-warn">
              <div className="banner-header">
                <span className="banner-title">
                  {savedPlaceholderKeys.length} active CHANGE_ME_ placeholder{' '}
                  {savedPlaceholderKeys.length === 1 ? 'key requires' : 'keys require'} review
                </span>
                <StatusPill status="warn" label="Needs review" />
              </div>
              <div className="banner-body">
                <div className="key-chip-list" style={{ marginTop: '4px' }}>
                  {savedPlaceholderKeys.map((key) => (
                    <span className="key-chip" key={key}>
                      {key}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          ) : null}

          <div className="meta-strip">
            <StatusPill status={latestSavedRun.status} />
            <span className="meta-chip">
              Profile <strong className="mono">{latestSavedRun.profile}</strong>
            </span>
            <span className="meta-chip">
              Template <strong className="mono">{latestSavedRun.templateVersion}</strong>{' '}
              <span className="mono subtle">({latestSavedRun.templateCommit.slice(0, 7)})</span>
            </span>
            <span className="meta-chip">
              Duration <strong className="mono tabular-nums">{latestSavedRun.durationMs} ms</strong>
            </span>
          </div>

          <h4 className="section-heading">Saved preflight checks</h4>
          <ChecksTable checks={latestSavedRun.checks} />
        </section>
      ) : null}

      {!result && !loading && !latestSavedRun ? (
        <div className="empty-state">
          No preflight run triggered in this session. Click <strong>Run Preflight</strong> to validate deployment readiness.
        </div>
      ) : null}

      {result ? (
        <section className="card" aria-label="Preflight Results">
          <div className="meta-strip">
            <StatusPill status={result.status} />
            <span className="meta-chip">
              Run <strong className="mono">{result.runId}</strong>
            </span>
            <span className="meta-chip">
              Profile <strong className="mono">{result.profile}</strong>
            </span>
            <span className="meta-chip">
              Template <strong className="mono">{result.templateVersion}</strong>{' '}
              <span className="mono subtle">({result.templateCommit.slice(0, 7)})</span>
            </span>
            <span className="meta-chip">
              Duration <strong className="mono tabular-nums">{result.durationMs} ms</strong>
            </span>
          </div>

          <h3 className="section-heading">Preflight checks</h3>
          <ChecksTable checks={result.checks} />

          <h3 className="section-heading">Environment schema summary (key names only — zero values)</h3>
          {!result.envSummary ? (
            <div className="empty-state">
              No <code>.env</code> summary available (file missing or unreadable; see checks above).
            </div>
          ) : (
            <>
              <div className="meta-strip">
                <StatusPill
                  status={result.envSummary.valid ? 'pass' : 'fail'}
                  label={result.envSummary.valid ? 'Env valid' : 'Env invalid'}
                />
                <span className="meta-chip">
                  Missing required <strong className="tabular-nums">{result.envSummary.missingRequired.length}</strong>
                </span>
                <span className="meta-chip">
                  Placeholders <strong className="tabular-nums">{result.envSummary.placeholders.length}</strong>
                </span>
                <span className="meta-chip">
                  Duplicates <strong className="tabular-nums">{result.envSummary.duplicateKeys.length}</strong>
                </span>
                <span className="meta-chip">
                  Derived errors <strong className="tabular-nums">{result.envSummary.derivedErrors.length}</strong>
                </span>
                <span className="meta-chip">
                  Syntax errors <strong className="tabular-nums">{result.envSummary.syntaxErrors.length}</strong>
                </span>
              </div>

              {(result.envSummary.missingRequired.length > 0 ||
                result.envSummary.duplicateKeys.length > 0 ||
                result.envSummary.derivedErrors.length > 0 ||
                result.envSummary.syntaxErrors.length > 0 ||
                result.envSummary.missingFeatureDependent.length > 0) ? (
                <div className="findings-grid">
                  {result.envSummary.missingRequired.length > 0 ? (
                    <div className="finding-box">
                      <div className="finding-box-title">Missing required keys</div>
                      <div className="key-chip-list">
                        {result.envSummary.missingRequired.map((key) => (
                          <span className="key-chip" key={key}>
                            {key}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {result.envSummary.duplicateKeys.length > 0 ? (
                    <div className="finding-box">
                      <div className="finding-box-title">Duplicate keys</div>
                      <div className="key-chip-list">
                        {result.envSummary.duplicateKeys.map((dup) => (
                          <span className="key-chip" key={dup.key}>
                            {dup.key} (L{dup.lines.join(', L')})
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {result.envSummary.derivedErrors.length > 0 ? (
                    <div className="finding-box">
                      <div className="finding-box-title">Derived URL errors</div>
                      {result.envSummary.derivedErrors.map((err) => (
                        <div className="mono" style={{ fontSize: '12px' }} key={err.key}>
                          {err.key} {err.line ? `(L${err.line}) ` : ''}→ {err.errorCode} (expected :{err.expectedPort})
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {result.envSummary.syntaxErrors.length > 0 ? (
                    <div className="finding-box">
                      <div className="finding-box-title">Syntax errors</div>
                      {result.envSummary.syntaxErrors.map((err, idx) => (
                        <div className="mono" style={{ fontSize: '12px' }} key={`${err.line}-${idx}`}>
                          Line {err.line}: {err.errorCode}
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {result.envSummary.missingFeatureDependent.length > 0 ? (
                    <div className="finding-box">
                      <div className="finding-box-title">Missing feature-dependent keys</div>
                      {result.envSummary.missingFeatureDependent.map((item) => (
                        <div className="mono" style={{ fontSize: '12px' }} key={item.key}>
                          {item.key} ({item.feature} via {item.toggleKey})
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="tier-grid">
                {TIER_ORDER.map((tier) => {
                  const keys = result.envSummary?.presentKeysByTier[tier] ?? [];
                  return (
                    <div className="tier-card" key={tier}>
                      <div className="tier-card-header">
                        <span className="tier-name">{tier}</span>
                        <StatusPill
                          status={tier === 'unclassified' && keys.length > 0 ? 'warn' : 'neutral'}
                          label={String(keys.length)}
                          icon="none"
                        />
                      </div>
                      {keys.length === 0 ? (
                        <div className="subtle" style={{ fontSize: '12px' }}>
                          No keys present in this tier.
                        </div>
                      ) : (
                        <div className="key-chip-list">
                          {keys.map((key) => (
                            <span className="key-chip" key={key}>
                              {key}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <h3 className="section-heading">Detected CHANGE_ME_ placeholders (key, line, tier only)</h3>
              {result.envSummary.placeholders.length === 0 ? (
                <div className="empty-state">
                  No active <code>CHANGE_ME_</code> placeholders detected.
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="ops-table">
                    <thead>
                      <tr>
                        <th>Key</th>
                        <th>Line</th>
                        <th>Tier</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.envSummary.placeholders.map((p) => (
                        <tr key={`${p.key}-${p.line}`}>
                          <td className="mono">{p.key}</td>
                          <td className="mono tabular-nums">L{p.line}</td>
                          <td>
                            <StatusPill status="warn" label={p.tier} icon="none" />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </section>
      ) : null}
    </div>
  );
}
