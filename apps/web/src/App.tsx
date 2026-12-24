import { useCallback, useEffect, useState } from 'react';
import {
  describeApiError,
  fetchHealth,
  fetchRunById,
  fetchRuns,
  runBackupInspect,
  runDiagnostics,
  runPreflight,
} from './api/client';
import type {
  BackupInspectResponse,
  DiagnosticsResponse,
  HealthResponse,
  OperatorSettings,
  PreflightResponse,
  RestoreDrillResponse,
  RunDetail,
  RunSummary,
} from './api/types';
import { BackupsPanel } from './components/BackupsPanel';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
import {
  ActivityIcon,
  BarChart3Icon,
  BrandMarkIcon,
  ClockIcon,
  HomeIcon,
  ImageIcon,
  LayersIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SettingsIcon,
} from './components/Icons';
import { OverviewPanel, type BatchStepError, type NavSection } from './components/OverviewPanel';
import { BudgetAssistantPanel } from './components/BudgetAssistantPanel';
import { MealieStarterPanel } from './components/MealieStarterPanel';
import { PhotoMigrationPanel } from './components/PhotoMigrationPanel';
import { PreflightPanel } from './components/PreflightPanel';
import { RunsPanel } from './components/RunsPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { StatusPill } from './components/StatusPill';

const STORAGE_KEY = 'homehub-toolkit.target-config.v1';

const VIEW_TITLES: Record<NavSection, string> = {
  overview: 'System overview',
  deployment: 'Deployment',
  backups: 'Backups & Recovery',
  diagnostics: 'Diagnostics',
  runs: 'Run History',
  photos: 'Photo Migration',
  budget: 'Budget Assistant',
  mealie: 'Mealie Starter',
  settings: 'Settings',
};

function loadInitialSettings(): OperatorSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { templateDir: '', dataDir: '', profile: 'hardware', maxAgeHours: '', timeoutMs: '' };
    }
    const parsed = JSON.parse(raw) as Partial<OperatorSettings>;
    return {
      templateDir: typeof parsed.templateDir === 'string' ? parsed.templateDir : '',
      dataDir: typeof parsed.dataDir === 'string' ? parsed.dataDir : '',
      profile: parsed.profile === 'vm' ? 'vm' : 'hardware',
      maxAgeHours: typeof parsed.maxAgeHours === 'string' ? parsed.maxAgeHours : '',
      timeoutMs: typeof parsed.timeoutMs === 'string' ? parsed.timeoutMs : '',
    };
  } catch {
    return { templateDir: '', dataDir: '', profile: 'hardware', maxAgeHours: '', timeoutMs: '' };
  }
}

function buildPageSubtitle(settings: OperatorSettings, health: HealthResponse | null): string {
  const parts: string[] = [];
  const trimmed = settings.templateDir.trim();
  if (trimmed) {
    const segments = trimmed.split('/').filter(Boolean);
    const tail = segments[segments.length - 1] ?? trimmed;
    parts.push(tail);
  }
  parts.push(settings.profile === 'vm' ? 'VM profile' : 'Hardware profile');
  parts.push(`Template ${health?.compatibleTemplateVersion ?? 'v1.2.0'}`);
  parts.push('Local administration');
  return parts.join(' • ');
}

function parsePositiveNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

