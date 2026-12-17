import { useCallback, useEffect, useState } from 'react';
import { describeApiError, fetchHealth } from './api/client';
import type { HealthResponse } from './api/types';
import { BackupsPanel } from './components/BackupsPanel';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
import { PreflightPanel } from './components/PreflightPanel';
import { RunsPanel } from './components/RunsPanel';
import { StatusPill } from './components/StatusPill';
import { TargetBar, type TargetConfig } from './components/TargetBar';

type TabKey = 'preflight' | 'diagnostics' | 'backups' | 'runs';

const STORAGE_KEY = 'homehub-toolkit.target-config.v1';

function loadInitialTarget(): TargetConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { templateDir: '', dataDir: '', profile: 'hardware' };
    }
    const parsed = JSON.parse(raw) as Partial<TargetConfig>;
    return {
      templateDir: typeof parsed.templateDir === 'string' ? parsed.templateDir : '',
      dataDir: typeof parsed.dataDir === 'string' ? parsed.dataDir : '',
      profile: parsed.profile === 'vm' ? 'vm' : 'hardware',
    };
  } catch {
    return { templateDir: '', dataDir: '', profile: 'hardware' };
  }
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('preflight');
  const [target, setTarget] = useState<TargetConfig>(() => loadInitialTarget());
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [healthError, setHealthError] = useState<ReturnType<typeof describeApiError> | null>(null);
  const [runsRefreshToken, setRunsRefreshToken] = useState(0);

  const handleTargetChange = useCallback((next: TargetConfig) => {
    setTarget(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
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
  }, [refreshHealth]);

  const handleRunCompleted = useCallback(() => {
    void refreshHealth();
    setRunsRefreshToken((n) => n + 1);
  }, [refreshHealth]);

  const serverReachable = health !== null && health.ok;

  return (
    <div className="app-shell">
      <header className="header-strip">
        <div className="header-title-group">
          <h1 className="header-title">HomeHub Toolkit</h1>
          <span className="header-subtitle">Local Operator Console (Loopback Only)</span>
        </div>

        <div className="header-meta">
          {healthLoading && !health ? (
            <StatusPill status="neutral" label="Checking API..." />
          ) : serverReachable ? (
            <StatusPill status="pass" label="Server Reachable" />
          ) : (
            <StatusPill status="fail" label="Server Unreachable" />
          )}

          <span className="meta-chip">
            Toolkit <strong className="mono">{health ? `v${health.version}` : '—'}</strong>
          </span>

          <span className="meta-chip">
            Template{' '}
            <strong className="mono">
              {health ? `${health.compatibleTemplateVersion} / 1c42839` : 'v1.1.0 / 1c42839'}
            </strong>
          </span>

          <span className="meta-chip">
            Bind <strong className="mono">{health ? `${health.bindHost}:4310` : '127.0.0.1:4310'}</strong>
          </span>

          {health ? (
            <StatusPill
              status={health.diagnosticsRunning ? 'warn' : 'skip'}
              label={health.diagnosticsRunning ? 'Diagnostics Locked' : 'Lock Idle'}
            />
          ) : null}

          <button
            className="btn btn-secondary btn-sm"
            type="button"
            onClick={() => void refreshHealth()}
            disabled={healthLoading}
          >
            {healthLoading ? 'Checking...' : 'Check Health'}
          </button>
        </div>
      </header>

      {healthError ? (
        <div className="banner banner-fail" role="alert">
          <div className="banner-header">
            <span className="banner-title">{healthError.title}</span>
            <span className="pill pill-fail">{healthError.errorCode}</span>
          </div>
          <div className="banner-body">
            {healthError.detail} Make sure <code>apps/server</code> is listening on{' '}
            <code>http://127.0.0.1:4310</code> (or check <code>TOOLKIT_PORT</code>).
          </div>
        </div>
      ) : null}

      <TargetBar config={target} onChange={handleTargetChange} />

      <nav className="tabs" aria-label="Toolkit Views">
        <button
          type="button"
          className={`tab-btn ${activeTab === 'preflight' ? 'tab-btn-active' : ''}`}
          onClick={() => setActiveTab('preflight')}
        >
          Preflight
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'diagnostics' ? 'tab-btn-active' : ''}`}
          onClick={() => setActiveTab('diagnostics')}
        >
          Diagnostics
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'backups' ? 'tab-btn-active' : ''}`}
          onClick={() => setActiveTab('backups')}
        >
          Backup Inspect (L1/L2)
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'runs' ? 'tab-btn-active' : ''}`}
          onClick={() => setActiveTab('runs')}
        >
          Run History
        </button>
      </nav>

      <main>
        {activeTab === 'preflight' ? (
          <PreflightPanel
            target={target}
            onTargetChange={handleTargetChange}
            onRunCompleted={handleRunCompleted}
          />
        ) : null}

        {activeTab === 'diagnostics' ? (
          <DiagnosticsPanel
            target={target}
            onTargetChange={handleTargetChange}
            serverDiagnosticsRunning={Boolean(health?.diagnosticsRunning)}
            onRunCompleted={handleRunCompleted}
          />
        ) : null}

        {activeTab === 'backups' ? (
          <BackupsPanel
            target={target}
            onTargetChange={handleTargetChange}
            onRunCompleted={handleRunCompleted}
          />
        ) : null}

        {activeTab === 'runs' ? <RunsPanel refreshToken={runsRefreshToken} /> : null}
      </main>
    </div>
  );
}
