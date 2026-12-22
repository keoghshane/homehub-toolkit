import { useState, type FormEvent } from 'react';
import { describeApiError, runBackupInspect, runRestoreDrill } from '../api/client';
import type {
  BackupInspectResponse,
  OperatorSettings,
  RestoreDrillResponse,
  RunDetail,
} from '../api/types';
import { formatBytes, formatCompactLocalTime } from '../utils/format';
import { ChecksTable } from './ChecksTable';
import { StatusPill } from './StatusPill';

export function BackupsPanel({
  settings,
  result,
  onResult,
  restoreDrillResult,
  onRestoreDrillResult,
  latestSavedRestoreDrill,
  serverRestoreDrillRunning,
  onOpenSettings,
  onRunCompleted,
}: {
  settings: OperatorSettings;
  result: BackupInspectResponse | null;
  onResult: (next: BackupInspectResponse | null) => void;
  restoreDrillResult: RestoreDrillResponse | null;
  onRestoreDrillResult: (next: RestoreDrillResponse | null) => void;
  latestSavedRestoreDrill: RunDetail | null;
  serverRestoreDrillRunning: boolean;
  onOpenSettings: () => void;
  onRunCompleted: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);

  const [drillLoading, setDrillLoading] = useState(false);
  const [drillErrorInfo, setDrillErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);

  const parsedMaxAge = settings.maxAgeHours.trim() === '' ? undefined : Number(settings.maxAgeHours);
  const maxAgeInvalid = parsedMaxAge !== undefined && (!Number.isFinite(parsedMaxAge) || parsedMaxAge <= 0);
  const parsedTimeout = settings.timeoutMs.trim() === '' ? undefined : Number(settings.timeoutMs);
  const timeoutInvalid = parsedTimeout !== undefined && (!Number.isFinite(parsedTimeout) || parsedTimeout <= 0);
  const hasTemplate = settings.templateDir.trim().length > 0;
  const canSubmit = hasTemplate && !loading && !maxAgeInvalid;
  const drillLocked = drillLoading || serverRestoreDrillRunning;
  const canRunDrill = hasTemplate && !drillLocked && !timeoutInvalid;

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

  async function handleRunDrill(e: FormEvent) {
    e.preventDefault();
    if (!canRunDrill) {
      return;
    }
    setDrillLoading(true);
    setDrillErrorInfo(null);
    try {
      const response = await runRestoreDrill({
        templateDir: settings.templateDir,
        dataDir: settings.dataDir,
        ...(parsedTimeout !== undefined ? { timeoutMs: Math.round(parsedTimeout) } : {}),
      });
      onRestoreDrillResult(response);
      onRunCompleted();
    } catch (err) {
      setDrillErrorInfo(describeApiError(err));
      onRunCompleted();
    } finally {
      setDrillLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <form className="card" onSubmit={handleSubmit}>
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">Backup archive &amp; coverage inspector (Levels 1 &amp; 2)</h2>
            <button type="button" className="quiet-link" onClick={onOpenSettings}>
              Settings →
            </button>
          </div>
          <div className="card-subtitle">
            Inspects latest <code>immich-postgres-*.sql.gz</code> and <code>paperless-db-*.sql.gz</code> presence,
            size, freshness (Level 1), <code>gzip -t</code> integrity (Level 2), plus read-only local restic and Backrest offsite config metadata.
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
            Checks archive files under <code>&lt;dataDir&gt;/db-dumps</code> (expects mode <code>0640</code>). Remote endpoints are never probed.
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

      {/* Level 3 Ephemeral SQL Restore Drill */}
      <form className="card" onSubmit={handleRunDrill}>
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">Recovery test — Level 3 ephemeral SQL restore drill</h2>
            <StatusPill status="scope" label="L3_EPHEMERAL_SQL_RESTORE" />
          </div>
          <div className="card-subtitle">
            Streams the latest <code>immich-postgres</code> and <code>paperless-db</code> archives into disposable, network-free tmpfs PostgreSQL containers and counts restored tables. Never touches live containers, volumes, or credentials.
          </div>
        </div>

        <div className="form-actions">
          <span className="subtle" style={{ fontSize: '12.5px' }}>
            Requires Docker access and locally pulled PostgreSQL image (no automatic pulls). Runs behind an overlap lock.
          </span>
          <button className="btn" type="submit" disabled={!canRunDrill}>
            {drillLoading
              ? 'Running Recovery Drill...'
              : serverRestoreDrillRunning
                ? 'Lock Active...'
                : 'Run Recovery Drill'}
          </button>
        </div>
      </form>

      {drillErrorInfo ? (
        <div
          className={`banner ${drillErrorInfo.errorCode === 'RESTORE_DRILL_ALREADY_RUNNING' ? 'banner-warn' : 'banner-fail'}`}
          role="alert"
        >
          <div className="banner-header">
            <span className="banner-title">{drillErrorInfo.title}</span>
            <StatusPill
              status={drillErrorInfo.errorCode === 'RESTORE_DRILL_ALREADY_RUNNING' ? 'warn' : 'fail'}
              label={drillErrorInfo.errorCode}
              icon="none"
            />
          </div>
          <div className="banner-body">{drillErrorInfo.detail}</div>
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
              This inspector checks file existence, size, freshness, gzip integrity, and read-only backup configuration metadata only. Run the Level 3 recovery drill above to test restoring SQL dumps into isolated PostgreSQL containers.
            </div>
          </div>
          <div className="empty-state">
            No backup inspection run triggered in this session. Click <strong>Inspect Backups</strong> to check dump archives and backup coverage.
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
                    <td className="mono">
                      <div style={{ fontWeight: 600 }}>{t.target}</div>
                      <div className="subtle" style={{ fontSize: '11px', marginTop: '2px' }}>
                        {t.pattern}
                      </div>
                    </td>
                    <td className="mono">{t.latestFile ?? <span className="subtle">none</span>}</td>
                    <td
                      className="mono muted tabular-nums"
                      style={{ whiteSpace: 'nowrap' }}
                      title={t.sizeBytes !== null ? `${t.sizeBytes} B` : undefined}
                    >
                      {t.sizeBytes !== null ? formatBytes(t.sizeBytes) : '—'}
                    </td>
                    <td className="mono muted tabular-nums" style={{ whiteSpace: 'nowrap' }}>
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

          {result.coverage ? (
            <>
              <h3 className="section-heading">Local &amp; offsite backup coverage (read-only metadata)</h3>
              <div className="table-wrap">
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th>Layer</th>
                      <th>Status</th>
                      <th>Details</th>
                      <th>Scope note</th>
                      <th>Error code</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td style={{ fontWeight: 600 }}>Local restic repositories</td>
                      <td>
                        <StatusPill status={result.coverage.local.status} />
                      </td>
                      <td className="mono muted tabular-nums">
                        {result.coverage.local.configured
                          ? `${result.coverage.local.repoCount} repo(s) • ${result.coverage.local.snapshotCount} snapshot(s)${
                              result.coverage.local.ageHours !== null ? ` • latest ${result.coverage.local.ageHours} h ago` : ''
                            }`
                          : 'No local restic repo configured'}
                      </td>
                      <td className="muted">Filesystem metadata only (zero passwords read)</td>
                      <td className="mono">
                        {result.coverage.local.errorCode ? (
                          <StatusPill
                            status={result.coverage.local.status === 'skip' ? 'neutral' : 'fail'}
                            label={result.coverage.local.errorCode}
                            icon="none"
                          />
                        ) : (
                          <span className="subtle">—</span>
                        )}
                      </td>
                    </tr>
                    <tr>
                      <td style={{ fontWeight: 600 }}>Encrypted offsite backup</td>
                      <td>
                        <StatusPill status={result.coverage.offsite.status} />
                      </td>
                      <td className="mono muted tabular-nums">
                        {result.coverage.offsite.configured
                          ? `${result.coverage.offsite.repoCount} repo(s) • ${result.coverage.offsite.activePlanCount} active plan(s)${
                              result.coverage.offsite.schemes.length > 0
                                ? ` • ${result.coverage.offsite.schemes.join(', ')}`
                                : ''
                            }`
                          : result.coverage.offsite.configPresent
                            ? 'Config present; no remote repo configured'
                            : 'No Backrest config found'}
                      </td>
                      <td className="muted">Remote not probed; URIs and credentials redacted</td>
                      <td className="mono">
                        {result.coverage.offsite.errorCode ? (
                          <StatusPill
                            status={
                              result.coverage.offsite.status === 'skip'
                                ? 'neutral'
                                : result.coverage.offsite.status === 'warn'
                                  ? 'warn'
                                  : 'fail'
                            }
                            label={result.coverage.offsite.errorCode}
                            icon="none"
                          />
                        ) : (
                          <span className="subtle">—</span>
                        )}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </>
          ) : null}

          <h3 className="section-heading">Normalized archive checks</h3>
          <ChecksTable checks={result.checks} />
        </section>
      ) : null}

      {restoreDrillResult ? (
        <section className="card" aria-label="Recovery Drill Results">
          <div className="banner banner-warn" role="status">
            <div className="banner-header">
              <span className="banner-title">
                {restoreDrillResult.provesSqlRestore
                  ? 'Ephemeral SQL Restore Passed — NOT Full Level 4 Application Recovery'
                  : 'Level 3 Ephemeral SQL Restore Drill Incomplete or Failed'}
              </span>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <StatusPill status="scope" label={restoreDrillResult.validationLevel} />
                <StatusPill
                  status={restoreDrillResult.provesSqlRestore ? 'pass' : 'warn'}
                  label={`provesSqlRestore: ${String(restoreDrillResult.provesSqlRestore)}`}
                  icon="none"
                />
                <StatusPill
                  status="warn"
                  label={`provesApplicationRecovery: ${String(restoreDrillResult.provesApplicationRecovery)}`}
                  icon="none"
                />
              </div>
            </div>
            <div className="banner-body">{restoreDrillResult.validationScope}</div>
          </div>

          <div className="meta-strip">
            <StatusPill status={restoreDrillResult.status} />
            <span className="meta-chip">
              Run <strong className="mono">{restoreDrillResult.runId}</strong>
            </span>
            <span className="meta-chip">
              Template <strong className="mono">{restoreDrillResult.templateVersion}</strong>{' '}
              <span className="mono subtle">({restoreDrillResult.templateCommit.slice(0, 7)})</span>
            </span>
            <span className="meta-chip">
              Duration <strong className="mono tabular-nums">{restoreDrillResult.durationMs} ms</strong>
            </span>
          </div>

          <h3 className="section-heading">Per-target SQL restore report</h3>
          <div className="table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Target</th>
                  <th>Image</th>
                  <th>Latest file</th>
                  <th>Restored tables</th>
                  <th>Duration</th>
                  <th>Status</th>
                  <th>Error code</th>
                </tr>
              </thead>
              <tbody>
                {restoreDrillResult.targets.map((t) => (
                  <tr key={t.target}>
                    <td className="mono" style={{ fontWeight: 600 }}>
                      {t.target}
                    </td>
                    <td className="mono muted">{t.image}</td>
                    <td className="mono">{t.latestFile ?? <span className="subtle">none</span>}</td>
                    <td className="mono tabular-nums">
                      {t.tableCount !== null ? t.tableCount : '—'}
                    </td>
                    <td className="mono muted tabular-nums">{t.durationMs} ms</td>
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

          <h3 className="section-heading">Normalized restore drill checks</h3>
          <ChecksTable checks={restoreDrillResult.checks} />
        </section>
      ) : null}

      {!restoreDrillResult && !drillLoading && latestSavedRestoreDrill ? (
        <section className="card" aria-label="Latest Saved Recovery Drill Checks">
          <div className="card-header">
            <div className="card-title-row">
              <h3 className="card-title">Latest saved recovery drill summary</h3>
              <span className="time-cell" title={latestSavedRestoreDrill.startedAt}>
                {formatCompactLocalTime(latestSavedRestoreDrill.startedAt)}
              </span>
            </div>
            <div className="card-subtitle">
              Loaded from SQLite run <code className="mono">{latestSavedRestoreDrill.id}</code>. Click{' '}
              <strong>Run Recovery Drill</strong> for a fresh ephemeral SQL restore check.
            </div>
          </div>

          <div className="meta-strip">
            <StatusPill status={latestSavedRestoreDrill.status} />
            <span className="meta-chip">
              Template <strong className="mono">{latestSavedRestoreDrill.templateVersion}</strong>{' '}
              <span className="mono subtle">({latestSavedRestoreDrill.templateCommit.slice(0, 7)})</span>
            </span>
            <span className="meta-chip">
              Duration <strong className="mono tabular-nums">{latestSavedRestoreDrill.durationMs} ms</strong>
            </span>
          </div>

          <ChecksTable checks={latestSavedRestoreDrill.checks} />
        </section>
      ) : null}
    </div>
  );
}
