import { useState, type FormEvent } from 'react';
import { describeApiError, runBackupInspect } from '../api/client';
import type { BackupInspectResponse, TargetConfig } from '../api/types';
import { ChecksTable } from './ChecksTable';
import { StatusPill } from './StatusPill';

export function BackupsPanel({
  target,
  onTargetChange,
  onRunCompleted,
}: {
  target: TargetConfig;
  onTargetChange: (next: TargetConfig) => void;
  onRunCompleted: () => void;
}) {
  const [maxAgeInput, setMaxAgeInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);
  const [result, setResult] = useState<BackupInspectResponse | null>(null);

  const parsedMaxAge = maxAgeInput.trim() === '' ? undefined : Number(maxAgeInput);
  const maxAgeInvalid = parsedMaxAge !== undefined && (!Number.isFinite(parsedMaxAge) || parsedMaxAge <= 0);
  const canSubmit = target.templateDir.trim().length > 0 && !loading && !maxAgeInvalid;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) {
      return;
    }
    setLoading(true);
    setErrorInfo(null);
    try {
      const response = await runBackupInspect({
        templateDir: target.templateDir,
        dataDir: target.dataDir,
        ...(parsedMaxAge !== undefined ? { maxAgeHours: parsedMaxAge } : {}),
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
            <h2 className="card-title">Backup Archive Inspector (Levels 1 &amp; 2)</h2>
            <div className="muted" style={{ fontSize: '12px' }}>
              Inspects latest <code>immich-postgres-*.sql.gz</code> and <code>paperless-db-*.sql.gz</code> presence,
              size, freshness (Level 1), and <code>gzip -t</code> integrity (Level 2). Defaults to{' '}
              <code>HUB_DATA_DIR</code> or <code>/srv/hub/data</code>.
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

          <label className="field" style={{ maxWidth: '190px' }}>
            <span className="field-label">Max Age Hours (optional)</span>
            <input
              className="input input-mono"
              type="number"
              min={1}
              step={1}
              placeholder="36"
              value={maxAgeInput}
              onChange={(e) => setMaxAgeInput(e.target.value)}
            />
          </label>
        </div>

        {maxAgeInvalid ? (
          <div className="banner banner-fail" role="alert">
            <div className="banner-title">Invalid maxAgeHours</div>
            <div className="banner-body">Enter a positive number of hours, or leave blank for the 36h default.</div>
          </div>
        ) : null}

        <div className="form-actions">
          <span className="subtle" style={{ fontSize: '12px' }}>
            {!target.templateDir.trim()
              ? 'Enter a template directory path to inspect dump archives.'
              : 'Checks archive files under <dataDir>/db-dumps.'}
          </span>
          <button className="btn" type="submit" disabled={!canSubmit}>
            {loading ? 'Inspecting Backups...' : 'Inspect Backups'}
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
        <>
          <div className="banner banner-warn">
            <div className="banner-header">
              <span className="banner-title">Scope Notice: Archive Validation Only (Levels 1 &amp; 2)</span>
              <StatusPill status="scope" label="L1_L2_ARCHIVE_ONLY" />
            </div>
            <div className="banner-body">
              This inspector checks file existence, size, freshness, and gzip integrity only. It does NOT verify SQL validity or prove application recovery (Levels 3–4 are future work).
            </div>
          </div>
          <div className="empty-state">No backup inspection run yet. Click Inspect Backups to check dump archives.</div>
        </>
      ) : null}

      {result ? (
        <section className="card" aria-label="Backup Inspection Results">
          <div className="banner banner-warn" role="status">
            <div className="banner-header">
              <span className="banner-title">
                {result.provesApplicationRecovery
                  ? 'Application Recovery Verified'
                  : 'NOT Proof of Application Recovery — Archive Validation Only'}
              </span>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <StatusPill status="scope" label={result.validationLevel} />
                <StatusPill
                  status={result.provesApplicationRecovery ? 'pass' : 'warn'}
                  label={`provesApplicationRecovery: ${String(result.provesApplicationRecovery)}`}
                />
              </div>
            </div>
            <div className="banner-body">{result.validationScope}</div>
          </div>

          <div className="meta-strip">
            <StatusPill status={result.status} />
            <span className="meta-chip">
              Run <strong className="mono">{result.runId}</strong>
            </span>
            <span className="meta-chip">
              Max Age <strong className="mono">{result.maxAgeHours}h</strong>
            </span>
            <span className="meta-chip">
              Template <strong className="mono">{result.templateVersion}</strong>{' '}
              <span className="mono subtle">({result.templateCommit.slice(0, 7)})</span>
            </span>
            <span className="meta-chip">
              Duration <strong className="mono">{result.durationMs} ms</strong>
            </span>
          </div>

          <h3 className="section-heading">Per-Target L1 / L2 Archive Report</h3>
          <div className="table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Target</th>
                  <th>Pattern</th>
                  <th>Latest File</th>
                  <th>Size</th>
                  <th>Age</th>
                  <th>Level 1 (Presence/Fresh)</th>
                  <th>Level 2 (gzip -t)</th>
                  <th>Status</th>
                  <th>Error Code</th>
                </tr>
              </thead>
              <tbody>
                {result.targets.map((t) => (
                  <tr key={t.target}>
                    <td className="mono" style={{ fontWeight: 600 }}>
                      {t.target}
                    </td>
                    <td className="mono muted">{t.pattern}</td>
                    <td className="mono">{t.latestFile ?? <span className="subtle">none</span>}</td>
                    <td className="mono muted">{t.sizeBytes !== null ? `${t.sizeBytes} B` : '—'}</td>
                    <td className="mono muted">{t.ageHours !== null ? `${t.ageHours} h` : '—'}</td>
                    <td>
                      <StatusPill status={t.level1Status} />
                    </td>
                    <td>
                      <StatusPill status={t.level2Status} />
                    </td>
                    <td>
                      <StatusPill status={t.status} />
                    </td>
                    <td className="mono">
                      {t.errorCode ? <span className="pill pill-fail">{t.errorCode}</span> : <span className="subtle">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="section-heading">Normalized Archive Checks</h3>
          <ChecksTable checks={result.checks} />
        </section>
      ) : null}
    </div>
  );
}
