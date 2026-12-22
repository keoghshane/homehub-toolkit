import { useState } from 'react';
import { describeApiError, fetchRunById } from '../api/client';
import type { OperatorSettings, RunDetail, RunSummary } from '../api/types';
import { formatCompactLocalTime } from '../utils/format';
import { ChecksTable } from './ChecksTable';
import {
  ActivityIcon,
  BarChart3Icon,
  ClipboardCheckIcon,
  CloudUploadIcon,
  DatabaseIcon,
  GlobeIcon,
  HardDriveIcon,
  ImageIcon,
  LayoutGridIcon,
  MonitorIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
} from './Icons';
import { StatusPill, type PillVariant } from './StatusPill';

export type NavSection =
  | 'overview'
  | 'deployment'
  | 'backups'
  | 'diagnostics'
  | 'runs'
  | 'photos'
  | 'budget'
  | 'mealie'
  | 'settings';

export interface BatchStepError {
  step: string;
  errorCode: string;
  detail: string;
}

const MS_PER_HOUR = 3_600_000;
const DEFAULT_DIAG_PREFLIGHT_STALE_HOURS = 24;
const DEFAULT_BACKUP_STALE_HOURS = 36;

function parseRunTimestampMs(run: RunSummary): number | null {
  const raw = run.finishedAt || run.startedAt;
  const ts = Date.parse(raw);
  return Number.isNaN(ts) ? null : ts;
}

function getBackupStaleThresholdHours(maxAgeHoursRaw: string): number {
  const trimmed = maxAgeHoursRaw.trim();
  if (!trimmed) {
    return DEFAULT_BACKUP_STALE_HOURS;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) && num > 0 ? num : DEFAULT_BACKUP_STALE_HOURS;
}

