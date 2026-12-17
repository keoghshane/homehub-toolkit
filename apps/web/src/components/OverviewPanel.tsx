import { useState } from 'react';
import { describeApiError, fetchRunById } from '../api/client';
import type { RunDetail, RunSummary } from '../api/types';
import { ChecksTable } from './ChecksTable';
import { StatusPill, type PillVariant } from './StatusPill';

export type NavSection = 'overview' | 'deployment' | 'backups' | 'diagnostics' | 'runs' | 'settings';

function formatShortTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function summarizeKind(kind: RunSummary['kind']): string {
  switch (kind) {
    case 'preflight':
      return 'Deployment preflight';
    case 'diagnostics':
      return 'Diagnostics';
    case 'backup_inspect':
      return 'Backup L1/L2';
  }
}

function computeBackupKpi(detail: RunDetail | null): {
  value: string;
  tone: 'neutral' | 'pass' | 'fail';
} {
  if (!detail) {
    return { value: '—', tone: 'neutral' };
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
  sub: string;
  tone: 'neutral' | 'pass' | 'warn' | 'fail';
  placeholderCount: number;
} {
  if (!detail) {
    return {
      value: '—',
      sub: 'Run Deployment preflight to check readiness',
      tone: 'neutral',
      placeholderCount: 0,
    };
  }
  const placeholderCount = detail.checks.filter((c) => c.check.startsWith('env.placeholder.')).length;
  if (placeholderCount > 0) {
    return {
      value: `${placeholderCount} ${placeholderCount === 1 ? 'item' : 'items'} to review`,
      sub: 'CHANGE_ME_ placeholders found in .env',
      tone: 'warn',
      placeholderCount,
    };
  }
  if (detail.status === 'pass') {
    return {
      value: 'Ready',
      sub: '0 placeholders · preflight checks passed',
      tone: 'pass',
      placeholderCount: 0,
    };
  }
  const issueCount = detail.checks.filter((c) => c.status === 'fail' || c.status === 'warn').length;
  return {
    value: `${issueCount} ${issueCount === 1 ? 'item' : 'items'} to review`,
    sub: detail.status === 'warn' ? 'Template compatibility warning' : 'Preflight checks need attention',
    tone: detail.status === 'warn' ? 'warn' : 'fail',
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
    return { status: 'fail', label: 'Needs attention' };
  }
  if (matched.some((c) => c.status === 'warn')) {
    return { status: 'warn', label: 'Needs review' };
  }
  return { status: 'pass', label: 'Ready' };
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

  const appsKpiValue =
    latestDiag?.containers != null
      ? `${latestDiag.containers.running}/${latestDiag.containers.total} running`
      : '—';
  const appsKpiTone =
    latestDiag?.containers == null
      ? 'neutral'
      : latestDiag.containers.running === latestDiag.containers.total
        ? 'pass'
        : 'warn';

  const storageKpiValue =
    latestDiag?.diskRoot != null ? `${latestDiag.diskRoot.usedPercent}% used` : '—';
  const storageKpiTone =
    latestDiag?.diskRoot == null
      ? 'neutral'
      : latestDiag.diskRoot.usedPercent >= 85
        ? 'fail'
        : 'pass';

  const backupKpi = computeBackupKpi(latestBackup);
  const preflightKpi = computePreflightKpi(latestPreflight);

  // Deployment readiness rows
  const domainRow = deriveReadinessRow(latestPreflight, (name) => name.startsWith('env.derived.'));

  const envSettingsRow: { status: PillVariant; label: string; desc: string } = !latestPreflight
    ? { status: 'neutral', label: 'Not checked', desc: '4-tier .env schema & placeholder check' }
    : preflightKpi.placeholderCount > 0
      ? {
          status: 'warn',
          label: 'Needs review',
          desc: `${preflightKpi.placeholderCount} CHANGE_ME_ placeholder(s) in .env`,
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
        ? { status: 'fail', label: 'Needs attention', desc: 'Missing or invalid .env settings' }
        : { status: 'pass', label: 'Ready', desc: 'All 41 schema keys & syntax validated' };

  const storagePermRow = deriveReadinessRow(latestPreflight, (name) => name === 'storage.db_dumps');

  const vmProfileRow: { status: PillVariant; label: string; desc: string } = !latestPreflight
    ? { status: 'neutral', label: 'Not checked', desc: 'VM compose overlay & SMART skip posture' }
    : latestPreflight.profile === 'vm'
      ? latestPreflight.checks.find((c) => c.check === 'profile.compose_vm')?.status === 'pass'
        ? { status: 'pass', label: 'VM ready', desc: 'compose.vm.yaml verified' }
        : { status: 'fail', label: 'Needs attention', desc: 'compose.vm.yaml missing or invalid' }
      : { status: 'skip', label: 'Hardware', desc: 'Standard hardware profile active' };

  // Data protection rows
  const localDumpsRow: { status: PillVariant; label: string; desc: string } = !latestBackupSummary
    ? { status: 'neutral', label: 'Not run', desc: 'Run Backups & Recovery for L1/L2 archive checks' }
    : latestBackupSummary.status === 'pass'
      ? { status: 'pass', label: 'Archives OK', desc: 'L1 freshness & L2 gzip -t passed (not a restore test)' }
      : { status: 'fail', label: 'Needs attention', desc: 'Latest dump archive missing, stale, unreadable, or corrupt' };

  const recentRuns = runs.slice(0, 8);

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
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Top KPI Row */}
      <section className="kpi-grid" aria-label="System KPIs">
        <div className="kpi-card">
          <div className="kpi-label">Applications</div>
          <div className={`kpi-value ${appsKpiTone !== 'neutral' ? `kpi-value-${appsKpiTone}` : ''}`}>
            {appsKpiValue}
          </div>
          <div className="kpi-sub">
            {latestDiag ? 'From latest dry-run diagnostics' : 'Run Diagnostics to count containers'}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Storage</div>
          <div className={`kpi-value ${storageKpiTone !== 'neutral' ? `kpi-value-${storageKpiTone}` : ''}`}>
            {storageKpiValue}
          </div>
          <div className="kpi-sub">
            {latestDiag?.diskRoot != null ? 'Root volume usage (/)' : 'Run Diagnostics to inspect root disk'}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Backups</div>
          <div className={`kpi-value ${backupKpi.tone !== 'neutral' ? `kpi-value-${backupKpi.tone}` : ''}`}>
            {backupKpi.value}
          </div>
          <div className="kpi-sub">L1/L2 archive checks only · not a restore test</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Preflight</div>
          <div className={`kpi-value ${preflightKpi.tone !== 'neutral' ? `kpi-value-${preflightKpi.tone}` : ''}`}>
            {preflightKpi.value}
          </div>
          <div className="kpi-sub">{preflightKpi.sub}</div>
        </div>
      </section>

      {/* Main Cards Row */}
      <section className="two-col-grid">
        <article className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Deployment readiness</h2>
              <div className="card-subtitle">
                Configuration, environment placeholders, storage permissions, and runtime profile.
              </div>
            </div>
            <button type="button" className="link-btn" onClick={() => onNavigate('deployment')}>
              Open Deployment →
            </button>
          </div>

          <div className="status-rows">
            <div className="status-row">
              <div>
                <div className="status-row-title">Domain configuration</div>
                <div className="status-row-desc">Derived URLs on :8443 and :9443 from HUB_DOMAIN</div>
              </div>
              <StatusPill status={domainRow.status} label={domainRow.label} />
            </div>

            <div className="status-row">
              <div>
                <div className="status-row-title">Environment settings</div>
                <div className="status-row-desc">{envSettingsRow.desc}</div>
              </div>
              <StatusPill status={envSettingsRow.status} label={envSettingsRow.label} />
            </div>

            <div className="status-row">
              <div>
                <div className="status-row-title">Storage permissions</div>
                <div className="status-row-desc">Non-root writable ownership on db-dumps</div>
              </div>
              <StatusPill status={storagePermRow.status} label={storagePermRow.label} />
            </div>

            <div className="status-row">
              <div>
                <div className="status-row-title">VM profile</div>
                <div className="status-row-desc">{vmProfileRow.desc}</div>
              </div>
              <StatusPill status={vmProfileRow.status} label={vmProfileRow.label} />
            </div>
          </div>
        </article>

        <article className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Data protection</h2>
              <div className="card-subtitle">
                Local SQL dump archive validation and future recovery verification scope.
              </div>
            </div>
            <button type="button" className="link-btn" onClick={() => onNavigate('backups')}>
              Open Backups →
            </button>
          </div>

          <div className="status-rows">
            <div className="status-row">
              <div>
                <div className="status-row-title">Local database dumps</div>
                <div className="status-row-desc">{localDumpsRow.desc}</div>
              </div>
              <StatusPill status={localDumpsRow.status} label={localDumpsRow.label} />
            </div>

            <div className="status-row">
              <div>
                <div className="status-row-title">Offsite backup</div>
                <div className="status-row-desc">Remote restic snapshot checks are not configured</div>
              </div>
              <StatusPill status="neutral" label="Not configured" />
            </div>

            <div className="status-row">
              <div>
                <div className="status-row-title">Recovery test</div>
                <div className="status-row-desc">Application restore drills (Levels 3–4) are future work</div>
              </div>
              <StatusPill status="neutral" label="Not run" />
            </div>
          </div>
        </article>
      </section>

      {/* Bottom Row: Recent Checks & Workflow Tools */}
      <section className="two-col-grid">
        <article className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Recent checks</h2>
              <div className="card-subtitle">
                Latest runs from SQLite. Click any row to inspect saved checks and JSON summary.
              </div>
            </div>
            <button type="button" className="link-btn" onClick={() => onNavigate('runs')}>
              View all →
            </button>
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
                    <th>Profile</th>
                    <th>Status</th>
                    <th>Started</th>
                    <th>Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {recentRuns.map((run) => (
                    <tr
                      key={run.id}
                      className={`clickable-row ${selectedId === run.id ? 'selected-row' : ''}`}
                      onClick={() => void handleSelectRun(run.id)}
                    >
                      <td style={{ fontWeight: 500 }}>{summarizeKind(run.kind)}</td>
                      <td className="mono muted">{run.kind === 'backup_inspect' ? '—' : run.profile}</td>
                      <td>
                        <StatusPill status={run.status} />
                      </td>
                      <td className="mono muted">{formatShortTimestamp(run.startedAt)}</td>
                      <td className="mono muted">{run.durationMs} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </article>

        <article className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Workflow tools</h2>
              <div className="card-subtitle">
                Planned operator helpers scoped for future releases after P1/P2 stabilization.
              </div>
            </div>
          </div>

          <div className="status-rows">
            <div className="status-row">
              <div>
                <div className="status-row-title">Photo migration</div>
                <div className="status-row-desc">Guided import checks for Immich household libraries</div>
              </div>
              <StatusPill status="skip" label="Coming later" />
            </div>

            <div className="status-row">
              <div>
                <div className="status-row-title">Budget assistant</div>
                <div className="status-row-desc">Actual Budget onboarding &amp; sync validation helper</div>
              </div>
              <StatusPill status="skip" label="Coming later" />
            </div>
          </div>
        </article>
      </section>

      {/* Selected Run Inspector */}
      {selectedId ? (
        <section className="card" aria-label="Selected Run Detail">
          <div className="card-header">
            <div>
              <h3 className="card-title">
                Saved Check Detail <span className="mono muted">({selectedId})</span>
              </h3>
            </div>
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

          {detailLoading ? <div className="empty-state">Loading saved check detail...</div> : null}

          {detailError ? (
            <div className="banner banner-fail" role="alert">
              <div className="banner-header">
                <span className="banner-title">{detailError.title}</span>
                <span className="pill pill-fail">{detailError.errorCode}</span>
              </div>
              <div className="banner-body">{detailError.detail}</div>
            </div>
          ) : null}

          {selectedDetail ? (
            <>
              {selectedDetail.kind === 'backup_inspect' ? (
                <div className="banner banner-warn">
                  <div className="banner-header">
                    <span className="banner-title">L1/L2 Archive Validation Only (Not Proof of Application Recovery)</span>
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
                    Containers{' '}
                    <strong className="mono">
                      {selectedDetail.containers.running}/{selectedDetail.containers.total}
                    </strong>
                  </span>
                ) : null}
                {selectedDetail.diskRoot ? (
                  <span className="meta-chip">
                    Root Disk <strong className="mono">{selectedDetail.diskRoot.usedPercent}%</strong>
                  </span>
                ) : null}
                <span className="meta-chip">
                  Template <strong className="mono">{selectedDetail.templateVersion}</strong>{' '}
                  <span className="mono subtle">({selectedDetail.templateCommit.slice(0, 7)})</span>
                </span>
              </div>

              <h4 className="section-heading">Saved Checks</h4>
              <ChecksTable checks={selectedDetail.checks} />

              <h4 className="section-heading">Saved JSON Summary</h4>
              <pre className="json-viewer">{JSON.stringify(selectedDetail, null, 2)}</pre>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
