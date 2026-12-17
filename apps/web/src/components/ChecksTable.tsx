import type { NormalizedCheck } from '../api/types';
import { StatusPill } from './StatusPill';

export function ChecksTable({
  checks,
  emptyMessage = 'No check items recorded.',
}: {
  checks: NormalizedCheck[];
  emptyMessage?: string;
}) {
  if (checks.length === 0) {
    return <div className="empty-state">{emptyMessage}</div>;
  }

  const counts = checks.reduce(
    (acc, item) => {
      acc[item.status] += 1;
      return acc;
    },
    { pass: 0, warn: 0, fail: 0, skip: 0 },
  );

  return (
    <>
      <div className="summary-counts">
        <span className="pill pill-pass">{counts.pass} pass</span>
        {counts.warn > 0 ? <span className="pill pill-warn">{counts.warn} warn</span> : null}
        <span className="pill pill-fail">{counts.fail} fail</span>
        <span className="pill pill-skip">{counts.skip} skip</span>
      </div>

      <div className="table-wrap">
        <table className="ops-table">
          <thead>
            <tr>
              <th>Check</th>
              <th>Status</th>
              <th>Duration</th>
              <th>Error Code</th>
            </tr>
          </thead>
          <tbody>
            {checks.map((item, idx) => (
              <tr key={`${item.check}-${idx}`}>
                <td className="mono">{item.check}</td>
                <td>
                  <StatusPill status={item.status} />
                </td>
                <td className="mono muted">{item.durationMs} ms</td>
                <td className="mono">
                  {item.errorCode ? (
                    <span className="pill pill-fail">{item.errorCode}</span>
                  ) : (
                    <span className="subtle">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
