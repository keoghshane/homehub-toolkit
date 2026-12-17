import { useCallback, useEffect, useState } from 'react';
import { describeApiError, fetchHealth, fetchRunById, fetchRuns } from './api/client';
import type { HealthResponse, OperatorSettings, RunDetail, RunSummary } from './api/types';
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
import { OverviewPanel, type NavSection } from './components/OverviewPanel';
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

function getTargetLabel(templateDir: string): string {
  const trimmed = templateDir.trim();
  if (!trimmed) {
    return 'Local administration';
  }
  const parts = trimmed.split('/').filter(Boolean);
  const tail = parts[parts.length - 1] ?? trimmed;
  return `${tail} • Local administration`;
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
  const [runsRefreshToken, setRunsRefreshToken] = useState(0);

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

      const [preflightDetail, backupDetail] = await Promise.all([
        preflightSummary ? fetchRunById(preflightSummary.id).catch(() => null) : Promise.resolve(null),
        backupSummary ? fetchRunById(backupSummary.id).catch(() => null) : Promise.resolve(null),
      ]);
      setLatestPreflight(preflightDetail);
      setLatestBackup(backupDetail);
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

  const serverOnline = health !== null && health.ok;

  return (
    <div className="ops-layout">
      <aside className="sidebar" aria-label="Operator Navigation">
        <div className="sidebar-brand">
          <BrandMarkIcon size={30} className="brand-mark" />
          <div className="brand-title">
            <span>HomeHub</span>
            <span>Toolkit</span>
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

          <div className="nav-item-disabled" aria-disabled="true" title="Coming later">
            <span className="nav-icon">
              <ImageIcon size={18} />
            </span>
            <span>Photo Migration</span>
          </div>

          <div className="nav-item-disabled" aria-disabled="true" title="Coming later">
            <span className="nav-icon">
              <BarChart3Icon size={18} />
            </span>
            <span>Budget Assistant</span>
          </div>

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
      </aside>

      <div className="main-column">
        <header className="top-header">
          <div className="top-header-titles">
            <h1 className="page-title">{VIEW_TITLES[activeNav]}</h1>
            <div className="page-subtitle">{getTargetLabel(settings.templateDir)}</div>
          </div>

          <div className="header-meta">
            {health?.diagnosticsRunning ? (
              <StatusPill status="warn" label="Diagnostics locked" />
            ) : null}

            <span className="header-version">{health ? `v${health.version}` : 'v0.1.3'}</span>

            {healthLoading && !health ? (
              <StatusPill status="neutral" label="Checking..." icon="dot" />
            ) : serverOnline ? (
              <StatusPill status="pass" label="Online" icon="dot" />
            ) : (
              <StatusPill status="fail" label="Offline" icon="dot" />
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
              disabled={healthLoading}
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
              runs={runs}
              runsLoading={runsLoading}
              latestPreflight={latestPreflight}
              latestBackup={latestBackup}
              onNavigate={setActiveNav}
            />
          ) : null}

          {activeNav === 'deployment' ? (
            <PreflightPanel
              settings={settings}
              onOpenSettings={() => setActiveNav('settings')}
              onRunCompleted={handleRunCompleted}
            />
          ) : null}

          {activeNav === 'backups' ? (
            <BackupsPanel
              settings={settings}
              onOpenSettings={() => setActiveNav('settings')}
              onRunCompleted={handleRunCompleted}
            />
          ) : null}

          {activeNav === 'diagnostics' ? (
            <DiagnosticsPanel
              settings={settings}
              serverDiagnosticsRunning={Boolean(health?.diagnosticsRunning)}
              onOpenSettings={() => setActiveNav('settings')}
              onRunCompleted={handleRunCompleted}
            />
          ) : null}

          {activeNav === 'runs' ? <RunsPanel refreshToken={runsRefreshToken} /> : null}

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