function getRecentCheckMeta(run: RunSummary): {
  title: string;
  subtitle: string;
} {
  switch (run.kind) {
    case 'diagnostics': {
      const parts: string[] = [];
      if (run.containers != null) {
        parts.push(`${run.containers.running}/${run.containers.total} services`);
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
        title: 'Database backup integrity',
        subtitle: 'Archive freshness and gzip integrity',
      };
    case 'restore_drill':
      return {
        title: 'Recovery test',
        subtitle: 'Ephemeral SQL restore drill',
      };
    case 'photo_migration':
      return {
        title: 'Photo migration',
        subtitle: 'Library scan or copy with SHA-256 parity check',
      };
    case 'budget_check':
      return {
        title: 'Budget check',
        subtitle: 'Offline CSV statement analysis and reconciliation',
      };
    case 'budget_intel':
      return {
        title: 'Budget intelligence',
        subtitle: 'SimpleFIN duplicate scan, rule suggestions & go-forward budget',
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
    case 'restore_drill':
      return <RotateCcwIcon size={17} />;
    case 'photo_migration':
      return <ImageIcon size={17} />;
    case 'budget_check':
      return <BarChart3Icon size={17} />;
    case 'budget_intel':
      return <BarChart3Icon size={17} />;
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
  let passedCount = 0;
  for (const t of targets) {
    const targetChecks = detail.checks.filter((c) => c.check.startsWith(`backup.${t}.`));
    const hasIntegrityPass = targetChecks.some(
      (c) => c.check === `backup.${t}.integrity` && c.status === 'pass',
    );
    const anyFailed = targetChecks.some((c) => c.status === 'fail');
    if (hasIntegrityPass && !anyFailed) {
      passedCount += 1;
    }
  }
  return {
    value: `${passedCount}/${targets.length} passed`,
    tone: passedCount === targets.length && detail.status === 'pass' ? 'pass' : 'fail',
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
  settings,
  serverOnline,
  serverDiagnosticsRunning,
  runs,
  runsLoading,
  latestPreflight,
  latestBackup,
  latestRestoreDrill,
  batchRunning,
  batchProgress,
  batchErrors,
  onClearBatchErrors,
  onRunAllChecks,
  onNavigate,
}: {
  settings: OperatorSettings;
  serverOnline: boolean;
  serverDiagnosticsRunning: boolean;
  runs: RunSummary[];
  runsLoading: boolean;
  latestPreflight: RunDetail | null;
  latestBackup: RunDetail | null;
  latestRestoreDrill: RunDetail | null;
  batchRunning: boolean;
  batchProgress: string | null;
  batchErrors: BatchStepError[];
  onClearBatchErrors: () => void;
  onRunAllChecks: () => void;
  onNavigate: (section: NavSection) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<RunDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<ReturnType<typeof describeApiError> | null>(null);

  const latestPreflightSummary = runs.find((r) => r.kind === 'preflight') ?? null;
  const latestDiag = runs.find((r) => r.kind === 'diagnostics') ?? null;
  const latestBackupSummary = runs.find((r) => r.kind === 'backup_inspect') ?? null;
  const latestRestoreSummary = runs.find((r) => r.kind === 'restore_drill') ?? null;

  // Services KPI
  const servicesKpiValue =
    latestDiag?.containers != null
      ? `${latestDiag.containers.running}/${latestDiag.containers.total} running`
      : '—';
  const servicesKpiTone: 'muted' | 'pass' | 'warn' | 'fail' =
    latestDiag?.containers == null
      ? 'muted'
      : latestDiag.containers.running === latestDiag.containers.total && latestDiag.containers.total > 0
        ? 'pass'
        : latestDiag.containers.running === 0
          ? 'fail'
          : 'warn';

  // System storage KPI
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

  // Backup integrity & Deployment KPIs
  const backupKpi = computeBackupKpi(latestBackup);
  const preflightKpi = computePreflightKpi(latestPreflight);

  // Derived Readiness pill
  const anyLatestFailedOrWarn =
    preflightKpi.placeholderCount > 0 ||
    [latestPreflightSummary, latestDiag, latestBackupSummary, latestRestoreSummary].some(
      (r) => r !== null && (r.status === 'fail' || r.status === 'warn'),
    );

  const missingRunnableChecks: string[] = [];
  if (!latestPreflightSummary) missingRunnableChecks.push('Deployment');
  if (!latestDiag) missingRunnableChecks.push('Diagnostics');
  if (!latestBackupSummary) missingRunnableChecks.push('Backup integrity');

  const overallReadiness: { status: PillVariant; label: string; title: string } = anyLatestFailedOrWarn
    ? {
        status: 'warn',
        label: 'Needs attention',
        title: 'Placeholders require review or one or more latest checks failed or warned.',
      }
    : missingRunnableChecks.length > 0
      ? {
          status: 'neutral',
          label: 'Incomplete',
          title: `Missing checks: ${missingRunnableChecks.join(', ')}. Offsite backup and recovery drill are not configured yet.`,
        }
      : {
          status: 'pass',
          label: 'Ready',
          title: 'All runnable checks passed with zero placeholders. Offsite backup and recovery drill are not configured.',
        };

  // Last checked timestamp & Stale indicator
  const nowMs = Date.now();
  let newestRunMs: number | null = null;
  let newestRunIso: string | null = null;
  for (const run of runs) {
    const raw = run.finishedAt || run.startedAt;
    const ms = Date.parse(raw);
    if (!Number.isNaN(ms) && (newestRunMs === null || ms > newestRunMs)) {
      newestRunMs = ms;
      newestRunIso = raw;
    }
  }

  const backupThresholdHours = getBackupStaleThresholdHours(settings.maxAgeHours);
  const staleReasons: string[] = [];
  if (latestDiag) {
    const ts = parseRunTimestampMs(latestDiag);
    if (ts !== null && nowMs - ts > DEFAULT_DIAG_PREFLIGHT_STALE_HOURS * MS_PER_HOUR) {
      staleReasons.push('Diagnostics (> 24h old)');
    }
  }
  if (latestPreflightSummary) {
    const ts = parseRunTimestampMs(latestPreflightSummary);
    if (ts !== null && nowMs - ts > DEFAULT_DIAG_PREFLIGHT_STALE_HOURS * MS_PER_HOUR) {
      staleReasons.push('Deployment preflight (> 24h old)');
    }
  }
  if (latestBackupSummary) {
    const ts = parseRunTimestampMs(latestBackupSummary);
    if (ts !== null && nowMs - ts > backupThresholdHours * MS_PER_HOUR) {
      staleReasons.push(`Backup integrity (> ${backupThresholdHours}h old)`);
    }
  }

  const hasTemplate = settings.templateDir.trim().length > 0;
  const runAllDisabled = !hasTemplate || !serverOnline || batchRunning || serverDiagnosticsRunning;
  const runAllTooltip = !hasTemplate
    ? 'Configure Template Path in Settings before running checks'
    : !serverOnline
      ? 'Local toolkit API is offline on 127.0.0.1:4310'
      : serverDiagnosticsRunning && !batchRunning
        ? 'Diagnostics lock is active'
        : 'Run Deployment, Diagnostics, and Backup integrity checks sequentially';

  // Deployment readiness rows
  const domainRow = deriveReadinessRow(latestPreflight, (name) => name.startsWith('env.derived.'));

  const envBaseRow = deriveReadinessRow(
    latestPreflight,
    (name) =>
      name === 'env.file' ||
      name === 'env.syntax' ||
      name.startsWith('env.duplicate') ||
      name.startsWith('env.required') ||
      name.startsWith('env.feature'),
  );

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
      : envBaseRow.status === 'neutral'
        ? {
            status: 'neutral',
            label: 'Not checked',
            desc: 'Checks required keys and placeholder settings in .env.',
          }
        : envBaseRow.status === 'fail'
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

  const vmComposeCheck = latestPreflight?.checks.find((c) => c.check === 'profile.compose_vm');
  const vmProfileRow: { status: PillVariant; label: string; desc: string } = !latestPreflight
    ? {
        status: 'neutral',
        label: 'Not checked',
        desc: 'Virtual machine compose overlay and SMART posture.',
      }
    : latestPreflight.profile === 'vm'
      ? !vmComposeCheck
        ? {
            status: 'neutral',
            label: 'Not checked',
            desc: 'Virtual machine compose overlay and SMART posture.',
          }
        : vmComposeCheck.status === 'pass'
          ? {
              status: 'pass',
              label: 'Pass',
              desc: 'Virtual machine compose overlay checked.',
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

  // Data protection rows (plain-English on Overview; zero L1/L2 jargon)
  const dbDumpChecks = latestBackup
    ? latestBackup.checks.filter(
        (c) =>
          c.check === 'backup.db_dumps_dir' ||
          c.check.startsWith('backup.immich.') ||
          c.check.startsWith('backup.paperless.'),
      )
    : [];
  const dbBackupRow: { status: PillVariant; label: string } = !latestBackupSummary
    ? { status: 'neutral', label: 'Not checked' }
    : dbDumpChecks.length > 0
      ? dbDumpChecks.some((c) => c.status === 'fail' || c.status === 'warn')
        ? { status: 'warn', label: 'Needs attention' }
        : { status: 'pass', label: 'Passed' }
      : latestBackupSummary.status === 'pass'
        ? { status: 'pass', label: 'Passed' }
        : { status: 'warn', label: 'Needs attention' };

  const localRepoCheck = latestBackup?.checks.find((c) => c.check === 'backup.local.repo');
  const localSnapCheck = latestBackup?.checks.find((c) => c.check === 'backup.local.snapshots');
  const localBackupRow: { status: PillVariant; label: string; desc: string } = !latestBackup
    ? {
        status: 'neutral',
        label: 'Not checked',
        desc: 'Application files and media backup coverage.',
      }
    : !localRepoCheck
      ? {
          status: 'neutral',
          label: 'Not checked',
          desc: 'Application files and media backup coverage.',
        }
      : localRepoCheck.status === 'skip'
        ? {
            status: 'neutral',
            label: 'Not configured',
            desc: 'No local restic backup repository detected.',
          }
        : localRepoCheck.status === 'fail' || localSnapCheck?.status === 'fail'
          ? {
              status: 'warn',
              label: 'Needs attention',
              desc:
                localSnapCheck?.errorCode === 'BACKUP_STALE'
                  ? 'Latest local backup snapshot is older than threshold.'
                  : localSnapCheck?.errorCode === 'LOCAL_BACKUP_NO_SNAPSHOTS'
                    ? 'Local backup repository has no snapshots yet.'
                    : 'Local backup repository could not be read.',
            }
          : {
              status: 'pass',
              label: 'Passed',
              desc: 'Local restic repository has recent snapshots (metadata only).',
            };

  const offsiteCheck = latestBackup?.checks.find((c) => c.check === 'backup.offsite.config');
  const offsiteBackupRow: { status: PillVariant; label: string; desc: string } = !offsiteCheck
    ? {
        status: 'neutral',
        label: 'Not configured',
        desc: 'A secondary copy stored off this server.',
      }
    : offsiteCheck.status === 'pass'
      ? {
          status: 'pass',
          label: 'Configured',
          desc: 'Offsite repository and schedule configured (remote not probed).',
        }
      : offsiteCheck.status === 'warn'
        ? {
            status: 'warn',
            label: 'No schedule',
            desc: 'Offsite repository found without an active backup schedule.',
          }
        : offsiteCheck.status === 'fail'
          ? {
              status: 'warn',
              label: 'Needs attention',
              desc: 'Backrest configuration could not be read or parsed.',
            }
          : {
              status: 'neutral',
              label: 'Not configured',
              desc: 'A secondary copy stored off this server.',
            };

  const recoveryTestRow: { status: PillVariant; label: string; desc: string } = !latestRestoreDrill
    ? {
        status: 'neutral',
        label: 'Not performed',
        desc: 'Actual restore drill to confirm recovery works.',
      }
    : latestRestoreDrill.status === 'pass'
      ? {
          status: 'pass',
          label: 'SQL restored',
          desc: 'Ephemeral SQL restore drill passed (not a full app boot test).',
        }
      : {
          status: 'warn',
          label: 'Needs attention',
          desc: 'Latest ephemeral SQL restore drill did not pass.',
        };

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
      {/* Actionable Overview Bar */}
      <section className="overview-action-bar" aria-label="Overview Status and Actions">
        <div className="action-bar-left">
          <div className="action-bar-group">
            <span className="action-bar-label">Readiness</span>
            <StatusPill
              status={overallReadiness.status}
              label={overallReadiness.label}
              title={overallReadiness.title}
            />
          </div>

          <span className="action-bar-divider" aria-hidden="true" />

          <div className="action-bar-group">
            <span className="action-bar-time">
              Last checked:{' '}
              <strong className="tabular-nums" title={newestRunIso ?? undefined}>
                {newestRunIso ? formatCompactLocalTime(newestRunIso) : 'Never'}
              </strong>
            </span>
            {staleReasons.length > 0 ? (
              <StatusPill
                status="warn"
                label="Stale"
                title={`Stale checks: ${staleReasons.join(', ')}`}
              />
            ) : null}
          </div>
        </div>

        <div className="action-bar-right">
          {!hasTemplate ? (
            <button
              type="button"
              className="quiet-link"
              onClick={() => onNavigate('settings')}
            >
              Configure in Settings →
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-sm"
            onClick={onRunAllChecks}
            disabled={runAllDisabled}
            title={runAllTooltip}
          >
            {batchRunning ? (
              <>
                <RefreshCwIcon size={14} className="spin" />
                <span>{batchProgress ?? 'Running checks…'}</span>
              </>
            ) : (
              <>
                <PlayIcon size={14} />
                <span>Run all checks</span>
              </>
            )}
          </button>
        </div>
      </section>

      {batchErrors.length > 0 ? (
        <div className="banner banner-warn" role="alert">
          <div className="banner-header">
            <span className="banner-title">
              Some checks failed to complete during Run all checks
            </span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClearBatchErrors}>
              Dismiss
            </button>
          </div>
          <div className="banner-body">
            {batchErrors.map((err) => (
              <div key={err.step}>
                <strong>{err.step}</strong> ({err.errorCode}): {err.detail}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Top KPI Row */}
      <section className="kpi-grid" aria-label="System KPIs">
        <button
          type="button"
          className="kpi-card"
          onClick={() => onNavigate('diagnostics')}
          title={
            latestDiag
              ? 'Open Diagnostics'
              : 'Run Diagnostics to inspect running services'
          }
        >
          <span className="kpi-icon">
            <LayoutGridIcon size={22} />
          </span>
          <span className="kpi-body">
            <span className="kpi-label">Services</span>
            <span className={`kpi-value kpi-value-${servicesKpiTone}`}>{servicesKpiValue}</span>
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
            <span className="kpi-label">System storage</span>
            <span className={`kpi-value kpi-value-${storageKpiTone}`}>{storageKpiValue}</span>
          </span>
        </button>

        <button
          type="button"
          className="kpi-card"
          onClick={() => onNavigate('backups')}
          title="SQL database dump archive checks only (not a restore test). Click to open Backups & Recovery."
        >
          <span
            className={`kpi-icon ${
              backupKpi.tone === 'fail' ? 'kpi-icon-fail' : 'kpi-icon-green'
            }`}
          >
            <ShieldCheckIcon size={22} />
          </span>
          <span className="kpi-body">
            <span className="kpi-label">Backup integrity</span>
            <span className={`kpi-value kpi-value-${backupKpi.tone}`}>{backupKpi.value}</span>
            <span className="kpi-micro">SQL dumps only</span>
          </span>
        </button>

        <button
          type="button"
          className={`kpi-card ${preflightKpi.amberCard ? 'kpi-card-amber' : ''}`}
          onClick={() => onNavigate('deployment')}
          title={
            latestPreflight
              ? 'Open Deployment to inspect preflight checks and warnings'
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
            <span className="kpi-label">Deployment</span>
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
                  <div className="status-row-title">Database backup integrity</div>
                  <div className="status-row-desc">
                    Archive freshness and gzip integrity (not a restore test).
                  </div>
                </div>
              </div>
              <StatusPill status={dbBackupRow.status} label={dbBackupRow.label} />
            </div>

            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <HardDriveIcon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Local data backup</div>
                  <div className="status-row-desc">{localBackupRow.desc}</div>
                </div>
              </div>
              <StatusPill status={localBackupRow.status} label={localBackupRow.label} />
            </div>

            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <CloudUploadIcon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Encrypted offsite backup</div>
                  <div className="status-row-desc">{offsiteBackupRow.desc}</div>
                </div>
              </div>
              <StatusPill status={offsiteBackupRow.status} label={offsiteBackupRow.label} />
            </div>

            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <RotateCcwIcon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Recovery test</div>
                  <div className="status-row-desc">{recoveryTestRow.desc}</div>
                </div>
              </div>
              <StatusPill status={recoveryTestRow.status} label={recoveryTestRow.label} />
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
              No runs recorded yet. Click <strong>Run all checks</strong> or open Deployment, Diagnostics, or Backups &amp; Recovery.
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
                    Privately scan and copy photo libraries, preserve originals and check transfer integrity.
                  </div>
                </div>
              </div>
              <button type="button" className="quiet-link" onClick={() => onNavigate('photos')}>
                Open →
              </button>
            </div>

            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <BarChart3Icon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Budget assistant</div>
                  <div className="status-row-desc">
                    Reconcile ledgers, flag SimpleFIN overlap duplicates, suggest rules and project monthly budgets.
                  </div>
                </div>
              </div>
              <button type="button" className="quiet-link" onClick={() => onNavigate('budget')}>
                Open →
              </button>
            </div>

            <div className="status-row">
              <div className="status-row-main">
                <span className="status-row-icon">
                  <ClipboardCheckIcon size={18} />
                </span>
                <div>
                  <div className="status-row-title">Mealie starter pack</div>
                  <div className="status-row-desc">
                    Preview a 7-day dinner plan with aisle-grouped shopping list and optional Mealie API preload.
                  </div>
                </div>
              </div>
              <button type="button" className="quiet-link" onClick={() => onNavigate('mealie')}>
                Open →
              </button>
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
                    Saved archive checks validate presence, freshness, gzip integrity, and read-only backup coverage metadata only. Run Recovery test for Level 3 ephemeral SQL restore validation.
                  </div>
                </div>
              ) : null}

              {selectedDetail.kind === 'restore_drill' ? (
                <div className="banner banner-warn">
                  <div className="banner-header">
                    <span className="banner-title">
                      Level 3 Ephemeral SQL Restore Drill Only (Not Full App Recovery)
                    </span>
                    <StatusPill status="scope" label="L3_EPHEMERAL_SQL_RESTORE" />
                  </div>
                  <div className="banner-body">
                    Validates restoring database dumps into isolated, network-free tmpfs PostgreSQL containers; booting live application containers (Level 4) is future work.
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
                    Services{' '}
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
