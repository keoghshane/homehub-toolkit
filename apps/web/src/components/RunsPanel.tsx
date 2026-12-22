import { useCallback, useEffect, useMemo, useState } from 'react';
import { describeApiError, fetchRunById, fetchRuns } from '../api/client';
import type { RunDetail, RunKind, RunStatus, RunSummary } from '../api/types';
import { formatCompactLocalTime } from '../utils/format';
import { ChecksTable } from './ChecksTable';
import { ActivityIcon, ClipboardCheckIcon, DatabaseIcon, RefreshCwIcon, RotateCcwIcon } from './Icons';
import { StatusPill } from './StatusPill';

const PAGE_SIZE = 50;

function formatRunKindTitle(kind: RunKind): string {
  switch (kind) {
    case 'diagnostics':
      return 'System diagnostics';
    case 'backup_inspect':
      return 'Backup L1/L2';
    case 'restore_drill':
      return 'Recovery test';
    case 'photo_migration':
      return 'Photo migration';
    case 'budget_check':
      return 'Budget check';
    case 'budget_intel':
      return 'Budget intelligence';
    case 'preflight':
      return 'Preflight';
  }
}

function getRunIcon(kind: RunKind) {
  switch (kind) {
    case 'diagnostics':
      return <ActivityIcon size={16} />;
    case 'backup_inspect':
      return <DatabaseIcon size={16} />;
    case 'restore_drill':
      return <RotateCcwIcon size={16} />;
    case 'photo_migration':
      return <ClipboardCheckIcon size={16} />;
    case 'budget_check':
      return <ClipboardCheckIcon size={16} />;
    case 'budget_intel':
      return <ClipboardCheckIcon size={16} />;
    case 'preflight':
      return <ClipboardCheckIcon size={16} />;
  }
}

