import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  aggregateRunStatus,
  normalizeCheck,
  type NormalizedCheck,
  type RunStatus,
} from './types.js';

export interface BudgetCategoryGroup {
  name: string;
  type: 'income' | 'expense' | 'savings';
  categories: string[];
}

export interface BudgetModelBlueprint {
  modelVersion: string;
  currency: string;
  description: string;
  groups: BudgetCategoryGroup[];
}

export const STANDARD_BUDGET_MODEL: BudgetModelBlueprint = {
  modelVersion: '1.0.0',
  currency: 'USD',
  description:
    'Standard zero-based household budget blueprint suitable for importing into Actual Budget. No bank credentials or live mutations.',
  groups: [
    {
      name: 'Income',
      type: 'income',
      categories: ['Primary Paycheck', 'Secondary Income', 'Reimbursements & Refunds', 'Interest & Misc'],
    },
    {
      name: 'Fixed Essentials',
      type: 'expense',
      categories: ['Housing (Rent / Mortgage)', 'Utilities & Internet', 'Insurance', 'Phone & Connectivity', 'Debt Minimums'],
    },
    {
      name: 'Everyday Living',
      type: 'expense',
      categories: ['Groceries', 'Dining & Coffee', 'Transportation & Fuel', 'Household Supplies', 'Health & Pharmacy', 'Personal Care'],
    },
    {
      name: 'Subscriptions & Discretionary',
      type: 'expense',
      categories: ['Subscriptions', 'Entertainment', 'Shopping', 'Hobbies & Fitness', 'Gifts'],
    },
    {
      name: 'Savings & Irregular',
      type: 'savings',
      categories: ['Emergency Fund', 'Home Maintenance', 'Auto Maintenance', 'Annual Bills', 'Travel Fund'],
    },
  ],
};

const CATEGORY_RULES: Array<{ category: string; pattern: RegExp }> = [
  { category: 'Groceries', pattern: /\b(grocery|groceries|trader joe|whole foods|aldi|kroger|safeway|costco|publix|wegmans|heb|market)\b/i },
  { category: 'Dining & Coffee', pattern: /\b(coffee|starbucks|cafe|restaurant|doordash|ubereats|grubhub|chipotle|panera|pizza|bakery|diner|bistro)\b/i },
  { category: 'Transportation & Fuel', pattern: /\b(shell|chevron|exxon|bp|gas|fuel|uber|lyft|transit|metro|parking|toll)\b/i },
  { category: 'Utilities & Internet', pattern: /\b(electric|water|sewer|gas co|utility|comcast|xfinity|verizon fios|at&t fiber|internet|spectrum|power)\b/i },
  { category: 'Insurance', pattern: /\b(insurance|geico|state farm|progressive|allstate|usaa)\b/i },
  { category: 'Housing (Rent / Mortgage)', pattern: /\b(rent|mortgage|hoa|property tax|apartment)\b/i },
  { category: 'Subscriptions', pattern: /\b(netflix|spotify|apple\.com\/bill|icloud|google one|youtube|patreon|hulu|disney\+|prime video|github)\b/i },
  { category: 'Health & Pharmacy', pattern: /\b(pharmacy|cvs|walgreens|doctor|dental|clinic|medical|hospital|optometry)\b/i },
  { category: 'Primary Paycheck', pattern: /\b(payroll|direct dep|salary|paycheck|adp|gusto)\b/i },
  { category: 'Shopping', pattern: /\b(amazon|target|walmart|best buy|ikea|etsy)\b/i },
  { category: 'Savings Transfer', pattern: /\b(savings|transfer to savings|vanguard|fidelity|hysa)\b/i },
];

const MAX_CSV_BYTES = 5 * 1024 * 1024; // 5 MiB safety cap
const MAX_CSV_ROWS = 25_000;

export interface BudgetAnalyzeOptions {
  csvPath?: string;
  csvText?: string;
  startingBalanceCents?: number | null;
  expectedEndingBalanceCents?: number | null;
}