export function App() {
  const [activeNav, setActiveNav] = useState<NavSection>('overview');
  const [settings, setSettings] = useState<OperatorSettings>(() => loadInitialSettings());

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [healthError, setHealthError] = useState<ReturnType<typeof describeApiError> | null>(null);

  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);
  const [latestPreflight, setLatestPreflight] = useState<RunDetail | null>(null);
  const [latestBackup, setLatestBackup] = useState<RunDetail | null>(null);
  const [latestRestoreDrill, setLatestRestoreDrill] = useState<RunDetail | null>(null);
  const [runsRefreshToken, setRunsRefreshToken] = useState(0);

  const [preflightResult, setPreflightResult] = useState<PreflightResponse | null>(null);
  const [diagnosticsResult, setDiagnosticsResult] = useState<DiagnosticsResponse | null>(null);
  const [backupResult, setBackupResult] = useState<BackupInspectResponse | null>(null);
  const [restoreDrillResult, setRestoreDrillResult] = useState<RestoreDrillResponse | null>(null);

  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<string | null>(null);
  const [batchErrors, setBatchErrors] = useState<BatchStepError[]>([]);

  const handleSettingsChange = useCallback((next: OperatorSettings) => {
    setSettings(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const refreshOverviewData = useCallback(async () => {
    setRunsLoading(true);
    try {
      const { runs: list } = await fetchRuns(50, 0);
      setRuns(list);

      const preflightSummary = list.find((r) => r.kind === 'preflight') ?? null;
      const backupSummary = list.find((r) => r.kind === 'backup_inspect') ?? null;
      const restoreSummary = list.find((r) => r.kind === 'restore_drill') ?? null;

      const [preflightDetail, backupDetail, restoreDetail] = await Promise.all([
        preflightSummary ? fetchRunById(preflightSummary.id).catch(() => null) : Promise.resolve(null),
        backupSummary ? fetchRunById(backupSummary.id).catch(() => null) : Promise.resolve(null),
        restoreSummary ? fetchRunById(restoreSummary.id).catch(() => null) : Promise.resolve(null),
      ]);
      setLatestPreflight(preflightDetail);
      setLatestBackup(backupDetail);
      setLatestRestoreDrill(restoreDetail);
    } catch {
      // Health banner handles unreachable state cleanly
    } finally {
      setRunsLoading(false);
    }
  }, []);

  const refreshHealth = useCallback(async () => {
    setHealthLoading(true);
    setHealthError(null);
    try {
      const data = await fetchHealth();
      setHealth(data);
    } catch (err) {
      setHealth(null);
      setHealthError(describeApiError(err));
    } finally {
      setHealthLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshHealth();
    void refreshOverviewData();
  }, [refreshHealth, refreshOverviewData]);

  const handleRunCompleted = useCallback(() => {
    void refreshHealth();
    void refreshOverviewData();
    setRunsRefreshToken((n) => n + 1);
  }, [refreshHealth, refreshOverviewData]);

  const handleRunAllChecks = useCallback(async () => {
    if (!settings.templateDir.trim() || batchRunning || health?.diagnosticsRunning) {
      return;
    }

    setBatchRunning(true);
    setBatchErrors([]);
    const errors: BatchStepError[] = [];

    const timeoutMs = parsePositiveNumber(settings.timeoutMs);
    const maxAgeHours = parsePositiveNumber(settings.maxAgeHours);

    try {
      setBatchProgress('Checking 1/3: Deployment…');
      try {
        const res = await runPreflight({
          templateDir: settings.templateDir,
          dataDir: settings.dataDir,
          profile: settings.profile,
        });
        setPreflightResult(res);
      } catch (err) {
        const info = describeApiError(err);
        errors.push({
          step: 'Deployment preflight',
          errorCode: info.errorCode,
          detail: info.detail,
        });
      }

      setBatchProgress('Checking 2/3: Diagnostics…');
      try {
        const res = await runDiagnostics({
          templateDir: settings.templateDir,
          profile: settings.profile,
          ...(timeoutMs !== undefined ? { timeoutMs: Math.round(timeoutMs) } : {}),
        });
        setDiagnosticsResult(res);
      } catch (err) {
        const info = describeApiError(err);
        errors.push({
          step: 'Diagnostics',
          errorCode: info.errorCode,
          detail: info.detail,
        });
      }

      setBatchProgress('Checking 3/3: Backups…');
      try {
        const res = await runBackupInspect({
          templateDir: settings.templateDir,
          dataDir: settings.dataDir,
          ...(maxAgeHours !== undefined ? { maxAgeHours } : {}),
        });
        setBackupResult(res);
      } catch (err) {
        const info = describeApiError(err);
        errors.push({
          step: 'Backup integrity',
          errorCode: info.errorCode,
          detail: info.detail,
        });
      }

      setBatchErrors(errors);
    } finally {
      setBatchProgress(null);
      setBatchRunning(false);
      await Promise.all([refreshHealth(), refreshOverviewData()]);
      setRunsRefreshToken((n) => n + 1);
    }
  }, [
    batchRunning,
    health?.diagnosticsRunning,
    refreshHealth,
    refreshOverviewData,
    settings.dataDir,
    settings.maxAgeHours,
    settings.profile,
    settings.templateDir,
    settings.timeoutMs,
  ]);

  const serverOnline = health !== null && health.ok;
  const apiStatusTooltip = `Local toolkit API on ${
    health ? `${health.bindHost}:4310` : '127.0.0.1:4310'
  } — does not guarantee deployment readiness`;

  return (
    <div className="ops-layout">
      <aside className="sidebar" aria-label="Operator Navigation">
        <div className="sidebar-brand">
          <BrandMarkIcon size={34} className="brand-mark" />
          <div className="brand-title">
            <span>HomeKeep</span>
            <span className="brand-subtitle">Toolkit</span>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Primary Views">
          <button
            type="button"
            className={`nav-item ${activeNav === 'overview' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('overview')}
          >
            <span className="nav-icon">
              <HomeIcon size={18} />
            </span>
            <span>Overview</span>
          </button>

          <button
            type="button"
            className={`nav-item ${activeNav === 'deployment' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('deployment')}
          >
            <span className="nav-icon">
              <LayersIcon size={18} />
            </span>
            <span>Deployment</span>
          </button>

          <button
            type="button"
            className={`nav-item ${activeNav === 'backups' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('backups')}
          >
            <span className="nav-icon">
              <RotateCcwIcon size={18} />
            </span>
            <span>Backups &amp; Recovery</span>
          </button>

          <button
            type="button"
            className={`nav-item ${activeNav === 'diagnostics' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('diagnostics')}
          >
            <span className="nav-icon">
              <ActivityIcon size={18} />
            </span>
            <span>Diagnostics</span>
          </button>

          <button
            type="button"
            className={`nav-item ${activeNav === 'runs' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('runs')}
          >
            <span className="nav-icon">
              <ClockIcon size={18} />
            </span>
            <span>Run History</span>
          </button>

          <button
            type="button"
            className={`nav-item ${activeNav === 'photos' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('photos')}
          >
            <span className="nav-icon">
              <ImageIcon size={18} />
            </span>
            <span>Photo Migration</span>
          </button>

          <button
            type="button"
            className={`nav-item ${activeNav === 'budget' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('budget')}
          >
            <span className="nav-icon">
              <BarChart3Icon size={18} />
            </span>
            <span>Budget Assistant</span>
          </button>

          <button
            type="button"
            className={`nav-item ${activeNav === 'mealie' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('mealie')}
          >
            <span className="nav-icon">
              <LayersIcon size={18} />
            </span>
            <span>Mealie Starter</span>
          </button>

          <button
            type="button"
            className={`nav-item ${activeNav === 'settings' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('settings')}
          >
            <span className="nav-icon">
              <SettingsIcon size={18} />
            </span>
            <span>Settings</span>
          </button>
        </nav>

        <div className="sidebar-tagline">
          Pacific Northwest • Built to Keep
        </div>
      </aside>

      <div className="main-column">
        <header className="top-header">
          <div className="top-header-titles">
            <h1 className="page-title">{VIEW_TITLES[activeNav]}</h1>
            <div className="page-subtitle">{buildPageSubtitle(settings, health)}</div>
          </div>

          <div className="header-meta">
            {health?.diagnosticsRunning ? (
              <StatusPill status="warn" label="Diagnostics locked" />
            ) : null}

            {health?.restoreDrillRunning ? (
              <StatusPill status="warn" label="Recovery drill locked" />
            ) : null}

            {health?.photoMigrationRunning ? (
              <StatusPill status="warn" label="Photo migration locked" />
            ) : null}

            <span className="header-version">{health ? `v${health.version}` : 'v0.2.0'}</span>

            {healthLoading && !health ? (
              <StatusPill status="neutral" label="Checking..." icon="dot" title={apiStatusTooltip} />
            ) : serverOnline ? (
              <StatusPill status="pass" label="Online" icon="dot" title={apiStatusTooltip} />
            ) : (
              <StatusPill status="fail" label="Offline" icon="dot" title={apiStatusTooltip} />
            )}

            <button
              className="icon-btn"
              type="button"
              title="Refresh"
              aria-label="Refresh"
              onClick={() => {
                void refreshHealth();
                void refreshOverviewData();
              }}
              disabled={healthLoading || batchRunning}
            >
              <RefreshCwIcon size={15} className={healthLoading ? 'spin' : undefined} />
            </button>
          </div>
        </header>

        <main className="content-container">
          {healthError ? (
            <div className="banner banner-fail" role="alert">
              <div className="banner-header">
                <span className="banner-title">{healthError.title}</span>
                <StatusPill status="fail" label={healthError.errorCode} icon="none" />
              </div>
              <div className="banner-body">
                {healthError.detail} Make sure <code>apps/server</code> is running on{' '}
                <code>http://127.0.0.1:4310</code>.
              </div>
            </div>
          ) : null}

          {activeNav === 'overview' ? (
            <OverviewPanel
              settings={settings}
              serverOnline={serverOnline}
              serverDiagnosticsRunning={Boolean(health?.diagnosticsRunning)}
              runs={runs}
              runsLoading={runsLoading}
              latestPreflight={latestPreflight}
              latestBackup={latestBackup}
              latestRestoreDrill={latestRestoreDrill}
              batchRunning={batchRunning}
              batchProgress={batchProgress}
              batchErrors={batchErrors}
              onClearBatchErrors={() => setBatchErrors([])}
              onRunAllChecks={() => void handleRunAllChecks()}
              onNavigate={setActiveNav}
            />
          ) : null}

          {activeNav === 'deployment' ? (
            <PreflightPanel
              settings={settings}
              result={preflightResult}
              onResult={setPreflightResult}
              latestSavedRun={latestPreflight}
              onOpenSettings={() => setActiveNav('settings')}
              onRunCompleted={handleRunCompleted}
            />
          ) : null}

          {activeNav === 'backups' ? (
            <BackupsPanel
              settings={settings}
              result={backupResult}
              onResult={setBackupResult}
              restoreDrillResult={restoreDrillResult}
              onRestoreDrillResult={setRestoreDrillResult}
              latestSavedRestoreDrill={latestRestoreDrill}
              serverRestoreDrillRunning={Boolean(health?.restoreDrillRunning)}
              onOpenSettings={() => setActiveNav('settings')}
              onRunCompleted={handleRunCompleted}
            />
          ) : null}

          {activeNav === 'diagnostics' ? (
            <DiagnosticsPanel
              settings={settings}
              result={diagnosticsResult}
              onResult={setDiagnosticsResult}
              serverDiagnosticsRunning={Boolean(health?.diagnosticsRunning)}
              onOpenSettings={() => setActiveNav('settings')}
              onRunCompleted={handleRunCompleted}
            />
          ) : null}

          {activeNav === 'runs' ? <RunsPanel refreshToken={runsRefreshToken} /> : null}

          {activeNav === 'photos' ? (
            <PhotoMigrationPanel
              serverPhotoRunning={Boolean(health?.photoMigrationRunning)}
              onRunCompleted={handleRunCompleted}
            />
          ) : null}

          {activeNav === 'budget' ? (
            <BudgetAssistantPanel onRunCompleted={handleRunCompleted} />
          ) : null}

          {activeNav === 'mealie' ? <MealieStarterPanel /> : null}

          {activeNav === 'settings' ? (
            <SettingsPanel
              settings={settings}
              onChange={handleSettingsChange}
              health={health}
            />
          ) : null}
        </main>
      </div>
    </div>
  );
}
