import { useState, type FormEvent } from 'react';
import { describeApiError, runBackupInspect } from '../api/client';
import type { BackupInspectResponse, OperatorSettings } from '../api/types';
import { ChecksTable } from './ChecksTable';
import { StatusPill } from './StatusPill';

export function BackupsPanel({
  settings,
  result,
  onResult,
  onOpenSettings,
  onRunCompleted,
}: {
  settings: OperatorSettings;
  result: BackupInspectResponse | null;
  onResult: (next: BackupInspectResponse | null) => void;
  onOpenSettings: () => void;
  onRunCompleted: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);

  const parsedMaxAge = settings.maxAgeHours.trim() === '' ? undefined : Number(settings.maxAgeHours);
  const maxAgeInvalid = parsedMaxAge !== undefined && (!Number.isFinite(parsedMaxAge) || parsedMaxAge <= 0);
  const hasTemplate = settings.templateDir.trim().length > 0;
  const canSubmit = hasTemplate && !loading && !maxAgeInvalid;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) {
      return;
    }
    setLoading(true);
    setErrorInfo(null);
    try {
      const response = await runBackupInspect({
        templateDir: settings.templateDir,
        dataDir: settings.dataDir,
        ...(parsedMaxAge !== undefined ? { maxAgeHours: parsedMaxAge } : {}),
      });
      onResult(response);
      onRunCompleted();
    } catch (err) {
      setErrorInfo(describeApiError(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <form className="card" onSubmit={handleSubmit}>
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">Backup archive inspector (Levels 1 &amp; 2)</h2>
            <button type="button" className="quiet-link" onClick={onOpenSettings}>
              Settings →
            </button>
          </div>
          <div className="card-subtitle">
            Inspects latest <code>immich-postgres-*.sql.gz</code> and <code>paperless-db-*.sql.gz</code> presence,
            size, freshness (Level 1), and <code>gzip -t</code> integrity (Level 2).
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
              Max age{' '}
              <strong className="mono tabular-nums">
                {parsedMaxAge !== undefined && !maxAgeInvalid ? `${parsedMaxAge}h` : '36h (default)'}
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
              Set the local <code>client-hub-template</code> directory path in Settings before inspecting backups.
            </div>
          </div>
        ) : null}

        {maxAgeInvalid ? (
          <div className="banner banner-fail" role="alert">
            <div className="banner-title">Invalid Max Age Hours setting</div>
            <div className="banner-body">Update Backup Max Age Hours in Settings to a positive number or clear it.</div>
          </div>
        ) : null}

        <div className="form-actions">
          <span className="subtle" style={{ fontSize: '12.5px' }}>
            Checks archive files under <code>&lt;dataDir&gt;/db-dumps</code> (expects mode <code>0640</code>).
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
            <StatusPill status="fail" label={errorInfo.errorCode} icon="none" />
          </div>
          <div className="banner-body">{errorInfo.detail}</div>
        </div>
      ) : null}

      {!result && !loading ? (
        <>
          <div className="banner banner-warn">
            <div className="banner-header">
              <span className="banner-title">Scope notice: Archive validation only (Levels 1 &amp; 2)</span>
              <StatusPill status="scope" label="L1_L2_ARCHIVE_ONLY" />
            </div>
            <div className="banner-body">
              This inspector checks file existence, size, freshness, and gzip integrity only. It does NOT verify SQL
              validity or prove application recovery (Levels 3–4 restore drills are future work).
            </div>
          </div>
          <div className="empty-state">
            No backup inspection run triggered in this session. Click <strong>Inspect Backups</strong> to check dump archives.
          </div>
        </>
      ) : null}

      {result ? (
        <section className="card" aria-label="Backup Inspection Results">
          <div className="banner banner-warn" role="status">
            <div className="banner-header">
              <span className="banner-title">
                {result.provesApplicationRecovery
                  ? 'Application Restore Drill Confirmed'
                  : 'NOT Proof of Application Recovery — Archive Validation Only'}
              </span>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <StatusPill status="scope" label={result.validationLevel} />
                <StatusPill
                  status={result.provesApplicationRecovery ? 'pass' : 'warn'}
                  label={`provesApplicationRecovery: ${String(result.provesApplicationRecovery)}`}
                  icon="none"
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
              Max age <strong className="mono tabular-nums">{result.maxAgeHours}h</strong>
            </span>
            <span className="meta-chip">
              Template <strong className="mono">{result.templateVersion}</strong>{' '}
              <span className="mono subtle">({result.templateCommit.slice(0, 7)})</span>
            </span>
            <span className="meta-chip">
              Duration <strong className="mono tabular-nums">{result.durationMs} ms</strong>
            </span>
          </div>

          <h3 className="section-heading">Per-target L1 / L2 archive report</h3>
          <div className="table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Target</th>
                  <th>Pattern</th>
                  <th>Latest file</th>
                  <th>Size</th>
                  <th>Age</th>
                  <th>Level 1 (presence/fresh)</th>
                  <th>Level 2 (gzip -t)</th>
                  <th>Status</th>
                  <th>Error code</th>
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
                    <td className="mono muted tabular-nums">
                      {t.sizeBytes !== null ? `${t.sizeBytes} B` : '—'}
                    </td>
                    <td className="mono muted tabular-nums">
                      {t.ageHours !== null ? `${t.ageHours} h` : '—'}
                    </td>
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
                      {t.errorCode ? (
                        <StatusPill status="fail" label={t.errorCode} icon="none" />
                      ) : (
                        <span className="subtle">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="section-heading">Normalized archive checks</h3>
          <ChecksTable checks={result.checks} />
        </section>
      ) : null}
    </div>
  );
}
