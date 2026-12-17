import type { Profile } from '../api/types';

export interface TargetConfig {
  templateDir: string;
  dataDir: string;
  profile: Profile;
}

export function TargetBar({
  config,
  onChange,
}: {
  config: TargetConfig;
  onChange: (next: TargetConfig) => void;
}) {
  const isVm = config.profile === 'vm';

  return (
    <section className="target-bar" aria-label="Target Environment Settings">
      <div className="form-grid">
        <label className="field">
          <span className="field-label">Template Path (required)</span>
          <input
            className="input input-mono"
            type="text"
            placeholder="/srv/hub/client-hub-template"
            value={config.templateDir}
            onChange={(e) => onChange({ ...config, templateDir: e.target.value })}
          />
        </label>

        <label className="field">
          <span className="field-label">Data Dir (optional override)</span>
          <input
            className="input input-mono"
            type="text"
            placeholder="defaults to HUB_DATA_DIR or /srv/hub/data"
            value={config.dataDir}
            onChange={(e) => onChange({ ...config, dataDir: e.target.value })}
          />
        </label>

        <label className="checkbox-pill" title="Toggle between hardware and VM (compose.vm.yaml + --skip-smart)">
          <input
            type="checkbox"
            checked={isVm}
            onChange={(e) => onChange({ ...config, profile: e.target.checked ? 'vm' : 'hardware' })}
          />
          <span>
            VM profile (<span className="mono">{config.profile}</span>)
          </span>
        </label>
      </div>
      <div className="subtle" style={{ fontSize: '11.5px' }}>
        Local path &amp; profile settings are stored in browser localStorage. No secrets or <code>.env</code> values are read or accepted by the UI.
      </div>
    </section>
  );
}