export function RunsPanel({ refreshToken }: { refreshToken: number }) {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);

  const [kindFilter, setKindFilter] = useState<'all' | RunKind>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | RunStatus>('all');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<ReturnType<typeof describeApiError> | null>(null);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    setErrorInfo(null);
    try {
      const data = await fetchRuns(PAGE_SIZE, 0);
      setRuns(data.runs);
      setHasMore(data.runs.length === PAGE_SIZE);
    } catch (err) {
      setErrorInfo(describeApiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial, refreshToken]);

  async function handleLoadMore() {
    setLoadingMore(true);
    setErrorInfo(null);
    try {
      const data = await fetchRuns(PAGE_SIZE, runs.length);
      setRuns((prev) => [...prev, ...data.runs]);
      setHasMore(data.runs.length === PAGE_SIZE);
    } catch (err) {
      setErrorInfo(describeApiError(err));
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleSelectRun(id: string) {
    setSelectedId(id);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const loaded = await fetchRunById(id);
      setDetail(loaded);
    } catch (err) {
      setDetail(null);
      setDetailError(describeApiError(err));
    } finally {
      setDetailLoading(false);
    }
  }

  const filteredRuns = useMemo(() => {
    return runs.filter((run) => {
      if (kindFilter !== 'all' && run.kind !== kindFilter) {
        return false;
      }
      if (statusFilter !== 'all' && run.status !== statusFilter) {
        return false;
      }
      return true;
    });
  }, [runs, kindFilter, statusFilter]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <section className="card" aria-label="Run History">
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">SQLite run history</h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
              <select
                className="select"
                aria-label="Filter by kind"
                value={kindFilter}
                onChange={(e) => setKindFilter(e.target.value as 'all' | RunKind)}
              >
                <option value="all">All checks</option>
                <option value="preflight">Preflight</option>
                <option value="diagnostics">Diagnostics</option>
                <option value="backup_inspect">Backup L1/L2</option>
                <option value="restore_drill">Recovery test</option>
                <option value="photo_migration">Photo migration</option>
                <option value="budget_check">Budget check</option>
                <option value="budget_intel">Budget intelligence</option>
              </select>

              <select
                className="select"
                aria-label="Filter by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | RunStatus)}
              >
                <option value="all">All results</option>
                <option value="pass">Pass</option>
                <option value="warn">Needs review</option>
                <option value="fail">Fail</option>
              </select>

              <button
                className="icon-btn"
                type="button"
                title="Refresh run history"
                aria-label="Refresh run history"
                onClick={() => void loadInitial()}
                disabled={loading}
              >
                <RefreshCwIcon size={15} className={loading ? 'spin' : undefined} />
              </button>
            </div>
          </div>
          <div className="card-subtitle">
            Saved runs from <code>GET /api/runs</code>. Click any row to load its saved summary via{' '}
            <code>GET /api/runs/:id</code>.
          </div>
        </div>

        {errorInfo ? (
          <div className="banner banner-fail" role="alert">
            <div className="banner-header">
              <span className="banner-title">{errorInfo.title}</span>
              <StatusPill status="fail" label={errorInfo.errorCode} icon="none" />
            </div>
            <div className="banner-body">{errorInfo.detail}</div>
          </div>
        ) : null}

        {loading && runs.length === 0 ? (
          <div className="empty-state">Loading saved runs from SQLite...</div>
        ) : filteredRuns.length === 0 ? (
          <div className="empty-state">
            {runs.length === 0
              ? 'No runs recorded yet. Execute Deployment preflight, Diagnostics, or Backups & Recovery to create a run log entry.'
              : 'No runs match the selected filters.'}
          </div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>Check</th>
                    <th>Profile</th>
                    <th>Result</th>
                    <th>Template</th>
                    <th>Commit</th>
                    <th>Time</th>
                    <th>Duration</th>
                    <th>Checks</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRuns.map((run) => {
                    const isSelected = selectedId === run.id;
                    return (
                      <tr
                        key={run.id}
                        className={`clickable-row ${isSelected ? 'selected-row' : ''}`}
                        onClick={() => void handleSelectRun(run.id)}
                      >
                        <td>
                          <div className="check-cell">
                            <span className="check-cell-icon">{getRunIcon(run.kind)}</span>
                            <div>
                              <div className="check-cell-title">{formatRunKindTitle(run.kind)}</div>
                              <div className="check-cell-sub mono">{run.kind}</div>
                            </div>
                          </div>
                        </td>
                        <td className="mono muted">{run.kind === 'backup_inspect' ? '—' : run.profile}</td>
                        <td>
                          <StatusPill status={run.status} />
                        </td>
                        <td className="mono">{run.templateVersion}</td>
                        <td className="mono muted">{run.templateCommit.slice(0, 7)}</td>
                        <td className="time-cell" title={run.startedAt}>
                          {formatCompactLocalTime(run.startedAt)}
                        </td>
                        <td className="mono muted tabular-nums">{run.durationMs} ms</td>
                        <td className="mono tabular-nums">{run.checkCount}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {hasMore ? (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  className="btn btn-secondary btn-sm"
                  type="button"
                  onClick={() => void handleLoadMore()}
                  disabled={loadingMore}
                >
                  {loadingMore ? 'Loading...' : 'Load more'}
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>

      {selectedId ? (
        <section className="card" aria-label="Selected Run Detail">
          <div className="card-header">
            <div className="card-title-row">
              <h3 className="card-title">
                Saved run detail <span className="mono muted">({selectedId})</span>
              </h3>
              <button
                className="btn btn-secondary btn-sm"
                type="button"
                onClick={() => {
                  setSelectedId(null);
                  setDetail(null);
                  setDetailError(null);
                }}
              >
                Close
              </button>
            </div>
          </div>

          {detailLoading ? <div className="empty-state">Loading run detail...</div> : null}

          {detailError ? (
            <div className="banner banner-fail" role="alert">
              <div className="banner-header">
                <span className="banner-title">{detailError.title}</span>
                <StatusPill status="fail" label={detailError.errorCode} icon="none" />
              </div>
              <div className="banner-body">{detailError.detail}</div>
            </div>
          ) : null}

          {detail ? (
            <>
              {detail.kind === 'backup_inspect' ? (
                <div className="banner banner-warn">
                  <div className="banner-header">
                    <span className="banner-title">
                      L1/L2 Archive Validation Only (Not Proof of Application Recovery)
                    </span>
                    <StatusPill status="scope" label="L1_L2_ARCHIVE_ONLY" />
                  </div>
                  <div className="banner-body">
                    Historical SQLite run records store normalized L1/L2 archive checks and read-only coverage metadata only; run Recovery test for Level 3 ephemeral SQL restore validation.
                  </div>
                </div>
              ) : null}

              {detail.kind === 'restore_drill' ? (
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
                <StatusPill status={detail.status} />
                <span className="meta-chip">
                  Kind <strong className="mono">{detail.kind}</strong>
                </span>
                <span className="meta-chip">
                  Profile <strong className="mono">{detail.kind === 'backup_inspect' ? '—' : detail.profile}</strong>
                </span>
                {detail.containers ? (
                  <span className="meta-chip">
                    Applications{' '}
                    <strong className="mono tabular-nums">
                      {detail.containers.running}/{detail.containers.total}
                    </strong>
                  </span>
                ) : null}
                {detail.diskRoot ? (
                  <span className="meta-chip">
                    Root disk <strong className="mono tabular-nums">{detail.diskRoot.usedPercent}%</strong>
                  </span>
                ) : null}
                <span className="meta-chip">
                  Template <strong className="mono">{detail.templateVersion}</strong>{' '}
                  <span className="mono subtle">({detail.templateCommit})</span>
                </span>
                <span className="meta-chip">
                  Duration <strong className="mono tabular-nums">{detail.durationMs} ms</strong>
                </span>
              </div>

              <h4 className="section-heading">Saved checks</h4>
              <ChecksTable checks={detail.checks} />

              <h4 className="section-heading">Saved JSON summary</h4>
              <pre className="json-viewer">{JSON.stringify(detail, null, 2)}</pre>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
