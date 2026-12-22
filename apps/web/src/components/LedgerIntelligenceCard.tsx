import { useState, type FormEvent } from 'react';
import { describeApiError, runBudgetIntel } from '../api/client';
import type { BudgetIntelResponse } from '../api/types';
import { ChecksTable } from './ChecksTable';
import { StatusPill } from './StatusPill';

function formatMoney(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents) / 100;
  return `${sign}$${abs.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function LedgerIntelligenceCard({ onRunCompleted }: { onRunCompleted: () => void }) {
  const [actualDbPath, setActualDbPath] = useState('');
  const [overlapDays, setOverlapDays] = useState('90');
  const [duplicateWindowDays, setDuplicateWindowDays] = useState('3');
  const [loading, setLoading] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);
  const [result, setResult] = useState<BudgetIntelResponse | null>(null);

  async function handleAnalyze(e: FormEvent) {
    e.preventDefault();
    if (!actualDbPath.trim() || loading) {
      return;
    }
    setLoading(true);
    setErrorInfo(null);
    try {
      const parsedOverlap = Number(overlapDays);
      const parsedWindow = Number(duplicateWindowDays);
      const res = await runBudgetIntel({
        actualDbPath,
        overlapDays: Number.isFinite(parsedOverlap) && parsedOverlap > 0 ? Math.round(parsedOverlap) : 90,
        duplicateWindowDays:
          Number.isFinite(parsedWindow) && parsedWindow >= 0 ? Math.round(parsedWindow) : 3,
      });
      setResult(res);
      onRunCompleted();
    } catch (err) {
      setErrorInfo(describeApiError(err));
    } finally {
      setLoading(false);
    }
  }

  function handleDownloadRules() {
    if (!result || result.suggestedRules.length === 0) {
      return;
    }
    const payload = result.suggestedRules.map((r) => ({
      payeeName: r.payeeName,
      categoryName: r.categoryName,
      groupName: r.groupName,
      occurrences: r.occurrences,
      consistencyPct: r.consistencyPct,
      rule: r.actualRulePayload,
    }));
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'suggested-actual-budget-rules.json';
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="card" aria-label="Ledger Intelligence">
      <form onSubmit={handleAnalyze} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">Ledger intelligence (read-only Actual Budget db.sqlite)</h2>
            <StatusPill status="pass" label="Read-only" icon="none" />
          </div>
          <div className="card-subtitle">
            Reconciles account balances, flags SimpleFIN 90-day overlap duplicates, proposes new rules from recurring payee history, and calculates a median-based go-forward budget. Never modifies <code>db.sqlite</code> or stores private payees in Run History.
          </div>
        </div>

        <div className="form-grid">
          <label className="field">
            <span className="field-label">Actual Budget db.sqlite path</span>
            <input
              type="text"
              className="input mono"
              placeholder="/path/to/export/db.sqlite"
              value={actualDbPath}
              onChange={(e) => setActualDbPath(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">SimpleFIN overlap lookback (days)</span>
            <input
              type="text"
              className="input mono tabular-nums"
              value={overlapDays}
              onChange={(e) => setOverlapDays(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Duplicate date window (± days)</span>
            <input
              type="text"
              className="input mono tabular-nums"
              value={duplicateWindowDays}
              onChange={(e) => setDuplicateWindowDays(e.target.value)}
            />
          </label>
        </div>

        <div className="form-actions">
          <span className="subtle" style={{ fontSize: '12.5px' }}>
            Local only on <code>127.0.0.1:4310</code> — zero cloud calls.
          </span>
          <button className="btn" type="submit" disabled={!actualDbPath.trim() || loading}>
            {loading ? 'Analyzing Ledger...' : 'Analyze Ledger'}
          </button>
        </div>
      </form>

      {errorInfo ? (
        <div className="banner banner-fail" role="alert" style={{ marginTop: '12px' }}>
          <div className="banner-title">{errorInfo.title}</div>
          <div className="banner-body">{errorInfo.detail}</div>
        </div>
      ) : null}

      {result ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', marginTop: '16px' }}>
          {result.walFileDetected ? (
            <div className="banner banner-warn" role="status">
              <div className="banner-title">Companion WAL file detected</div>
              <div className="banner-body">
                A <code>-wal</code> file was found next to this <code>db.sqlite</code>. Always analyze a static snapshot or export copy rather than a live database mid-write.
              </div>
            </div>
          ) : null}
          <div className="meta-strip">
            <StatusPill status={result.status} />
            <span className="meta-chip">
              Accounts <strong className="mono tabular-nums">{result.accountCount}</strong>
            </span>
            <span className="meta-chip">
              Uncategorized <strong className="mono tabular-nums">{result.uncategorizedTotal}</strong>
            </span>
            <span className="meta-chip">
              Duplicate candidates <strong className="mono tabular-nums">{result.duplicates.length}</strong>
            </span>
            <span className="meta-chip">
              Suggested rules <strong className="mono tabular-nums">{result.suggestedRules.length}</strong>
            </span>
            <span className="meta-chip">
              Savings rate <strong className="mono tabular-nums">{result.goForwardBudget.savingsRatePct}%</strong>
            </span>
          </div>

          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-text">
                <div className="kpi-label">Go-forward income / mo</div>
                <div className="kpi-value kpi-tone-pass">{formatMoney(result.goForwardBudget.avgMonthlyIncomeCents)}</div>
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-text">
                <div className="kpi-label">Go-forward spend / mo</div>
                <div className="kpi-value">{formatMoney(result.goForwardBudget.avgMonthlyExpenseCents)}</div>
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-text">
                <div className="kpi-label">Projected monthly net</div>
                <div
                  className={`kpi-value ${
                    result.goForwardBudget.projectedMonthlyNetCents >= 0 ? 'kpi-tone-pass' : 'kpi-tone-fail'
                  }`}
                >
                  {formatMoney(result.goForwardBudget.projectedMonthlyNetCents)}
                </div>
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-text">
                <div className="kpi-label">Recent ({result.overlapDays}d) txs</div>
                <div className="kpi-value">{result.recentTransactions}</div>
              </div>
            </div>
          </div>

          {result.accounts.length > 0 ? (
            <>
              <h3 className="section-heading">Account reconciliation</h3>
              <div className="table-wrap">
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th>Account</th>
                      <th>Txs</th>
                      <th>Uncategorized</th>
                      <th>Cleared</th>
                      <th>Uncleared</th>
                      <th>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.accounts.map((a) => (
                      <tr key={a.accountName}>
                        <td style={{ fontWeight: 600 }}>
                          {a.accountName}
                          {a.offbudget ? <span className="subtle"> (off-budget)</span> : null}
                        </td>
                        <td className="mono tabular-nums">{a.transactionCount}</td>
                        <td className="mono tabular-nums">{a.uncategorizedCount}</td>
                        <td className="mono muted tabular-nums">{formatMoney(a.clearedBalanceCents)}</td>
                        <td className="mono muted tabular-nums">{formatMoney(a.unclearedBalanceCents)}</td>
                        <td className="mono tabular-nums" style={{ fontWeight: 600 }}>
                          {formatMoney(a.totalBalanceCents)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}

          {result.duplicates.length > 0 ? (
            <>
              <h3 className="section-heading">
                SimpleFIN {result.overlapDays}-day duplicate candidates (±{result.duplicateWindowDays}d)
              </h3>
              <div className="table-wrap">
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th>Match</th>
                      <th>Confidence</th>
                      <th>Account</th>
                      <th>Amount</th>
                      <th>Dates</th>
                      <th>Payees</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.duplicates.map((d, idx) => (
                      <tr key={`${d.accountName}-${d.firstDate}-${d.secondDate}-${idx}`}>
                        <td>
                          <StatusPill status={d.matchType === 'exact' ? 'fail' : 'warn'} label={d.matchType} icon="none" />
                        </td>
                        <td className="mono tabular-nums">{d.confidence}%</td>
                        <td>{d.accountName}</td>
                        <td className="mono tabular-nums">{formatMoney(d.amountCents)}</td>
                        <td className="mono muted" style={{ whiteSpace: 'nowrap' }}>
                          {d.firstDate} / {d.secondDate}
                        </td>
                        <td className="muted">
                          {d.firstPayee} vs {d.secondPayee}
                        </td>
                        <td className="muted">{d.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}

          {result.suggestedRules.length > 0 ? (
            <>
              <div className="card-title-row">
                <h3 className="section-heading" style={{ margin: 0 }}>
                  Suggested new rules (not yet covered)
                </h3>
                <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownloadRules}>
                  Download Rules JSON
                </button>
              </div>
              <div className="table-wrap">
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th>Payee</th>
                      <th>Suggested category</th>
                      <th>Group</th>
                      <th>History</th>
                      <th>Consistency</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.suggestedRules.map((r) => (
                      <tr key={`${r.payeeName}-${r.categoryName}`}>
                        <td style={{ fontWeight: 600 }}>{r.payeeName}</td>
                        <td>{r.categoryName}</td>
                        <td className="muted">{r.groupName}</td>
                        <td className="mono tabular-nums">{r.occurrences} txs</td>
                        <td className="mono tabular-nums">{r.consistencyPct}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}

          {result.goForwardBudget.categories.length > 0 ? (
            <>
              <h3 className="section-heading">Go-forward monthly budget baseline</h3>
              <div className="table-wrap">
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th>Category</th>
                      <th>Group</th>
                      <th>3m avg</th>
                      <th>6m avg</th>
                      <th>12m median</th>
                      <th>Recommended / mo</th>
                      <th>Pattern</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.goForwardBudget.categories.map((c) => (
                      <tr key={`${c.groupName}-${c.categoryName}`}>
                        <td style={{ fontWeight: 600 }}>{c.categoryName}</td>
                        <td className="muted">{c.groupName}</td>
                        <td className="mono muted tabular-nums">{formatMoney(c.last3mAvgCents)}</td>
                        <td className="mono muted tabular-nums">{formatMoney(c.last6mAvgCents)}</td>
                        <td className="mono muted tabular-nums">{formatMoney(c.last12mMedianCents)}</td>
                        <td className="mono tabular-nums" style={{ fontWeight: 600 }}>
                          {formatMoney(c.recommendedMonthlyCents)}
                        </td>
                        <td>
                          <StatusPill
                            status={c.irregular ? 'warn' : 'pass'}
                            label={c.irregular ? 'Irregular' : 'Steady'}
                            icon="none"
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}

          <h3 className="section-heading">Normalized intelligence checks</h3>
          <ChecksTable checks={result.checks} />
        </div>
      ) : null}
    </section>
  );
}
