import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { describeApiError, fetchBudgetModel, runBudgetAnalyze } from '../api/client';
import type { BudgetAnalyzeResponse, BudgetModelBlueprint } from '../api/types';
import { ChecksTable } from './ChecksTable';
import { LedgerIntelligenceCard } from './LedgerIntelligenceCard';
import { StatusPill } from './StatusPill';

function formatMoney(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents) / 100;
  return `${sign}$${abs.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function parseOptionalDollarsToCents(raw: string): number | null | 'INVALID' {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = trimmed.replace(/[$,\s]/g, '').replace(/^\+/, '');
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(normalized)) {
    return 'INVALID';
  }
  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return 'INVALID';
  }
  return Math.round(num * 100);
}

export function BudgetAssistantPanel({ onRunCompleted }: { onRunCompleted: () => void }) {
  const [model, setModel] = useState<BudgetModelBlueprint | null>(null);
  const [csvText, setCsvText] = useState('');
  const [csvFileName, setCsvFileName] = useState<string | null>(null);
  const [startingBalance, setStartingBalance] = useState('');
  const [expectedEnding, setExpectedEnding] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);
  const [result, setResult] = useState<BudgetAnalyzeResponse | null>(null);

  useEffect(() => {
    void fetchBudgetModel()
      .then((data) => setModel(data))
      .catch(() => {
        // Offline banner handles unreachable state
      });
  }, []);

  const startingCents = parseOptionalDollarsToCents(startingBalance);
  const expectedCents = parseOptionalDollarsToCents(expectedEnding);
  const balanceInvalid = startingCents === 'INVALID' || expectedCents === 'INVALID';
  const canAnalyze = csvText.trim().length > 0 && !loading && !balanceInvalid;

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      return;
    }
    setCsvFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
      }
    };
    reader.readAsText(file);
  }

  function handleDownloadModel() {
    if (!model) {
      return;
    }
    const blob = new Blob([JSON.stringify(model, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `homehub-budget-model-v${model.modelVersion}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function handleAnalyze(e: FormEvent) {
    e.preventDefault();
    if (!canAnalyze) {
      return;
    }
    setLoading(true);
    setErrorInfo(null);
    try {
      const res = await runBudgetAnalyze({
        csvText,
        startingBalanceCents: startingCents,
        expectedEndingBalanceCents: expectedCents,
      });
      setResult(res);
      onRunCompleted();
    } catch (err) {
      setErrorInfo(describeApiError(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <LedgerIntelligenceCard onRunCompleted={onRunCompleted} />

      <form className="card" onSubmit={handleAnalyze}>
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">Budget assistant</h2>
            <StatusPill status="pass" label="Offline only" icon="none" />
          </div>
          <div className="card-subtitle">
            Preview the standard household budget model and analyze exported CSV statements locally. Raw descriptions and transaction rows are never stored in SQLite or sent off this machine.
          </div>
        </div>

        <div className="form-grid">
          <label className="field">
            <span className="field-label">Upload bank CSV statement</span>
            <input type="file" accept=".csv,text/csv" className="input" onChange={handleFileChange} />
            {csvFileName ? (
              <span className="subtle mono" style={{ fontSize: '12px' }}>
                Loaded: {csvFileName}
              </span>
            ) : null}
          </label>

          <label className="field">
            <span className="field-label">Starting balance (optional, e.g. 1250.00)</span>
            <input
              type="text"
              className="input mono tabular-nums"
              placeholder="1250.00"
              value={startingBalance}
              onChange={(e) => setStartingBalance(e.target.value)}
            />
          </label>

          <label className="field">
            <span className="field-label">Expected ending balance (optional)</span>
            <input
              type="text"
              className="input mono tabular-nums"
              placeholder="2100.50"
              value={expectedEnding}
              onChange={(e) => setExpectedEnding(e.target.value)}
            />
          </label>
        </div>

        <label className="field">
          <span className="field-label">Or paste CSV content (headers: Date, Description, Amount or Debit/Credit)</span>
          <textarea
            className="input mono"
            rows={5}
            placeholder={'Date,Description,Amount\n2026-12-01,"Employer Payroll",2500.00\n2026-12-02,"Trader Joe\'s",-125.50'}
            value={csvText}
            onChange={(e) => {
              setCsvText(e.target.value);
              setCsvFileName(null);
            }}
          />
        </label>

        {balanceInvalid ? (
          <div className="banner banner-fail" role="alert">
            <div className="banner-title">Invalid balance amount</div>
            <div className="banner-body">Enter valid dollar amounts (up to 2 decimal places) or leave blank.</div>
          </div>
        ) : null}

        <div className="form-actions">
          <span className="subtle" style={{ fontSize: '12.5px' }}>
            No bank credentials or live Actual Budget writes.
          </span>
          <button className="btn" type="submit" disabled={!canAnalyze}>
            {loading ? 'Analyzing CSV...' : 'Analyze & Reconcile CSV'}
          </button>
        </div>
      </form>

      {errorInfo ? (
        <div className="banner banner-fail" role="alert">
          <div className="banner-header">
            <span className="banner-title">{errorInfo.title}</span>
            <StatusPill status="fail" label={errorInfo.errorCode} icon="none" />
          </div>
          <div className="banner-body">{errorInfo.detail}</div>
        </div>
      ) : null}

      {result ? (
        <section className="card" aria-label="Budget Analysis Results">
          <div className="card-header">
            <div className="card-title-row">
              <h3 className="card-title">CSV analysis &amp; reconciliation summary</h3>
              <StatusPill status={result.status} />
            </div>
            <div className="card-subtitle">
              {result.dateFrom && result.dateTo ? (
                <>
                  Period <strong className="mono">{result.dateFrom}</strong> to <strong className="mono">{result.dateTo}</strong>
                </>
              ) : (
                'No valid dated transactions found'
              )}
            </div>
          </div>

          <div className="meta-strip">
            <span className="meta-chip">
              Transactions <strong className="mono tabular-nums">{result.transactionCount}</strong>
            </span>
            <span className="meta-chip">
              Inflows <strong className="mono tabular-nums">{formatMoney(result.totalInflowCents)}</strong>
            </span>
            <span className="meta-chip">
              Outflows <strong className="mono tabular-nums">{formatMoney(result.totalOutflowCents)}</strong>
            </span>
            <span className="meta-chip">
              Net <strong className="mono tabular-nums">{formatMoney(result.netCents)}</strong>
            </span>
            <span className="meta-chip">
              Duplicates <strong className="mono tabular-nums">{result.duplicateRows}</strong>
            </span>
            <span className="meta-chip">
              Uncategorized <strong className="mono tabular-nums">{result.uncategorizedRows}</strong>
            </span>
            <span className="meta-chip">
              Reconciliation{' '}
              <strong className="mono">
                {result.reconciliation.status === 'balanced'
                  ? 'Balanced'
                  : result.reconciliation.status === 'mismatch'
                    ? `Mismatch (${formatMoney(result.reconciliation.differenceCents ?? 0)})`
                    : 'Not checked'}
              </strong>
            </span>
          </div>

          {result.categories.length > 0 ? (
            <>
              <h3 className="section-heading">Suggested category breakdown</h3>
              <div className="table-wrap">
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th>Category</th>
                      <th>Count</th>
                      <th>Inflow</th>
                      <th>Outflow</th>
                      <th>Net</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.categories.map((cat) => (
                      <tr key={cat.category}>
                        <td style={{ fontWeight: 600 }}>{cat.category}</td>
                        <td className="mono tabular-nums">{cat.count}</td>
                        <td className="mono muted tabular-nums">{formatMoney(cat.inflowCents)}</td>
                        <td className="mono muted tabular-nums">{formatMoney(cat.outflowCents)}</td>
                        <td className="mono tabular-nums">{formatMoney(cat.netCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}

          <h3 className="section-heading">Normalized budget checks</h3>
          <ChecksTable checks={result.checks} />
        </section>
      ) : null}

      {model ? (
        <section className="card" aria-label="Standard Budget Model">
          <div className="card-header">
            <div className="card-title-row">
              <h3 className="card-title">Standard household budget model (v{model.modelVersion})</h3>
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownloadModel}>
                Download Model JSON
              </button>
            </div>
            <div className="card-subtitle">{model.description}</div>
          </div>

          <div className="table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Group</th>
                  <th>Type</th>
                  <th>Categories</th>
                </tr>
              </thead>
              <tbody>
                {model.groups.map((group) => (
                  <tr key={group.name}>
                    <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{group.name}</td>
                    <td>
                      <StatusPill
                        status={group.type === 'income' ? 'pass' : group.type === 'savings' ? 'scope' : 'neutral'}
                        label={group.type}
                        icon="none"
                      />
                    </td>
                    <td className="muted">{group.categories.join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
