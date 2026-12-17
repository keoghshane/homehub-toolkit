import { useCallback, useEffect, useMemo, useState } from 'react';
import { describeApiError, fetchRunById, fetchRuns } from '../api/client';
import type { RunDetail, RunKind, RunStatus, RunSummary } from '../api/types';
import { ChecksTable } from './ChecksTable';
import { StatusPill } from './StatusPill';

const PAGE_SIZE = 50;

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
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <section className="card" aria-label="Run History">
        <div className="card-header">
          <div>
            <h2 className="card-title">SQLite run history</h2>
            <div className="card-subtitle">
              Saved runs from <code>GET /api/runs</code>. Click any row to load its saved summary via{' '}
              <code>GET /api/runs/:id</code>.
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            <select
              className="select"
              aria-label="Filter by kind"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as 'all' | RunKind)}
            >
              <option value="all">All kinds</option>
              <option value="preflight">preflight</option>
              <option value="diagnostics">diagnostics</option>
              <option value="backup_inspect">backup_inspect</option>
            </select>

            <select
              className="select"
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | RunStatus)}
            >
              <option value="all">All statuses</option>
              <option value="pass">pass</option>
              <option value="warn">warn</option>
              <option value="fail">fail</option>
            </select>

            <button className="btn btn-secondary" type="button" onClick={() => void loadInitial()} disabled={loading}>
              {loading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        </div>

        {errorInfo ? (
          <div className="banner banner-fail" role="alert">
            <div className="banner-header">
              <span className="banner-title">{errorInfo.title}</span>
              <span className="pill pill-fail">{errorInfo.errorCode}</span>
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
                    <th>Kind</th>
                    <th>Profile</th>
                    <th>Status</th>
                    <th>Template</th>
                    <th>Commit</th>
                    <th>Started (UTC)</th>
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
                        <td className="mono">{run.kind}</td>
                        <td className="mono muted">{run.kind === 'backup_inspect' ? '—' : run.profile}</td>
                        <td>
                          <StatusPill status={run.status} />
                        </td>
                        <td className="mono">{run.templateVersion}</td>
                        <td className="mono muted">{run.templateCommit.slice(0, 7)}</td>
                        <td className="mono muted">{run.startedAt}</td>
                        <td className="mono muted">{run.durationMs} ms</td>
                        <td className="mono">{run.checkCount}</td>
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
            <div>
              <h3 className="card-title">
                Saved Run Detail <span className="mono muted">({selectedId})</span>
              </h3>
            </div>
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

          {detailLoading ? <div className="empty-state">Loading run detail...</div> : null}

          {detailError ? (
            <div className="banner banner-fail" role="alert">
              <div className="banner-header">
                <span className="banner-title">{detailError.title}</span>
                <span className="pill pill-fail">{detailError.errorCode}</span>
              </div>
              <div className="banner-body">{detailError.detail}</div>
            </div>
          ) : null}

          {detail ? (
            <>
              {detail.kind === 'backup_inspect' ? (
                <div className="banner banner-warn">
                  <div className="banner-header">
                    <span className="banner-title">L1/L2 Archive Validation Only (Not Proof of Application Recovery)</span>
                    <StatusPill status="scope" label="L1_L2_ARCHIVE_ONLY" />
                  </div>
                  <div className="banner-body">
                    Historical SQLite run records store normalized L1/L2 archive checks only; Levels 3–4 restore drills are future work.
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
                    Containers{' '}
                    <strong className="mono">
                      {detail.containers.running}/{detail.containers.total}
                    </strong>
                  </span>
                ) : null}
                {detail.diskRoot ? (
                  <span className="meta-chip">
                    Root Disk <strong className="mono">{detail.diskRoot.usedPercent}%</strong>
                  </span>
                ) : null}
                <span className="meta-chip">
                  Template <strong className="mono">{detail.templateVersion}</strong>{' '}
                  <span className="mono subtle">({detail.templateCommit})</span>
                </span>
                <span className="meta-chip">
                  Duration <strong className="mono">{detail.durationMs} ms</strong>
                </span>
              </div>

              <h4 className="section-heading">Saved Checks</h4>
              <ChecksTable checks={detail.checks} />

              <h4 className="section-heading">Saved JSON Summary</h4>
              <pre className="json-viewer">{JSON.stringify(detail, null, 2)}</pre>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
