import { useState } from 'react';
import { describeApiError, fetchRunById } from '../api/client';
import type { RunDetail, RunSummary } from '../api/types';
import { formatCompactLocalTime } from '../utils/format';
import { ChecksTable } from './ChecksTable';
import {
  ActivityIcon,
  BarChart3Icon,
  ClipboardCheckIcon,
  CloudUploadIcon,
  DatabaseIcon,
  GlobeIcon,
  ImageIcon,
  LayoutGridIcon,
  MonitorIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
} from './Icons';
import { StatusPill, type PillVariant } from './StatusPill';

export type NavSection = 'overview' | 'deployment' | 'backups' | 'diagnostics' | 'runs' | 'settings';

function getRecentCheckMeta(run: RunSummary): {
  title: string;
  subtitle: string;
} {
  switch (run.kind) {
    case 'diagnostics': {
      const parts: string[] = [];
      if (run.containers != null) {
        parts.push(`${run.containers.running}/${run.containers.total} apps`);
      }
      if (run.diskRoot != null) {
        parts.push(`${run.diskRoot.usedPercent}% root disk`);
      }
      return {
        title: 'System diagnostics',
        subtitle: parts.length > 0 ? parts.join(' • ') : `Dry-run health check (${run.profile} profile)`,
      };
    }
    case 'backup_inspect':
      return {
        title: 'Backup L1/L2',
        subtitle: 'Local database dump archive integrity check',
      };
    case 'preflight':
      return {
        title: 'Preflight',
        subtitle: `Deployment readiness and .env schema check (${run.profile} profile)`,
      };
  }
}

function getRecentCheckIcon(kind: RunSummary['kind']) {
  switch (kind) {
    case 'diagnostics':
      return <ActivityIcon size={17} />;
    case 'backup_inspect':
      return <DatabaseIcon size={17} />;
    case 'preflight':
      return <ClipboardCheckIcon size={17} />;
  }
}

function computeBackupKpi(detail: RunDetail | null): {
  value: string;
  tone: 'muted' | 'pass' | 'warn' | 'fail';
} {
  if (!detail) {
    return { value: '—', tone: 'muted' };
  }
  const targets: Array<'immich' | 'paperless'> = ['immich', 'paperless'];
  let okCount = 0;
  for (const t of targets) {
    const targetChecks = detail.checks.filter((c) => c.check.startsWith(`backup.${t}.`));
    const hasIntegrityPass = targetChecks.some(
      (c) => c.check === `backup.${t}.integrity` && c.status === 'pass',
    );
    const anyFailed = targetChecks.some((c) => c.status === 'fail');
    if (hasIntegrityPass && !anyFailed) {
      okCount += 1;
    }
  }
  return {
    value: `${okCount}/${targets.length} archives OK`,
    tone: okCount === targets.length && detail.status === 'pass' ? 'pass' : 'fail',
  };
}

function computePreflightKpi(detail: RunDetail | null): {
  value: string;
  tone: 'muted' | 'pass' | 'warn' | 'fail';
  amberCard: boolean;
  placeholderCount: number;
} {
  if (!detail) {
    return {
      value: '—',
      tone: 'muted',
      amberCard: false,
      placeholderCount: 0,
    };
  }
  const placeholderCount = detail.checks.filter((c) => c.check.startsWith('env.placeholder.')).length;
  if (placeholderCount > 0) {
    return {
      value: `${placeholderCount} ${placeholderCount === 1 ? 'item' : 'items'} to review`,
      tone: 'warn',
      amberCard: true,
      placeholderCount,
    };
  }
  if (detail.status === 'pass') {
    return {
      value: 'Ready',
      tone: 'pass',
      amberCard: false,
      placeholderCount: 0,
    };
  }
  const issueCount = detail.checks.filter((c) => c.status === 'fail' || c.status === 'warn').length;
  return {
    value: `${issueCount} ${issueCount === 1 ? 'item' : 'items'} to review`,
    tone: detail.status === 'warn' ? 'warn' : 'fail',
    amberCard: detail.status === 'warn',
    placeholderCount: 0,
  };
}

