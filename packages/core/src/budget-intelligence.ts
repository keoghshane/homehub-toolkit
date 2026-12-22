import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  aggregateRunStatus,
  normalizeCheck,
  type NormalizedCheck,
  type RunStatus,
} from './types.js';

export interface BudgetIntelOptions {
  actualDbPath: string;
  overlapDays?: number;
  duplicateWindowDays?: number;
  minRuleOccurrences?: number;
  referenceDate?: string; // ISO YYYY-MM-DD (defaults to today UTC)
}

export interface AccountReconciliation {
  accountName: string;
  offbudget: boolean;
  closed: boolean;
  transactionCount: number;
  uncategorizedCount: number;
  clearedBalanceCents: number;
  unclearedBalanceCents: number;
  totalBalanceCents: number;
}

export interface DuplicateCandidatePair {
  matchType: 'exact' | 'likely';
  confidence: number;
  accountName: string;
  amountCents: number;
  daysApart: number;
  firstDate: string;
  secondDate: string;
  firstPayee: string;
  secondPayee: string;
  firstCleared: boolean;
  secondCleared: boolean;
  reason: string;
}

export interface SuggestedBudgetRule {
  payeeName: string;
  categoryName: string;
  groupName: string;
  occurrences: number;
  consistencyPct: number;
  actualRulePayload: {
    stage: null;
    conditionsOp: 'and';
    conditions: Array<{ field: 'payee'; op: 'contains'; value: string }>;
    actions: Array<{ op: 'set'; field: 'category'; value: string }>;
  };
}

export interface GoForwardCategoryRow {
  groupName: string;
  categoryName: string;
  type: 'income' | 'expense' | 'savings';
  monthsObserved: number;
  last3mAvgCents: number;
  last6mAvgCents: number;
  last12mMedianCents: number;
  last12mMinCents: number;
  last12mMaxCents: number;
  recommendedMonthlyCents: number;
  irregular: boolean;
}

export interface BudgetIntelResult {
  kind: 'budget_intel';
  referenceDate: string;
  overlapDays: number;
  duplicateWindowDays: number;
  accountCount: number;
  totalTransactions: number;
  recentTransactions: number;
  uncategorizedTotal: number;
  existingRuleCount: number;
  walFileDetected: boolean;
  accounts: AccountReconciliation[];
  duplicates: DuplicateCandidatePair[];
  suggestedRules: SuggestedBudgetRule[];
  goForwardBudget: {
    avgMonthlyIncomeCents: number;
    avgMonthlyExpenseCents: number;
    projectedMonthlyNetCents: number;
    savingsRatePct: number;
    categories: GoForwardCategoryRow[];
  };
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checks: NormalizedCheck[];
}

interface RawAccount {
  id: string;
  name: string;
  offbudget: number;
  closed: number;
}

interface RawGroup {
  id: string;
  name: string;
  is_income: number;
}

interface RawCategory {
  id: string;
  name: string;
  cat_group: string;
  is_income: number;
  hidden: number;
}

interface RawPayee {
  id: string;
  name: string;
  transfer_acct: string | null;
}

interface RawTx {
  id: string;
  acct: string;
  category: string | null;
  amount: number;
  description: string | null;
  notes: string | null;
  date: number; // YYYYMMDD integer in Actual Budget
  cleared: number;
  transfer_id: string | null;
}

interface RawRule {
  conditions: string | null;
}

function intDateToIso(dateInt: number): string {
  const str = String(dateInt).padStart(8, '0');
  return `${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`;
}

function isoToEpochDay(iso: string): number {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Math.floor(ms / 86_400_000);
}

function normalizePayeeText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(pos|debit|credit|purchase|card|sq|tst|chk|ach|pending)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSimilarity(a: string, b: string): number {
  const normA = normalizePayeeText(a);
  const normB = normalizePayeeText(b);
  if (!normA && !normB) {
    return 1;
  }
  if (!normA || !normB) {
    return 0;
  }
  if (normA === normB) {
    return 1;
  }
  if (normA.includes(normB) || normB.includes(normA)) {
    return 0.85;
  }
  const setA = new Set(normA.split(' ').filter((t) => t.length > 1));
  const setB = new Set(normB.split(' ').filter((t) => t.length > 1));
  if (setA.size === 0 || setB.size === 0) {
    return 0;
  }
  let overlap = 0;
  for (const token of setA) {
    if (setB.has(token)) {
      overlap += 1;
    }
  }
  return overlap / Math.max(setA.size, setB.size);
}

