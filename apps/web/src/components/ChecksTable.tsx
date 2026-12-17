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
        <StatusPill status="pass" label={`${counts.pass} pass`} icon="none" />
        {counts.warn > 0 ? <StatusPill status="warn" label={`${counts.warn} warn`} icon="none" /> : null}
        <StatusPill status="fail" label={`${counts.fail} fail`} icon="none" />
        <StatusPill status="skip" label={`${counts.skip} skip`} icon="none" />
      </div>

      <div className="table-wrap">
        <table className="ops-table">
          <thead>
            <tr>
              <th>Check</th>
              <th>Status</th>
              <th>Duration</th>
              <th>Error code</th>
            </tr>
          </thead>
          <tbody>
            {checks.map((item, idx) => (
              <tr key={`${item.check}-${idx}`}>
                <td className="mono">{item.check}</td>
                <td>
                  <StatusPill status={item.status} />
                </td>
                <td className="mono muted tabular-nums">{item.durationMs} ms</td>
                <td className="mono">
                  {item.errorCode ? (
                    <StatusPill status="fail" label={item.errorCode} icon="none" />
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
