import { useCallback, useEffect, useState } from 'react';
import { describeApiError, fetchHealth, fetchRunById, fetchRuns } from './api/client';
import type { HealthResponse, OperatorSettings, RunDetail, RunSummary } from './api/types';
import { BackupsPanel } from './components/BackupsPanel';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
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
  return `${tail} · Local administration`;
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
          <div className="brand-name">HomeHub Toolkit</div>
          <div className="brand-sub">Local operator console</div>
        </div>

        <nav className="nav-section" aria-label="Primary Views">
          <div className="nav-section-label">Operations</div>
          <button
            type="button"
            className={`nav-item ${activeNav === 'overview' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('overview')}
          >
            <span>Overview</span>
          </button>
          <button
            type="button"
            className={`nav-item ${activeNav === 'deployment' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('deployment')}
          >
            <span>Deployment</span>
          </button>
          <button
            type="button"
            className={`nav-item ${activeNav === 'backups' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('backups')}
          >
            <span>Backups &amp; Recovery</span>
          </button>
          <button
            type="button"
            className={`nav-item ${activeNav === 'diagnostics' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('diagnostics')}
          >
            <span>Diagnostics</span>
          </button>
          <button
            type="button"
            className={`nav-item ${activeNav === 'runs' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('runs')}
          >
            <span>Run History</span>
          </button>
          <button
            type="button"
            className={`nav-item ${activeNav === 'settings' ? 'nav-item-active' : ''}`}
            onClick={() => setActiveNav('settings')}
          >
            <span>Settings</span>
          </button>
        </nav>

        <div className="nav-section" aria-label="Planned Workflow Tools">
          <div className="nav-section-label">Workflow tools</div>
          <div className="nav-item-disabled" aria-disabled="true">
            <span>Photo Migration</span>
            <span className="pill pill-skip">Coming later</span>
          </div>
          <div className="nav-item-disabled" aria-disabled="true">
            <span>Budget Assistant</span>
            <span className="pill pill-skip">Coming later</span>
          </div>
        </div>

        <div className="sidebar-footer">
          <div className="muted">Loopback API bind</div>
          <div className="mono">{health ? `${health.bindHost}:4310` : '127.0.0.1:4310'}</div>
          <div className="muted" style={{ marginTop: '4px' }}>
            Pinned template
          </div>
          <div className="mono">
            {health ? `${health.compatibleTemplateVersion} / 37a5007` : 'v1.1.1 / 37a5007'}
          </div>
        </div>
      </aside>

      <div className="main-column">
        <header className="top-header">
          <div className="top-header-titles">
            <h1 className="page-title">{VIEW_TITLES[activeNav]}</h1>
            <div className="page-subtitle">{getTargetLabel(settings.templateDir)}</div>
          </div>

          <div className="header-meta">
            {health?.diagnosticsRunning ? (
              <StatusPill status="warn" label="Diagnostics Locked" />
            ) : null}

            <span className="meta-chip">
              <strong className="mono">{health ? `v${health.version}` : 'v0.1.3'}</strong>
            </span>

            {healthLoading && !health ? (
              <StatusPill status="neutral" label="Checking..." />
            ) : serverOnline ? (
              <StatusPill status="pass" label="Online" />
            ) : (
              <StatusPill status="fail" label="Offline" />
            )}

            <button
              className="btn btn-secondary btn-sm"
              type="button"
              onClick={() => {
                void refreshHealth();
                void refreshOverviewData();
              }}
              disabled={healthLoading}
            >
              {healthLoading ? 'Checking...' : 'Refresh'}
            </button>
          </div>
        </header>

        <main className="content-container">
          {healthError ? (
            <div className="banner banner-fail" role="alert">
              <div className="banner-header">
                <span className="banner-title">{healthError.title}</span>
                <span className="pill pill-fail">{healthError.errorCode}</span>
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