function computeMedian(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  return Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
}

function computeMean(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  return Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
}

function extractCoveredPayeeValues(rules: readonly RawRule[]): Set<string> {
  const covered = new Set<string>();
  for (const rule of rules) {
    if (!rule.conditions) {
      continue;
    }
    try {
      const parsed = JSON.parse(rule.conditions) as unknown;
      if (!Array.isArray(parsed)) {
        continue;
      }
      for (const cond of parsed) {
        if (
          typeof cond === 'object' &&
          cond !== null &&
          (cond as { field?: unknown }).field === 'description' &&
          typeof (cond as { value?: unknown }).value === 'string'
        ) {
          covered.add((cond as { value: string }).value.trim().toLowerCase());
        } else if (
          typeof cond === 'object' &&
          cond !== null &&
          (cond as { field?: unknown }).field === 'payee' &&
          typeof (cond as { value?: unknown }).value === 'string'
        ) {
          covered.add((cond as { value: string }).value.trim().toLowerCase());
        }
      }
    } catch {
      // Skip malformed rule JSON
    }
  }
  return covered;
}

function getTrailingMonths(referenceIso: string, count: number): string[] {
  const d = new Date(`${referenceIso}T00:00:00Z`);
  const months: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const dt = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    months.push(`${y}-${m}`);
  }
  return months;
}

function buildEmptyIntelResult(
  checks: NormalizedCheck[],
  startedAtDate: Date,
  startMs: number,
  referenceDate: string,
  overlapDays: number,
  duplicateWindowDays: number,
): BudgetIntelResult {
  const finishedAtDate = new Date();
  return {
    kind: 'budget_intel',
    referenceDate,
    overlapDays,
    duplicateWindowDays,
    accountCount: 0,
    totalTransactions: 0,
    recentTransactions: 0,
    uncategorizedTotal: 0,
    existingRuleCount: 0,
    walFileDetected: false,
    accounts: [],
    duplicates: [],
    suggestedRules: [],
    goForwardBudget: {
      avgMonthlyIncomeCents: 0,
      avgMonthlyExpenseCents: 0,
      projectedMonthlyNetCents: 0,
      savingsRatePct: 0,
      categories: [],
    },
    status: aggregateRunStatus(checks),
    startedAt: startedAtDate.toISOString(),
    finishedAt: finishedAtDate.toISOString(),
    durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
    checks,
  };
}

/**
 * Strictly read-only local analyzer for a **static snapshot or copy** of an Actual Budget `db.sqlite` export
 * (do not point at a live WAL-mode database mid-write; emits a `LIVE_WAL_FILE_DETECTED` warning if a companion
 * `-wal` file is present). Reconciles accounts, detects SimpleFIN 90-day overlap duplicates, suggests new rules
 * from recurring payee history, and computes a median-based go-forward budget.
 * Never mutates `db.sqlite` and never stores private descriptions/balances in toolkit SQLite.
 */
