import { useEffect, useState, type FormEvent } from 'react';
import {
  checkImmichApiStatus,
  describeApiError,
  fetchImmichGoStatus,
  runPhotoMigrate,
  runPhotoScan,
} from '../api/client';
import type {
  ImmichGoStatus,
  ImmichStatusResponse,
  PhotoLayout,
  PhotoMigrateResponse,
  PhotoScanResponse,
} from '../api/types';
import { formatBytes } from '../utils/format';
import { ChecksTable } from './ChecksTable';
import { StatusPill } from './StatusPill';

export function PhotoMigrationPanel({
  serverPhotoRunning,
  onRunCompleted,
}: {
  serverPhotoRunning: boolean;
  onRunCompleted: () => void;
}) {
  const [sourceDir, setSourceDir] = useState('');
  const [destDir, setDestDir] = useState('');
  const [layout, setLayout] = useState<PhotoLayout>('preserve');
  const [computeHashes, setComputeHashes] = useState(true);

  const [scanning, setScanning] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);
  const [scanResult, setScanResult] = useState<PhotoScanResponse | null>(null);
  const [migrateResult, setMigrateResult] = useState<PhotoMigrateResponse | null>(null);

  const [immichGo, setImmichGo] = useState<ImmichGoStatus | null>(null);
  const [immichUrl, setImmichUrl] = useState('');
  const [immichApiKey, setImmichApiKey] = useState('');
  const [immichChecking, setImmichChecking] = useState(false);
  const [immichStatus, setImmichStatus] = useState<ImmichStatusResponse | null>(null);
  const [immichError, setImmichError] = useState<ReturnType<typeof describeApiError> | null>(null);

  useEffect(() => {
    void fetchImmichGoStatus()
      .then((data) => setImmichGo(data))
      .catch(() => {
        // Offline banner handles unreachable state
      });
  }, []);

  const locked = scanning || migrating || serverPhotoRunning;
  const canScan = sourceDir.trim().length > 0 && !locked;
  const canMigrate = sourceDir.trim().length > 0 && destDir.trim().length > 0 && !locked;

  async function handleScan(e: FormEvent) {
    e.preventDefault();
    if (!canScan) {
      return;
    }
    setScanning(true);
    setErrorInfo(null);
    try {
      const res = await runPhotoScan({ sourceDir, computeHashes });
      setScanResult(res);
      onRunCompleted();
    } catch (err) {
      setErrorInfo(describeApiError(err));
    } finally {
      setScanning(false);
    }
  }

  async function handleMigrate() {
    if (!canMigrate) {
      return;
    }
    setMigrating(true);
    setErrorInfo(null);
    try {
      const res = await runPhotoMigrate({ sourceDir, destDir, layout });
      setMigrateResult(res);
      onRunCompleted();
    } catch (err) {
      setErrorInfo(describeApiError(err));
      onRunCompleted();
    } finally {
      setMigrating(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <form className="card" onSubmit={handleScan}>
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">Photo migration</h2>
            <StatusPill status="pass" label="Originals preserved" icon="none" />
          </div>
          <div className="card-subtitle">
            Scan a photo/video library read-only to count media and detect SHA-256 duplicates, then copy into a destination folder with byte-for-byte parity checks. Source originals are never moved or deleted.
          </div>
        </div>

        <div className="form-grid">
          <label className="field">
            <span className="field-label">Source directory</span>
            <input
              type="text"
              className="input mono"
              placeholder="/mnt/photos-source"
              value={sourceDir}
              onChange={(e) => setSourceDir(e.target.value)}
            />
          </label>

          <label className="field">
            <span className="field-label">Destination directory (required for copy)</span>
            <input
              type="text"
              className="input mono"
              placeholder="/srv/hub/data/immich/import"
              value={destDir}
              onChange={(e) => setDestDir(e.target.value)}
            />
          </label>

          <label className="field">
            <span className="field-label">Destination folder layout</span>
            <select
              className="input"
              value={layout}
              onChange={(e) => setLayout(e.target.value === 'by-year-month' ? 'by-year-month' : 'preserve')}
            >
              <option value="preserve">Preserve existing folders</option>
              <option value="by-year-month">Group by UTC year / month</option>
            </select>
          </label>

          <label className="field" style={{ justifyContent: 'center' }}>
            <span className="field-label">Duplicate check (scan)</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13.5px' }}>
              <input
                type="checkbox"
                checked={computeHashes}
                onChange={(e) => setComputeHashes(e.target.checked)}
              />
              Compute SHA-256 hashes for same-size files
            </span>
          </label>
        </div>

        <div className="form-actions">
          <span className="subtle" style={{ fontSize: '12.5px' }}>
            Private filenames are never saved in SQLite. Existing conflicting destination files are never overwritten.
          </span>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button className="btn btn-secondary" type="submit" disabled={!canScan}>
              {scanning ? 'Scanning...' : 'Scan Source (Dry Run)'}
            </button>
            <button className="btn" type="button" onClick={() => void handleMigrate()} disabled={!canMigrate}>
              {migrating
                ? 'Copying & Checking...'
                : serverPhotoRunning
                  ? 'Lock Active...'
                  : 'Copy & Check Integrity'}
            </button>
          </div>
        </div>
      </form>

      {errorInfo ? (
        <div
          className={`banner ${errorInfo.errorCode === 'PHOTO_MIGRATION_ALREADY_RUNNING' ? 'banner-warn' : 'banner-fail'}`}
          role="alert"
        >
          <div className="banner-header">
            <span className="banner-title">{errorInfo.title}</span>
            <StatusPill
              status={errorInfo.errorCode === 'PHOTO_MIGRATION_ALREADY_RUNNING' ? 'warn' : 'fail'}
              label={errorInfo.errorCode}
              icon="none"
            />
          </div>
          <div className="banner-body">{errorInfo.detail}</div>
        </div>
      ) : null}

      {!scanResult && !migrateResult && !scanning && !migrating ? (
        <div className="empty-state">
          Enter a source directory and click <strong>Scan Source (Dry Run)</strong> to inspect media counts, total size, and duplicates before copying.
        </div>
      ) : null}

      {scanResult ? (
        <section className="card" aria-label="Photo Scan Results">
          <div className="card-header">
            <div className="card-title-row">
              <h3 className="card-title">Source library scan (dry run)</h3>
              <StatusPill status={scanResult.status} />
            </div>
            <div className="card-subtitle">
              Read-only inventory — zero files modified or copied.
            </div>
          </div>

          <div className="meta-strip">
            <span className="meta-chip">
              Media files <strong className="mono tabular-nums">{scanResult.mediaFiles}</strong>
            </span>
            <span className="meta-chip">
              Total size{' '}
              <strong className="mono tabular-nums" title={`${scanResult.totalBytes} B`}>
                {formatBytes(scanResult.totalBytes)}
              </strong>
            </span>
            <span className="meta-chip">
              Duplicate files <strong className="mono tabular-nums">{scanResult.duplicateFiles}</strong>
            </span>
            <span className="meta-chip">
              Ignored <strong className="mono tabular-nums">{scanResult.ignoredFiles}</strong>
            </span>
            <span className="meta-chip">
              Duration <strong className="mono tabular-nums">{scanResult.durationMs} ms</strong>
            </span>
          </div>

          {scanResult.extensionBreakdown.length > 0 ? (
            <>
              <h3 className="section-heading">File type breakdown</h3>
              <div className="table-wrap">
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th>Extension</th>
                      <th>Files</th>
                      <th>Size</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scanResult.extensionBreakdown.map((item) => (
                      <tr key={item.ext}>
                        <td className="mono" style={{ fontWeight: 600 }}>
                          {item.ext}
                        </td>
                        <td className="mono tabular-nums">{item.count}</td>
                        <td className="mono muted tabular-nums" title={`${item.bytes} B`}>
                          {formatBytes(item.bytes)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}

          <h3 className="section-heading">Normalized scan checks</h3>
          <ChecksTable checks={scanResult.checks} />
        </section>
      ) : null}

      {migrateResult ? (
        <section className="card" aria-label="Photo Migration Results">
          <div className="card-header">
            <div className="card-title-row">
              <h3 className="card-title">Copy &amp; SHA-256 parity report</h3>
              <StatusPill status={migrateResult.status} />
            </div>
            <div className="card-subtitle">
              Originals preserved: <strong className="mono">{String(migrateResult.originalsPreserved)}</strong> • Layout:{' '}
              <strong className="mono">{migrateResult.layout}</strong>
            </div>
          </div>

          <div className="meta-strip">
            <span className="meta-chip">
              Copied <strong className="mono tabular-nums">{migrateResult.copiedFiles}</strong>
            </span>
            <span className="meta-chip">
              Copied size{' '}
              <strong className="mono tabular-nums" title={`${migrateResult.copiedBytes} B`}>
                {formatBytes(migrateResult.copiedBytes)}
              </strong>
            </span>
            <span className="meta-chip">
              Already present <strong className="mono tabular-nums">{migrateResult.alreadyPresentFiles}</strong>
            </span>
            <span className="meta-chip">
              Conflicts <strong className="mono tabular-nums">{migrateResult.conflictFiles}</strong>
            </span>
            <span className="meta-chip">
              Hash mismatches <strong className="mono tabular-nums">{migrateResult.integrityMismatchFiles}</strong>
            </span>
            <span className="meta-chip">
              Duration <strong className="mono tabular-nums">{migrateResult.durationMs} ms</strong>
            </span>
          </div>

          <h3 className="section-heading">Normalized transfer checks</h3>
          <ChecksTable checks={migrateResult.checks} />
        </section>
      ) : null}

      <section className="card" aria-label="Immich API and immich-go Integration">
        <div className="card-header">
          <div className="card-title-row">
            <h3 className="card-title">Immich API &amp; Google Takeout (immich-go)</h3>
            {immichGo ? (
              <StatusPill
                status={immichGo.installed ? 'pass' : 'warn'}
                label={immichGo.installed ? `immich-go ${immichGo.version ?? 'installed'}` : 'immich-go not installed'}
              />
            ) : null}
          </div>
          <div className="card-subtitle">
            For Google Takeout archives (preserving JSON sidecar dates, GPS, and albums), use <code>immich-go</code> against the Immich API. Check live Immich reachability and asset counts below using an in-memory API key.
          </div>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!immichUrl.trim() || immichChecking) {
              return;
            }
            setImmichChecking(true);
            setImmichError(null);
            try {
              const res = await checkImmichApiStatus({ baseUrl: immichUrl, apiKey: immichApiKey });
              setImmichStatus(res);
              setImmichApiKey('');
            } catch (err) {
              setImmichError(describeApiError(err));
            } finally {
              setImmichChecking(false);
            }
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
        >
          <div className="form-grid">
            <label className="field">
              <span className="field-label">Immich server URL</span>
              <input
                type="text"
                className="input mono"
                placeholder="http://127.0.0.1:2283"
                value={immichUrl}
                onChange={(e) => setImmichUrl(e.target.value)}
              />
            </label>
            <label className="field">
              <span className="field-label">Immich API key (optional, in-memory only)</span>
              <input
                type="text"
                autoComplete="off"
                className="input mono"
                placeholder="Used once for /api/server/statistics"
                value={immichApiKey}
                onChange={(e) => setImmichApiKey(e.target.value)}
              />
            </label>
          </div>
          <div className="form-actions">
            <span className="subtle" style={{ fontSize: '12px' }}>
              Suggested Takeout dry-run:{' '}
              <code className="mono">{immichGo?.suggestedCommand ?? 'immich-go upload from-google-photos --dry-run ...'}</code>
            </span>
            <button className="btn btn-secondary" type="submit" disabled={!immichUrl.trim() || immichChecking}>
              {immichChecking ? 'Checking Immich...' : 'Check Immich API'}
            </button>
          </div>
        </form>

        {immichError ? (
          <div className="banner banner-fail" role="alert" style={{ marginTop: '12px' }}>
            <div className="banner-title">{immichError.title}</div>
            <div className="banner-body">{immichError.detail}</div>
          </div>
        ) : null}

        {immichStatus ? (
          <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div className="meta-strip">
              <StatusPill status={immichStatus.status} />
              <span className="meta-chip">
                Reachable <strong className="mono">{String(immichStatus.reachable)}</strong>
              </span>
              {immichStatus.photos !== null ? (
                <span className="meta-chip">
                  Photos <strong className="mono tabular-nums">{immichStatus.photos}</strong>
                </span>
              ) : null}
              {immichStatus.videos !== null ? (
                <span className="meta-chip">
                  Videos <strong className="mono tabular-nums">{immichStatus.videos}</strong>
                </span>
              ) : null}
              {immichStatus.usageBytes !== null ? (
                <span className="meta-chip">
                  Usage <strong className="mono tabular-nums">{formatBytes(immichStatus.usageBytes)}</strong>
                </span>
              ) : null}
            </div>
            <ChecksTable checks={immichStatus.checks} />
          </div>
        ) : null}
      </section>
    </div>
  );
}