function deriveReadinessRow(
  detail: RunDetail | null,
  predicate: (checkName: string) => boolean,
): { status: PillVariant; label: string } {
  if (!detail) {
    return { status: 'neutral', label: 'Not checked' };
  }
  const matched = detail.checks.filter((c) => predicate(c.check));
  if (matched.length === 0) {
    return { status: 'neutral', label: 'Not checked' };
  }
  if (matched.some((c) => c.status === 'fail')) {
    return { status: 'fail', label: 'Fail' };
  }
  if (matched.some((c) => c.status === 'warn')) {
    return { status: 'warn', label: 'Needs review' };
  }
  return { status: 'pass', label: 'Pass' };
}

function resolveRecentResultPill(
  run: RunSummary,
  latestPreflight: RunDetail | null,
): { status: PillVariant; label: string } {
  if (run.status === 'pass') {
    return { status: 'pass', label: 'Pass' };
  }
  if (run.status === 'warn') {
    return { status: 'warn', label: 'Needs review' };
  }
  if (run.kind === 'preflight' && latestPreflight?.id === run.id) {
    const failedChecks = latestPreflight.checks.filter((c) => c.status === 'fail' || c.status === 'warn');
    if (
      failedChecks.length > 0 &&
      failedChecks.every((c) => c.check.startsWith('env.placeholder.'))
    ) {
      return { status: 'warn', label: 'Needs review' };
    }
  }
  return { status: 'fail', label: 'Fail' };
}