export interface BudgetCategoryTotal {
  category: string;
  count: number;
  inflowCents: number;
  outflowCents: number;
  netCents: number;
}

export interface BudgetReconciliationSummary {
  status: 'balanced' | 'mismatch' | 'not_checked';
  startingBalanceCents: number | null;
  expectedEndingBalanceCents: number | null;
  computedEndingBalanceCents: number | null;
  differenceCents: number | null;
}

export interface BudgetAnalyzeResult {
  kind: 'budget_check';
  transactionCount: number;
  skippedRows: number;
  duplicateRows: number;
  uncategorizedRows: number;
  dateFrom: string | null;
  dateTo: string | null;
  totalInflowCents: number;
  totalOutflowCents: number;
  netCents: number;
  categories: BudgetCategoryTotal[];
  reconciliation: BudgetReconciliationSummary;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checks: NormalizedCheck[];
}

function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 1;
      }
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      if (rows.length > MAX_CSV_ROWS) {
        break;
      }
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      rows.push(row);
    }
  }

  return rows;
}

export function parseMoneyToCents(raw: string): number | null {
  const cleaned = raw.trim();
  if (!cleaned) {
    return null;
  }
  const isParenNegative = cleaned.startsWith('(') && cleaned.endsWith(')');
  const normalized = cleaned
    .replace(/[()$,\s]/g, '')
    .replace(/^\+/, '');
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(normalized)) {
    return null;
  }
  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return null;
  }
  const cents = Math.round(num * 100);
  return isParenNegative ? -Math.abs(cents) : cents;
}

function classifyTransaction(description: string): string {
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(description)) {
      return rule.category;
    }
  }
  return 'Uncategorized';
}

function normalizeDateToken(raw: string): string | null {
  const trimmed = raw.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (iso) {
    return `${iso[1]}-${iso[2]}-${iso[3]}`;
  }
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(trimmed);
  if (us) {
    return `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`;
  }
  return null;
}

/**
 * Offline, read-only CSV transaction analyzer and reconciliation helper.
 * Never persists raw descriptions, account numbers, or CSV contents into SQLite.
 */
