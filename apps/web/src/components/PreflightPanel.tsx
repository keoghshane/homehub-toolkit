import { useState, type FormEvent } from 'react';
import { describeApiError, runPreflight } from '../api/client';
import type { EnvTierBucket, PreflightResponse, TargetConfig } from '../api/types';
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
  target,
  onTargetChange,
  onRunCompleted,
}: {
  target: TargetConfig;
  onTargetChange: (next: TargetConfig) => void;
  onRunCompleted: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);
  const [result, setResult] = useState<PreflightResponse | null>(null);

  const canSubmit = target.templateDir.trim().length > 0 && !loading;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) {
      return;
    }
    setLoading(true);
    setErrorInfo(null);
    try {
      const response = await runPreflight({
        templateDir: target.templateDir,
        dataDir: target.dataDir,
        profile: target.profile,
      });
      setResult(response);
      onRunCompleted();
    } catch (err) {
      setErrorInfo(describeApiError(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <form className="card" onSubmit={handleSubmit}>
        <div className="card-header">
          <div>
            <h2 className="card-title">Preflight Validation</h2>
            <div className="muted" style={{ fontSize: '12px' }}>
              Validates template path, git tag/commit, 4-tier <code>.env</code> schema (without values), writable{' '}
              <code>db-dumps</code> (defaults to <code>HUB_DATA_DIR</code> or <code>/srv/hub/data</code>), and{' '}
              <code>compose.vm.yaml</code> when VM profile is active.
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
          <label className="field field-grow">
            <span className="field-label">Data Dir (optional)</span>
            <input
              className="input input-mono"
              type="text"
              placeholder="/srv/hub/data"
              value={target.dataDir}
              onChange={(e) => onTargetChange({ ...target, dataDir: e.target.value })}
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
        </div>

        <div className="form-actions">
          <span className="subtle" style={{ fontSize: '12px' }}>
            {!target.templateDir.trim()
              ? 'Enter a template directory path to enable preflight.'
              : 'Path & profile settings sync locally across tabs (zero secrets stored).'}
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
            <span className="pill pill-fail">{errorInfo.errorCode}</span>
          </div>
          <div className="banner-body">{errorInfo.detail}</div>
        </div>
      ) : null}

      {!result && !loading ? (
        <div className="empty-state">No preflight run yet. Trigger a preflight check to inspect template &amp; schema readiness.</div>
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
              Duration <strong className="mono">{result.durationMs} ms</strong>
            </span>
          </div>

          <h3 className="section-heading">Preflight Checks</h3>
          <ChecksTable checks={result.checks} />

          <h3 className="section-heading">Environment Schema Summary (Key Names Only — Zero Values)</h3>
          {!result.envSummary ? (
            <div className="empty-state">
              No <code>.env</code> summary available (file missing or unreadable; see checks above).
            </div>
          ) : (
            <>
              <div className="meta-strip">
                <StatusPill status={result.envSummary.valid ? 'pass' : 'fail'} label={result.envSummary.valid ? 'env valid' : 'env invalid'} />
                <span className="meta-chip">
                  Missing required <strong>{result.envSummary.missingRequired.length}</strong>
                </span>
                <span className="meta-chip">
                  Placeholders <strong>{result.envSummary.placeholders.length}</strong>
                </span>
                <span className="meta-chip">
                  Duplicates <strong>{result.envSummary.duplicateKeys.length}</strong>
                </span>
                <span className="meta-chip">
                  Derived errors <strong>{result.envSummary.derivedErrors.length}</strong>
                </span>
                <span className="meta-chip">
                  Syntax errors <strong>{result.envSummary.syntaxErrors.length}</strong>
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
                      <div className="finding-box-title">Missing Required Keys</div>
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
                      <div className="finding-box-title">Duplicate Keys</div>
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
                      <div className="finding-box-title">Derived URL Errors</div>
                      {result.envSummary.derivedErrors.map((err) => (
                        <div className="mono" style={{ fontSize: '12px' }} key={err.key}>
                          {err.key} {err.line ? `(L${err.line}) ` : ''}→ {err.errorCode} (expected :{err.expectedPort})
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {result.envSummary.syntaxErrors.length > 0 ? (
                    <div className="finding-box">
                      <div className="finding-box-title">Syntax Errors</div>
                      {result.envSummary.syntaxErrors.map((err, idx) => (
                        <div className="mono" style={{ fontSize: '12px' }} key={`${err.line}-${idx}`}>
                          Line {err.line}: {err.errorCode}
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {result.envSummary.missingFeatureDependent.length > 0 ? (
                    <div className="finding-box">
                      <div className="finding-box-title">Missing Feature-Dependent Keys</div>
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
                        <span className={`pill ${tier === 'unclassified' && keys.length > 0 ? 'pill-warn' : 'pill-neutral'}`}>
                          {keys.length}
                        </span>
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

              <h3 className="section-heading">Detected CHANGE_ME_ Placeholders (Key, Line, Tier Only)</h3>
              {result.envSummary.placeholders.length === 0 ? (
                <div className="empty-state">No active <code>CHANGE_ME_</code> placeholders detected.</div>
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
                          <td className="mono">L{p.line}</td>
                          <td>
                            <span className="pill pill-fail">{p.tier}</span>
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
