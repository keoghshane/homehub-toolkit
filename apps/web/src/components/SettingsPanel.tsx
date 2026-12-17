import type { HealthResponse, OperatorSettings } from '../api/types';
import { ActivityIcon, LayersIcon, MonitorIcon, ShieldCheckIcon } from './Icons';
import { StatusPill } from './StatusPill';

export function SettingsPanel({
  settings,
  onChange,
  health,
}: {
  settings: OperatorSettings;
  onChange: (next: OperatorSettings) => void;
  health: HealthResponse | null;
}) {
  const parsedTimeout = settings.timeoutMs.trim() === '' ? undefined : Number(settings.timeoutMs);
  const timeoutInvalid =
    parsedTimeout !== undefined && (!Number.isFinite(parsedTimeout) || parsedTimeout <= 0);
  const timeoutExceedsProxy =
    parsedTimeout !== undefined && Number.isFinite(parsedTimeout) && parsedTimeout > 120_000;

  const parsedMaxAge = settings.maxAgeHours.trim() === '' ? undefined : Number(settings.maxAgeHours);
  const maxAgeInvalid =
    parsedMaxAge !== undefined && (!Number.isFinite(parsedMaxAge) || parsedMaxAge <= 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
      <section className="card" aria-label="Target Environment Settings">
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">Target &amp; runner settings</h2>
          </div>
          <div className="card-subtitle">
            Single source of truth used by Deployment, Backups &amp; Recovery, and Diagnostics. Stored in browser{' '}
            <code>localStorage</code> with zero secrets.
          </div>
        </div>

        <div className="form-stack">
          <label className="field">
            <span className="field-label">Template Path (required)</span>
            <input
              className="input input-mono"
              type="text"
              placeholder="/srv/hub/client-hub-template"
              value={settings.templateDir}
              onChange={(e) => onChange({ ...settings, templateDir: e.target.value })}
            />
          </label>

          <label className="field">
            <span className="field-label">Data Dir (optional — defaults to HUB_DATA_DIR or /srv/hub/data)</span>
            <input
              className="input input-mono"
              type="text"
              placeholder="/srv/hub/data"
              value={settings.dataDir}
              onChange={(e) => onChange({ ...settings, dataDir: e.target.value })}
            />
          </label>

          <div>
            <label className="checkbox-pill">
              <input
                type="checkbox"
                checked={settings.profile === 'vm'}
                onChange={(e) =>
                  onChange({ ...settings, profile: e.target.checked ? 'vm' : 'hardware' })
                }
              />
              <span>VM profile (VirtualBox / skip SMART)</span>
            </label>
          </div>

          <div className="form-row">
            <label className="field" style={{ maxWidth: '240px', flex: '1 1 200px' }}>
              <span className="field-label">Backup Max Age Hours (optional)</span>
              <input
                className="input input-mono tabular-nums"
                type="number"
                min={1}
                step={1}
                placeholder="36"
                value={settings.maxAgeHours}
                onChange={(e) => onChange({ ...settings, maxAgeHours: e.target.value })}
              />
            </label>

            <label className="field" style={{ maxWidth: '240px', flex: '1 1 200px' }}>
              <span className="field-label">Diagnostics Timeout ms (optional)</span>
              <input
                className="input input-mono tabular-nums"
                type="number"
                min={1}
                step={1000}
                placeholder="30000"
                value={settings.timeoutMs}
                onChange={(e) => onChange({ ...settings, timeoutMs: e.target.value })}
              />
            </label>
          </div>

          {maxAgeInvalid ? (
            <div className="banner banner-fail" role="alert">
              <div className="banner-title">Invalid Max Age Hours</div>
              <div className="banner-body">Enter a positive number of hours, or leave blank for the 36h default.</div>
            </div>
          ) : null}

          {timeoutInvalid ? (
            <div className="banner banner-fail" role="alert">
              <div className="banner-title">Invalid Diagnostics Timeout</div>
              <div className="banner-body">Enter a positive integer in milliseconds, or leave blank for 30000 ms.</div>
            </div>
          ) : null}

          {timeoutExceedsProxy ? (
            <div className="banner banner-warn">
              <div className="banner-title">Timeout exceeds 120s Vite proxy window</div>
              <div className="banner-body">
                Runs longer than 120000 ms may time out in the dev proxy while the server continues under the overlap lock.
              </div>
            </div>
          ) : null}
        </div>
      </section>

      <section className="card" aria-label="Server and Compatibility Information">
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">Server &amp; compatibility</h2>
          </div>
          <div className="card-subtitle">
            Read-only runtime constraints enforced by <code>apps/server</code> and <code>packages/core</code>.
          </div>
        </div>

        <div className="status-rows">
          <div className="status-row">
            <div className="status-row-main">
              <span className="status-row-icon">
                <MonitorIcon size={18} />
              </span>
              <div>
                <div className="status-row-title">Loopback API bind</div>
                <div className="status-row-desc">Hard-bound to IPv4 loopback; non-loopback host overrides disabled</div>
              </div>
            </div>
            <span className="mono tabular-nums">{health ? `${health.bindHost}:4310` : '127.0.0.1:4310'}</span>
          </div>

          <div className="status-row">
            <div className="status-row-main">
              <span className="status-row-icon">
                <LayersIcon size={18} />
              </span>
              <div>
                <div className="status-row-title">Pinned template compatibility</div>
                <div className="status-row-desc">Target release &amp; commit audited in COMPATIBILITY.md</div>
              </div>
            </div>
            <span className="mono">
              {health ? `${health.compatibleTemplateVersion} / 37a5007` : 'v1.1.1 / 37a5007'}
            </span>
          </div>

          <div className="status-row">
            <div className="status-row-main">
              <span className="status-row-icon">
                <ActivityIcon size={18} />
              </span>
              <div>
                <div className="status-row-title">Toolkit version</div>
                <div className="status-row-desc">Reported by local Fastify service</div>
              </div>
            </div>
            <span className="mono tabular-nums">{health ? `v${health.version}` : 'v0.1.3'}</span>
          </div>

          <div className="status-row">
            <div className="status-row-main">
              <span className="status-row-icon">
                <ShieldCheckIcon size={18} />
              </span>
              <div>
                <div className="status-row-title">Secret handling policy</div>
                <div className="status-row-desc">
                  Neither UI, API responses, nor SQLite ever read, accept, store, or display secret values or raw script output.
                </div>
              </div>
            </div>
            <StatusPill status="pass" label="Enforced" />
          </div>
        </div>
      </section>
    </div>
  );
}