export async function analyzeBudgetCsv(options: BudgetAnalyzeOptions): Promise<BudgetAnalyzeResult> {
  const startedAtDate = new Date();
  const startMs = startedAtDate.getTime();
  const checks: NormalizedCheck[] = [];

  let rawCsv = '';
  if (typeof options.csvText === 'string' && options.csvText.length > 0) {
    if (Buffer.byteLength(options.csvText, 'utf8') > MAX_CSV_BYTES) {
      checks.push(
        normalizeCheck({
          check: 'budget.csv_input',
          status: 'fail',
          durationMs: 0,
          errorCode: 'CSV_TOO_LARGE',
        }),
      );
      return buildEmptyBudgetResult(checks, startedAtDate, startMs);
    }
    rawCsv = options.csvText;
  } else if (typeof options.csvPath === 'string' && options.csvPath.trim().length > 0) {
    const resolved = path.resolve(options.csvPath.trim());
    try {
      const buf = await readFile(resolved);
      if (buf.byteLength > MAX_CSV_BYTES) {
        checks.push(
          normalizeCheck({
            check: 'budget.csv_input',
            status: 'fail',
            durationMs: 0,
            errorCode: 'CSV_TOO_LARGE',
          }),
        );
        return buildEmptyBudgetResult(checks, startedAtDate, startMs);
      }
      rawCsv = buf.toString('utf8');
    } catch {
      checks.push(
        normalizeCheck({
          check: 'budget.csv_input',
          status: 'fail',
          durationMs: 0,
          errorCode: 'CSV_UNREADABLE',
        }),
      );
      return buildEmptyBudgetResult(checks, startedAtDate, startMs);
    }
  } else {
    checks.push(
      normalizeCheck({
        check: 'budget.csv_input',
        status: 'fail',
        durationMs: 0,
        errorCode: 'CSV_MISSING',
      }),
    );
    return buildEmptyBudgetResult(checks, startedAtDate, startMs);
  }

  const rows = parseCsvLines(rawCsv);
  if (rows.length < 2) {
    checks.push(
      normalizeCheck({
        check: 'budget.csv_input',
        status: 'fail',
        durationMs: 0,
        errorCode: 'CSV_EMPTY_OR_NO_ROWS',
      }),
    );
    return buildEmptyBudgetResult(checks, startedAtDate, startMs);
  }

  const headers = rows[0]!.map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
  const dateIdx = headers.findIndex((h) => h.includes('date'));
  const descIdx = headers.findIndex(
    (h) => h.includes('description') || h.includes('payee') || h.includes('merchant') || h.includes('memo') || h.includes('name'),
  );
  const amountIdx = headers.findIndex((h) => h === 'amount' || h.includes('amount'));
  const debitIdx = headers.findIndex((h) => h.includes('debit') || h.includes('outflow') || h.includes('withdrawal'));
  const creditIdx = headers.findIndex((h) => h.includes('credit') || h.includes('inflow') || h.includes('deposit'));

  if (dateIdx < 0 || (amountIdx < 0 && debitIdx < 0 && creditIdx < 0)) {
    checks.push(
      normalizeCheck({
        check: 'budget.csv_schema',
        status: 'fail',
        durationMs: 0,
        errorCode: 'CSV_COLUMNS_MISSING',
      }),
    );
    return buildEmptyBudgetResult(checks, startedAtDate, startMs);
  }

  checks.push(normalizeCheck({ check: 'budget.csv_input', status: 'pass', durationMs: 0, errorCode: null }));
  checks.push(normalizeCheck({ check: 'budget.csv_schema', status: 'pass', durationMs: 0, errorCode: null }));

  let transactionCount = 0;
  let skippedRows = 0;
  let duplicateRows = 0;
  let uncategorizedRows = 0;
  let totalInflowCents = 0;
  let totalOutflowCents = 0;
  let dateFrom: string | null = null;
  let dateTo: string | null = null;

  const seenFingerprints = new Set<string>();
  const categoryTotals = new Map<string, BudgetCategoryTotal>();

  for (let i = 1; i < rows.length; i += 1) {
    const cells = rows[i]!;
    const rawDate = cells[dateIdx] ?? '';
    const dateIso = normalizeDateToken(rawDate);
    if (!dateIso) {
      skippedRows += 1;
      continue;
    }

    let amountCents: number | null = null;
    if (amountIdx >= 0 && cells[amountIdx] !== undefined && cells[amountIdx] !== '') {
      amountCents = parseMoneyToCents(cells[amountIdx]!);
    } else {
      const debit = debitIdx >= 0 ? parseMoneyToCents(cells[debitIdx] ?? '') : null;
      const credit = creditIdx >= 0 ? parseMoneyToCents(cells[creditIdx] ?? '') : null;
      if (debit !== null || credit !== null) {
        amountCents = (credit ?? 0) - Math.abs(debit ?? 0);
      }
    }

    if (amountCents === null) {
      skippedRows += 1;
      continue;
    }

    const description = descIdx >= 0 ? (cells[descIdx] ?? '').trim() : '';
    const normalizedDesc = description.toLowerCase().replace(/\s+/g, ' ');
    const fingerprint = `${dateIso}|${amountCents}|${normalizedDesc}`;
    if (seenFingerprints.has(fingerprint)) {
      duplicateRows += 1;
    } else {
      seenFingerprints.add(fingerprint);
    }

    transactionCount += 1;
    if (!dateFrom || dateIso < dateFrom) {
      dateFrom = dateIso;
    }
    if (!dateTo || dateIso > dateTo) {
      dateTo = dateIso;
    }

    if (amountCents >= 0) {
      totalInflowCents += amountCents;
    } else {
      totalOutflowCents += Math.abs(amountCents);
    }

    const category = classifyTransaction(description);
    if (category === 'Uncategorized') {
      uncategorizedRows += 1;
    }
    const existing = categoryTotals.get(category) ?? {
      category,
      count: 0,
      inflowCents: 0,
      outflowCents: 0,
      netCents: 0,
    };
    existing.count += 1;
    if (amountCents >= 0) {
      existing.inflowCents += amountCents;
    } else {
      existing.outflowCents += Math.abs(amountCents);
    }
    existing.netCents += amountCents;
    categoryTotals.set(category, existing);
  }

  const netCents = totalInflowCents - totalOutflowCents;
  checks.push(
    normalizeCheck({
      check: 'budget.transactions',
      status: transactionCount === 0 ? 'fail' : duplicateRows > 0 || skippedRows > 0 ? 'warn' : 'pass',
      durationMs: 0,
      errorCode:
        transactionCount === 0
          ? 'NO_VALID_TRANSACTIONS'
          : duplicateRows > 0
            ? 'DUPLICATE_ROWS_DETECTED'
            : skippedRows > 0
              ? 'SOME_ROWS_SKIPPED'
              : null,
    }),
  );

  const startingBalanceCents =
    typeof options.startingBalanceCents === 'number' && Number.isInteger(options.startingBalanceCents)
      ? options.startingBalanceCents
      : null;
  const expectedEndingBalanceCents =
    typeof options.expectedEndingBalanceCents === 'number' && Number.isInteger(options.expectedEndingBalanceCents)
      ? options.expectedEndingBalanceCents
      : null;

  let reconciliation: BudgetReconciliationSummary = {
    status: 'not_checked',
    startingBalanceCents,
    expectedEndingBalanceCents,
    computedEndingBalanceCents: null,
    differenceCents: null,
  };

  if (startingBalanceCents !== null && expectedEndingBalanceCents !== null) {
    const computedEndingBalanceCents = startingBalanceCents + netCents;
    const differenceCents = computedEndingBalanceCents - expectedEndingBalanceCents;
    const balanced = differenceCents === 0;
    reconciliation = {
      status: balanced ? 'balanced' : 'mismatch',
      startingBalanceCents,
      expectedEndingBalanceCents,
      computedEndingBalanceCents,
      differenceCents,
    };
    checks.push(
      normalizeCheck({
        check: 'budget.reconciliation',
        status: balanced ? 'pass' : 'warn',
        durationMs: 0,
        errorCode: balanced ? null : 'BALANCE_MISMATCH',
      }),
    );
  } else {
    checks.push(
      normalizeCheck({
        check: 'budget.reconciliation',
        status: 'skip',
        durationMs: 0,
        errorCode: null,
      }),
    );
  }

  const finishedAtDate = new Date();
  return {
    kind: 'budget_check',
    transactionCount,
    skippedRows,
    duplicateRows,
    uncategorizedRows,
    dateFrom,
    dateTo,
    totalInflowCents,
    totalOutflowCents,
    netCents,
    categories: [...categoryTotals.values()].sort(
      (a, b) => Math.abs(b.netCents) - Math.abs(a.netCents) || a.category.localeCompare(b.category),
    ),
    reconciliation,
    status: aggregateRunStatus(checks),
    startedAt: startedAtDate.toISOString(),
    finishedAt: finishedAtDate.toISOString(),
    durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
    checks,
  };
}

function buildEmptyBudgetResult(
  checks: NormalizedCheck[],
  startedAtDate: Date,
  startMs: number,
): BudgetAnalyzeResult {
  const finishedAtDate = new Date();
  return {
    kind: 'budget_check',
    transactionCount: 0,
    skippedRows: 0,
    duplicateRows: 0,
    uncategorizedRows: 0,
    dateFrom: null,
    dateTo: null,
    totalInflowCents: 0,
    totalOutflowCents: 0,
    netCents: 0,
    categories: [],
    reconciliation: {
      status: 'not_checked',
      startingBalanceCents: null,
      expectedEndingBalanceCents: null,
      computedEndingBalanceCents: null,
      differenceCents: null,
    },
    status: aggregateRunStatus(checks),
    startedAt: startedAtDate.toISOString(),
    finishedAt: finishedAtDate.toISOString(),
    durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
    checks,
  };
}