export function OverviewPanel({
  runs,
  runsLoading,
  latestPreflight,
  latestBackup,
  onNavigate,
}: {
  runs: RunSummary[];
  runsLoading: boolean;
  latestPreflight: RunDetail | null;
  latestBackup: RunDetail | null;
  onNavigate: (section: NavSection) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<RunDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<ReturnType<typeof describeApiError> | null>(null);

  const latestDiag = runs.find((r) => r.kind === 'diagnostics') ?? null;
  const latestBackupSummary = runs.find((r) => r.kind === 'backup_inspect') ?? null;

  // Applications KPI
  const appsKpiValue =
    latestDiag?.containers != null
      ? `${latestDiag.containers.running}/${latestDiag.containers.total} running`
      : '—';
  const appsKpiTone: 'muted' | 'pass' | 'warn' | 'fail' =
    latestDiag?.containers == null
      ? 'muted'
      : latestDiag.containers.running === latestDiag.containers.total && latestDiag.containers.total > 0
        ? 'pass'
        : latestDiag.containers.running === 0
          ? 'fail'
          : 'warn';

  // Storage KPI
  const storageKpiValue =
    latestDiag?.diskRoot != null ? `${latestDiag.diskRoot.usedPercent}% used` : '—';
  const storageKpiTone: 'muted' | 'pass' | 'warn' | 'fail' =
    latestDiag?.diskRoot == null
      ? 'muted'
      : latestDiag.diskRoot.usedPercent >= 85
        ? 'fail'
        : latestDiag.diskRoot.usedPercent >= 75
          ? 'warn'
          : 'pass';

  // Backups & Preflight KPIs
  const backupKpi = computeBackupKpi(latestBackup);
  const preflightKpi = computePreflightKpi(latestPreflight);

  // Deployment readiness rows
  const domainRow = deriveReadinessRow(latestPreflight, (name) => name.startsWith('env.derived.'));

  const envSettingsRow: { status: PillVariant; label: string; desc: string } = !latestPreflight
    ? {
        status: 'neutral',
        label: 'Not checked',
        desc: 'Checks required keys and placeholder settings in .env.',
      }
    : preflightKpi.placeholderCount > 0
      ? {
          status: 'warn',
          label: 'Needs review',
          desc: `${preflightKpi.placeholderCount} placeholder ${preflightKpi.placeholderCount === 1 ? 'setting needs' : 'settings need'} updating in .env.`,
        }
      : deriveReadinessRow(
            latestPreflight,
            (name) =>
              name === 'env.file' ||
              name === 'env.syntax' ||
              name.startsWith('env.duplicate') ||
              name.startsWith('env.required') ||
              name.startsWith('env.feature'),
          ).status === 'fail'
        ? {
            status: 'fail',
            label: 'Fail',
            desc: 'Required environment settings are missing or invalid.',
          }
        : {
            status: 'pass',
            label: 'Pass',
            desc: 'All required and optional .env settings validated.',
          };

  const storagePermRow = deriveReadinessRow(latestPreflight, (name) => name === 'storage.db_dumps');

  const vmProfileRow: { status: PillVariant; label: string; desc: string } = !latestPreflight
    ? {
        status: 'neutral',
        label: 'Not checked',
        desc: 'Virtual machine compose overlay and SMART posture.',
      }
    : latestPreflight.profile === 'vm'
      ? latestPreflight.checks.find((c) => c.check === 'profile.compose_vm')?.status === 'pass'
        ? {
            status: 'pass',
            label: 'Pass',
            desc: 'Virtual machine compose overlay verified.',
          }
        : {
            status: 'fail',
            label: 'Fail',
            desc: 'compose.vm.yaml is missing or unreadable.',
          }
      : {
          status: 'pass',
          label: 'Hardware',
          desc: 'Standard hardware profile active.',
        };

  // Data protection rows
  const localDumpsRow: { status: PillVariant; label: string } = !latestBackupSummary
    ? { status: 'neutral', label: 'Not run' }
    : latestBackupSummary.status === 'pass'
      ? { status: 'pass', label: 'Archives OK' }
      : { status: 'warn', label: 'Needs attention' };

  const recentRuns = runs.slice(0, 4);

  async function handleSelectRun(id: string) {
    setSelectedId(id);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const detail = await fetchRunById(id);
      setSelectedDetail(detail);
    } catch (err) {
      setSelectedDetail(null);
      setDetailError(describeApiError(err));
    } finally {
      setDetailLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
      {/* Top KPI Row */}
      <section className="kpi-grid" aria-label="System KPIs">
        <button
          type="button"
          className="kpi-card"
          onClick={() => onNavigate('diagnostics')}
          title={
            latestDiag
              ? 'Open Diagnostics'
              : 'Run Diagnostics to inspect running applications'
          }
        >
          <span className="kpi-icon">
            <LayoutGridIcon size={22} />
          </span>
          <span className="kpi-body">
            <span className="kpi-label">Applications</span>
            <span className={`kpi-value kpi-value-${appsKpiTone}`}>{appsKpiValue}</span>
          </span>
        </button>

        <button
          type="button"
          className="kpi-card"
          onClick={() => onNavigate('diagnostics')}
          title={
            latestDiag
              ? 'Open Diagnostics'
              : 'Run Diagnostics to inspect root disk usage'
          }
        >
          <span className="kpi-icon">
            <DatabaseIcon size={22} />
          </span>
          <span className="kpi-body">
            <span className="kpi-label">Storage</span>
            <span className={`kpi-value kpi-value-${storageKpiTone}`}>{storageKpiValue}</span>
          </span>
        </button>

        <button
          type="button"
          className="kpi-card"
          onClick={() => onNavigate('backups')}
          title="L1/L2 archive checks only (not a restore test). Click to open Backups & Recovery."
        >
          <span
            className={`kpi-icon ${
              backupKpi.tone === 'fail' ? 'kpi-icon-fail' : 'kpi-icon-green'
            }`}
          >
            <ShieldCheckIcon size={22} />
          </span>
          <span className="kpi-body">
            <span className="kpi-label">Backups</span>
            <span className={`kpi-value kpi-value-${backupKpi.tone}`}>{backupKpi.value}</span>
            <span className="kpi-micro">L1/L2 archive only</span>
          </span>
        </button>

        <button
          type="button"
          className={`kpi-card ${preflightKpi.amberCard ? 'kpi-card-amber' : ''}`}
          onClick={() => onNavigate('deployment')}
          title={
            latestPreflight
              ? 'Open Deployment preflight'
              : 'Run Deployment preflight to review setup readiness'
          }
        >
          <span
            className={`kpi-icon ${
              preflightKpi.tone === 'warn'
                ? 'kpi-icon-amber'
                : preflightKpi.tone === 'pass'
                  ? 'kpi-icon-green'
                  : preflightKpi.tone === 'fail'
                    ? 'kpi-icon-fail'
                    : 'kpi-icon-muted'
            }`}
          >
            <ClipboardCheckIcon size={22} />
          </span>
          <span className="kpi-body">
            <span className="kpi-label">Preflight</span>
            <span className={`kpi-value kpi-value-${preflightKpi.tone}`}>{preflightKpi.value}</span>
          </span>
        </button>
      </section>

      {/* Middle 56/44 Grid: Deployment readiness & Data protection */}
      <section className="overview-split-grid">
        <article className="card">
          <div className="card-header">
            <div className="card-title-row">
              <h2 className="card-title">Deployment readiness</h2>
              <button type="button" className="quiet-link" onClick={() => onNavigate('deployment')}>
                Open →
              </button>
            </div>
            <div className="card-subtitle">
              Checks that the home server is correctly set up and ready to run.
            </div>
          </div>

          <div className="status-rows">
            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <GlobeIcon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Domain configuration</div>
                  <div className="status-row-desc">
                    Derived service URLs on :8443 and :9443 match HUB_DOMAIN.
                  </div>
                </div>
              </div>
              <StatusPill status={domainRow.status} label={domainRow.label} />
            </div>

            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <SlidersHorizontalIcon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Environment settings</div>
                  <div className="status-row-desc">{envSettingsRow.desc}</div>
                </div>
              </div>
              <StatusPill status={envSettingsRow.status} label={envSettingsRow.label} />
            </div>

            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <DatabaseIcon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Storage permissions</div>
                  <div className="status-row-desc">
                    Non-root writable ownership on the db-dumps directory.
                  </div>
                </div>
              </div>
              <StatusPill status={storagePermRow.status} label={storagePermRow.label} />
            </div>

            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <MonitorIcon size={18} />
                </span>
                <div>
                  <div className="status-row-title">VM profile</div>
                  <div className="status-row-desc">{vmProfileRow.desc}</div>
                </div>
              </div>
              <StatusPill status={vmProfileRow.status} label={vmProfileRow.label} />
            </div>
          </div>
        </article>

        <article className="card">
          <div className="card-header">
            <div className="card-title-row">
              <h2 className="card-title">Data protection</h2>
              <button type="button" className="quiet-link" onClick={() => onNavigate('backups')}>
                Open →
              </button>
            </div>
            <div className="card-subtitle">
              Status of backups and recovery for your home server data.
            </div>
          </div>

          <div className="status-rows">
            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <DatabaseIcon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Local database dumps</div>
                  <div className="status-row-desc">
                    L1/L2 archive integrity only (not a restore test).
                  </div>
                </div>
              </div>
              <StatusPill status={localDumpsRow.status} label={localDumpsRow.label} />
            </div>

            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <CloudUploadIcon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Offsite backup</div>
                  <div className="status-row-desc">
                    A secondary copy stored off this server.
                  </div>
                </div>
              </div>
              <StatusPill status="neutral" label="Not configured" />
            </div>

            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <RotateCcwIcon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Recovery test</div>
                  <div className="status-row-desc">
                    Actual restore drill to confirm recovery works.
                  </div>
                </div>
              </div>
              <StatusPill status="neutral" label="Not run" />
            </div>
          </div>
        </article>
      </section>

      {/* Bottom 56/44 Grid: Recent checks & Workflow tools */}
      <section className="overview-split-grid">
        <article className="card">
          <div className="card-header">
            <div className="card-title-row">
              <h2 className="card-title">Recent checks</h2>
              <button type="button" className="quiet-link" onClick={() => onNavigate('runs')}>
                View all →
              </button>
            </div>
            <div className="card-subtitle">
              Latest system checks and readiness results.
            </div>
          </div>

          {runsLoading && recentRuns.length === 0 ? (
            <div className="empty-state">Loading recent checks...</div>
          ) : recentRuns.length === 0 ? (
            <div className="empty-state">
              No runs recorded yet. Open Deployment, Diagnostics, or Backups &amp; Recovery to run a check.
            </div>
          ) : (
            <div className="table-wrap">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>Check</th>
                    <th>Result</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {recentRuns.map((run) => {
                    const meta = getRecentCheckMeta(run);
                    const resultPill = resolveRecentResultPill(run, latestPreflight);
                    return (
                      <tr
                        key={run.id}
                        className={`clickable-row ${selectedId === run.id ? 'selected-row' : ''}`}
                        onClick={() => void handleSelectRun(run.id)}
                      >
                        <td>
                          <div className="check-cell">
                            <span className="check-cell-icon">{getRecentCheckIcon(run.kind)}</span>
                            <div>
                              <div className="check-cell-title">{meta.title}</div>
                              <div className="check-cell-sub">{meta.subtitle}</div>
                            </div>
                          </div>
                        </td>
                        <td>
                          <StatusPill status={resultPill.status} label={resultPill.label} />
                        </td>
                        <td className="time-cell" title={run.startedAt}>
                          {formatCompactLocalTime(run.startedAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </article>

        <article className="card">
          <div className="card-header">
            <div className="card-title-row">
              <h2 className="card-title">Workflow tools</h2>
            </div>
            <div className="card-subtitle">
              Helpful tools for common home server tasks.
            </div>
          </div>

          <div className="status-rows">
            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <ImageIcon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Photo migration</div>
                  <div className="status-row-desc">
                    Move and organize your photo library on the server.
                  </div>
                </div>
              </div>
              <StatusPill status="neutral" label="Coming later" icon="none" />
            </div>

            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <BarChart3Icon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Budget assistant</div>
                  <div className="status-row-desc">
                    A simple, private tool to track household spending.
                  </div>
                </div>
              </div>
              <StatusPill status="neutral" label="Coming later" icon="none" />
            </div>
          </div>
        </article>
      </section>

      {/* Selected Run Inspector */}
      {selectedId ? (
        <section className="card" aria-label="Selected Run Detail">
          <div className="card-header">
            <div className="card-title-row">
              <h3 className="card-title">
                Saved check detail <span className="mono muted">({selectedId})</span>
              </h3>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setSelectedId(null);
                  setSelectedDetail(null);
                  setDetailError(null);
                }}
              >
                Close
              </button>
            </div>
          </div>

          {detailLoading ? <div className="empty-state">Loading saved check detail...</div> : null}

          {detailError ? (
            <div className="banner banner-fail" role="alert">
              <div className="banner-header">
                <span className="banner-title">{detailError.title}</span>
                <StatusPill status="fail" label={detailError.errorCode} icon="none" />
              </div>
              <div className="banner-body">{detailError.detail}</div>
            </div>
          ) : null}

          {selectedDetail ? (
            <>
              {selectedDetail.kind === 'backup_inspect' ? (
                <div className="banner banner-warn">
                  <div className="banner-header">
                    <span className="banner-title">
                      L1/L2 Archive Validation Only (Not Proof of Application Recovery)
                    </span>
                    <StatusPill status="scope" label="L1_L2_ARCHIVE_ONLY" />
                  </div>
                  <div className="banner-body">
                    Saved archive checks validate presence, freshness, and gzip integrity only. Levels 3–4 restore drills are future work.
                  </div>
                </div>
              ) : null}

              <div className="meta-strip">
                <StatusPill status={selectedDetail.status} />
                <span className="meta-chip">
                  Kind <strong className="mono">{selectedDetail.kind}</strong>
                </span>
                <span className="meta-chip">
                  Profile{' '}
                  <strong className="mono">
                    {selectedDetail.kind === 'backup_inspect' ? '—' : selectedDetail.profile}
                  </strong>
                </span>
                {selectedDetail.containers ? (
                  <span className="meta-chip">
                    Applications{' '}
                    <strong className="mono tabular-nums">
                      {selectedDetail.containers.running}/{selectedDetail.containers.total}
                    </strong>
                  </span>
                ) : null}
                {selectedDetail.diskRoot ? (
                  <span className="meta-chip">
                    Root disk <strong className="mono tabular-nums">{selectedDetail.diskRoot.usedPercent}%</strong>
                  </span>
                ) : null}
                <span className="meta-chip">
                  Template <strong className="mono">{selectedDetail.templateVersion}</strong>{' '}
                  <span className="mono subtle">({selectedDetail.templateCommit.slice(0, 7)})</span>
                </span>
                <span className="meta-chip">
                  Duration <strong className="mono tabular-nums">{selectedDetail.durationMs} ms</strong>
                </span>
              </div>

              <h4 className="section-heading">Saved checks</h4>
              <ChecksTable checks={selectedDetail.checks} />

              <h4 className="section-heading">Saved JSON summary</h4>
              <pre className="json-viewer">{JSON.stringify(selectedDetail, null, 2)}</pre>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