export function analyzeActualBudgetDb(options: BudgetIntelOptions): BudgetIntelResult {
  const startedAtDate = new Date();
  const startMs = startedAtDate.getTime();
  const overlapDays =
    typeof options.overlapDays === 'number' && Number.isFinite(options.overlapDays) && options.overlapDays > 0
      ? Math.min(365, Math.round(options.overlapDays))
      : 90;
  const duplicateWindowDays =
    typeof options.duplicateWindowDays === 'number' &&
    Number.isFinite(options.duplicateWindowDays) &&
    options.duplicateWindowDays >= 0
      ? Math.min(14, Math.round(options.duplicateWindowDays))
      : 3;
  const minRuleOccurrences =
    typeof options.minRuleOccurrences === 'number' &&
    Number.isInteger(options.minRuleOccurrences) &&
    options.minRuleOccurrences >= 1
      ? Math.min(20, options.minRuleOccurrences)
      : 2;
  const referenceDate =
    options.referenceDate && /^\d{4}-\d{2}-\d{2}$/.test(options.referenceDate)
      ? options.referenceDate
      : startedAtDate.toISOString().slice(0, 10);

  const checks: NormalizedCheck[] = [];
  const dbPath = path.resolve(options.actualDbPath.trim());

  if (!options.actualDbPath.trim() || !existsSync(dbPath)) {
    checks.push(
      normalizeCheck({
        check: 'budget_intel.sqlite_open',
        status: 'fail',
        durationMs: 0,
        errorCode: 'ACTUAL_DB_MISSING',
      }),
    );
    return buildEmptyIntelResult(checks, startedAtDate, startMs, referenceDate, overlapDays, duplicateWindowDays);
  }

  const walFileDetected = existsSync(`${dbPath}-wal`);
  if (walFileDetected) {
    checks.push(
      normalizeCheck({
        check: 'budget_intel.wal_snapshot',
        status: 'warn',
        durationMs: 0,
        errorCode: 'LIVE_WAL_FILE_DETECTED',
      }),
    );
  }

  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    checks.push(
      normalizeCheck({
        check: 'budget_intel.sqlite_open',
        status: 'fail',
        durationMs: 0,
        errorCode: 'ACTUAL_DB_UNREADABLE',
      }),
    );
    return buildEmptyIntelResult(checks, startedAtDate, startMs, referenceDate, overlapDays, duplicateWindowDays);
  }

  try {
    const accountsRaw = db
      .prepare('SELECT id, name, offbudget, closed FROM accounts WHERE tombstone = 0 ORDER BY name ASC')
      .all() as unknown as RawAccount[];
    const groupsRaw = db
      .prepare('SELECT id, name, is_income FROM category_groups WHERE tombstone = 0')
      .all() as unknown as RawGroup[];
    const catsRaw = db
      .prepare('SELECT id, name, cat_group, is_income, hidden FROM categories WHERE tombstone = 0')
      .all() as unknown as RawCategory[];
    const payeesRaw = db
      .prepare('SELECT id, name, transfer_acct FROM payees WHERE tombstone = 0')
      .all() as unknown as RawPayee[];
    const txsRaw = db
      .prepare(
        'SELECT id, acct, category, amount, description, notes, date, cleared, transfer_id FROM transactions WHERE tombstone = 0 AND isParent = 0 ORDER BY date ASC, id ASC',
      )
      .all() as unknown as RawTx[];
    const rulesRaw = db
      .prepare('SELECT conditions FROM rules WHERE tombstone = 0')
      .all() as unknown as RawRule[];

    checks.push(normalizeCheck({ check: 'budget_intel.sqlite_open', status: 'pass', durationMs: 0, errorCode: null }));

    const accountMap = new Map(accountsRaw.map((a) => [a.id, a]));
    const groupMap = new Map(groupsRaw.map((g) => [g.id, g]));
    const catMap = new Map(catsRaw.map((c) => [c.id, c]));
    const payeeMap = new Map(payeesRaw.map((p) => [p.id, p]));

    // 1. Account reconciliation
    const acctStats = new Map<string, AccountReconciliation>();
    for (const acct of accountsRaw) {
      acctStats.set(acct.id, {
        accountName: acct.name,
        offbudget: acct.offbudget === 1,
        closed: acct.closed === 1,
        transactionCount: 0,
        uncategorizedCount: 0,
        clearedBalanceCents: 0,
        unclearedBalanceCents: 0,
        totalBalanceCents: 0,
      });
    }

    let uncategorizedTotal = 0;
    const refEpochDay = isoToEpochDay(referenceDate);
    const overlapStartDay = refEpochDay - overlapDays;

    const recentByAcctAndAmount = new Map<string, Array<{ tx: RawTx; iso: string; day: number; payee: string }>>();

    for (const tx of txsRaw) {
      const stat = acctStats.get(tx.acct);
      const isTransfer = Boolean(tx.transfer_id) || Boolean(tx.description && payeeMap.get(tx.description)?.transfer_acct);
      const cat = tx.category ? catMap.get(tx.category) : undefined;
      const isStartingBalance = cat?.name === 'Starting Balances' && cat.hidden === 1;

      if (stat) {
        stat.transactionCount += 1;
        if (tx.cleared === 1) {
          stat.clearedBalanceCents += tx.amount;
        } else {
          stat.unclearedBalanceCents += tx.amount;
        }
        stat.totalBalanceCents += tx.amount;
        if (!stat.offbudget && !isTransfer && !isStartingBalance && !tx.category) {
          stat.uncategorizedCount += 1;
          uncategorizedTotal += 1;
        }
      }

      const iso = intDateToIso(tx.date);
      const day = isoToEpochDay(iso);
      if (day >= overlapStartDay && day <= refEpochDay + 7) {
        const payee = (tx.description ? payeeMap.get(tx.description)?.name : '') || tx.notes || '';
        const bucketKey = `${tx.acct}|${tx.amount}`;
        const list = recentByAcctAndAmount.get(bucketKey) ?? [];
        list.push({ tx, iso, day, payee });
        recentByAcctAndAmount.set(bucketKey, list);
      }
    }

    const recentTransactions = [...recentByAcctAndAmount.values()].reduce((s, list) => s + list.length, 0);

    // 2. SimpleFIN 90-day fuzzy duplicate detection
    const duplicates: DuplicateCandidatePair[] = [];
    for (const list of recentByAcctAndAmount.values()) {
      if (list.length < 2) {
        continue;
      }
      for (let i = 0; i < list.length; i += 1) {
        const first = list[i]!;
        for (let j = i + 1; j < list.length; j += 1) {
          const second = list[j]!;
          const daysApart = Math.abs(second.day - first.day);
          if (daysApart > duplicateWindowDays) {
            continue;
          }
          const similarity = tokenSimilarity(first.payee, second.payee);
          const sameExact =
            daysApart === 0 &&
            normalizePayeeText(first.payee) === normalizePayeeText(second.payee);
          const isPendingPostedPair = first.tx.cleared !== second.tx.cleared;

          if (!sameExact && similarity < 0.5 && !isPendingPostedPair) {
            continue;
          }

          let confidence = 55;
          if (sameExact) {
            confidence = 99;
          } else {
            confidence = Math.round(
              Math.min(95, 50 + similarity * 35 + (daysApart === 0 ? 10 : Math.max(0, 6 - daysApart * 2)) + (isPendingPostedPair ? 8 : 0)),
            );
          }

          duplicates.push({
            matchType: sameExact ? 'exact' : 'likely',
            confidence,
            accountName: accountMap.get(first.tx.acct)?.name ?? 'Account',
            amountCents: first.tx.amount,
            daysApart,
            firstDate: first.iso,
            secondDate: second.iso,
            firstPayee: first.payee || '(no payee)',
            secondPayee: second.payee || '(no payee)',
            firstCleared: first.tx.cleared === 1,
            secondCleared: second.tx.cleared === 1,
            reason: sameExact
              ? 'Same account, amount, date, and payee'
              : isPendingPostedPair
                ? `Same amount within ${daysApart}d with cleared/uncleared mismatch`
                : `Same amount within ${daysApart}d and similar payee`,
          });
        }
      }
    }
    duplicates.sort((a, b) => b.confidence - a.confidence || a.daysApart - b.daysApart);

    checks.push(
      normalizeCheck({
        check: 'budget_intel.reconciliation',
        status: uncategorizedTotal > 0 ? 'warn' : 'pass',
        durationMs: 0,
        errorCode: uncategorizedTotal > 0 ? 'UNCATEGORIZED_TRANSACTIONS' : null,
      }),
    );
    checks.push(
      normalizeCheck({
        check: 'budget_intel.duplicates',
        status: duplicates.length > 0 ? 'warn' : 'pass',
        durationMs: 0,
        errorCode: duplicates.length > 0 ? 'DUPLICATE_CANDIDATES_FOUND' : null,
      }),
    );

    // 3. Rule suggestions from existing payee -> category history
    const coveredPayees = extractCoveredPayeeValues(rulesRaw);
    const payeeCatCounts = new Map<string, { display: string; payeeId: string; cats: Map<string, number>; total: number }>();

    for (const tx of txsRaw) {
      if (!tx.category || !tx.description) {
        continue;
      }
      const payee = payeeMap.get(tx.description);
      const cat = catMap.get(tx.category);
      if (!payee || !cat || payee.transfer_acct || (cat.name === 'Starting Balances' && cat.hidden === 1)) {
        continue;
      }
      const key = payee.name.trim().toLowerCase();
      if (!key || coveredPayees.has(key) || coveredPayees.has(payee.id.toLowerCase())) {
        continue;
      }
      const entry = payeeCatCounts.get(key) ?? {
        display: payee.name.trim(),
        payeeId: payee.id,
        cats: new Map<string, number>(),
        total: 0,
      };
      entry.cats.set(cat.id, (entry.cats.get(cat.id) ?? 0) + 1);
      entry.total += 1;
      payeeCatCounts.set(key, entry);
    }

    const suggestedRules: SuggestedBudgetRule[] = [];
    for (const entry of payeeCatCounts.values()) {
      if (entry.total < minRuleOccurrences) {
        continue;
      }
      let bestCatId = '';
      let bestCount = 0;
      for (const [catId, count] of entry.cats.entries()) {
        if (count > bestCount) {
          bestCatId = catId;
          bestCount = count;
        }
      }
      const consistency = bestCount / entry.total;
      if (consistency < 0.9) {
        continue;
      }
      const cat = catMap.get(bestCatId);
      const group = cat ? groupMap.get(cat.cat_group) : undefined;
      if (!cat || !group) {
        continue;
      }
      suggestedRules.push({
        payeeName: entry.display,
        categoryName: cat.name,
        groupName: group.name,
        occurrences: entry.total,
        consistencyPct: Math.round(consistency * 100),
        actualRulePayload: {
          stage: null,
          conditionsOp: 'and',
          conditions: [{ field: 'payee', op: 'contains', value: entry.display }],
          actions: [{ op: 'set', field: 'category', value: cat.id }],
        },
      });
    }
    suggestedRules.sort((a, b) => b.occurrences - a.occurrences || b.consistencyPct - a.consistencyPct);

    checks.push(
      normalizeCheck({
        check: 'budget_intel.rules',
        status: suggestedRules.length > 0 ? 'warn' : 'pass',
        durationMs: 0,
        errorCode: suggestedRules.length > 0 ? 'NEW_RULES_SUGGESTED' : null,
      }),
    );

    // 4. Go-forward budget & trailing 3/6/12-month trend report
    const months12 = getTrailingMonths(referenceDate, 12);
    const months6Set = new Set(months12.slice(-6));
    const months3Set = new Set(months12.slice(-3));
    const months12Set = new Set(months12);

    const catMonthlyTotals = new Map<string, Map<string, number>>();
    for (const tx of txsRaw) {
      if (!tx.category) {
        continue;
      }
      const cat = catMap.get(tx.category);
      const acct = accountMap.get(tx.acct);
      if (!cat || !acct || acct.offbudget === 1 || (cat.name === 'Starting Balances' && cat.hidden === 1)) {
        continue;
      }
      const iso = intDateToIso(tx.date);
      const monthKey = iso.slice(0, 7);
      if (!months12Set.has(monthKey)) {
        continue;
      }
      const map = catMonthlyTotals.get(cat.id) ?? new Map<string, number>();
      map.set(monthKey, (map.get(monthKey) ?? 0) + tx.amount);
      catMonthlyTotals.set(cat.id, map);
    }

    const categories: GoForwardCategoryRow[] = [];
    let avgMonthlyIncomeCents = 0;
    let avgMonthlyExpenseCents = 0;

    for (const cat of catsRaw) {
      if (cat.hidden === 1) {
        continue;
      }
      const group = groupMap.get(cat.cat_group);
      if (!group) {
        continue;
      }
      const monthlyMap = catMonthlyTotals.get(cat.id) ?? new Map<string, number>();
      const vals12 = months12.map((m) => Math.abs(monthlyMap.get(m) ?? 0));
      const vals6 = months12.filter((m) => months6Set.has(m)).map((m) => Math.abs(monthlyMap.get(m) ?? 0));
      const vals3 = months12.filter((m) => months3Set.has(m)).map((m) => Math.abs(monthlyMap.get(m) ?? 0));
      const observedVals = [...monthlyMap.values()].map((v) => Math.abs(v)).filter((v) => v > 0);
      if (observedVals.length === 0) {
        continue;
      }

      const last3mAvgCents = computeMean(vals3);
      const last6mAvgCents = computeMean(vals6);
      const last12mMedianCents = computeMedian(vals12);
      const last12mMinCents = Math.min(...vals12);
      const last12mMaxCents = Math.max(...vals12);
      const irregular =
        observedVals.length <= 5 || (last12mMedianCents > 0 && last12mMaxCents > last12mMedianCents * 2.5);
      // For irregular annual/seasonal bills, smooth using the 12m mean; for steady bills use median.
      const recommendedMonthlyCents = irregular ? computeMean(vals12) : last12mMedianCents;

      const isIncome = group.is_income === 1 || cat.is_income === 1;
      const isSavings = !isIncome && /saving|invest/i.test(group.name);
      const type: 'income' | 'expense' | 'savings' = isIncome ? 'income' : isSavings ? 'savings' : 'expense';

      if (type === 'income') {
        avgMonthlyIncomeCents += recommendedMonthlyCents;
      } else {
        avgMonthlyExpenseCents += recommendedMonthlyCents;
      }

      categories.push({
        groupName: group.name,
        categoryName: cat.name,
        type,
        monthsObserved: observedVals.length,
        last3mAvgCents,
        last6mAvgCents,
        last12mMedianCents,
        last12mMinCents,
        last12mMaxCents,
        recommendedMonthlyCents,
        irregular,
      });
    }

    categories.sort((a, b) => b.recommendedMonthlyCents - a.recommendedMonthlyCents || a.categoryName.localeCompare(b.categoryName));
    const projectedMonthlyNetCents = avgMonthlyIncomeCents - avgMonthlyExpenseCents;
    const savingsRatePct =
      avgMonthlyIncomeCents > 0 ? Math.round((projectedMonthlyNetCents / avgMonthlyIncomeCents) * 100) : 0;

    checks.push(
      normalizeCheck({
        check: 'budget_intel.go_forward',
        status: categories.length > 0 ? 'pass' : 'skip',
        durationMs: 0,
        errorCode: null,
      }),
    );

    const finishedAtDate = new Date();
    return {
      kind: 'budget_intel',
      referenceDate,
      overlapDays,
      duplicateWindowDays,
      accountCount: accountsRaw.length,
      totalTransactions: txsRaw.length,
      recentTransactions,
      uncategorizedTotal,
      existingRuleCount: rulesRaw.length,
      walFileDetected,
      accounts: [...acctStats.values()],
      duplicates: duplicates.slice(0, 100),
      suggestedRules: suggestedRules.slice(0, 50),
      goForwardBudget: {
        avgMonthlyIncomeCents,
        avgMonthlyExpenseCents,
        projectedMonthlyNetCents,
        savingsRatePct,
        categories,
      },
      status: aggregateRunStatus(checks),
      startedAt: startedAtDate.toISOString(),
      finishedAt: finishedAtDate.toISOString(),
      durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
      checks,
    };
  } catch {
    checks.push(
      normalizeCheck({
        check: 'budget_intel.schema',
        status: 'fail',
        durationMs: 0,
        errorCode: 'ACTUAL_DB_SCHEMA_ERROR',
      }),
    );
    return buildEmptyIntelResult(checks, startedAtDate, startMs, referenceDate, overlapDays, duplicateWindowDays);
  } finally {
    db.close();
  }
}
