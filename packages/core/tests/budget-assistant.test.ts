import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  STANDARD_BUDGET_MODEL,
  analyzeBudgetCsv,
  parseMoneyToCents,
  sanitizeCsvCell,
} from '../src/budget-assistant.js';

describe('budget-assistant.ts', () => {
  it('exposes the 15-group Actual Budget household blueprint without hidden system categories', () => {
    assert.equal(STANDARD_BUDGET_MODEL.modelVersion, '2.0.0');
    assert.equal(STANDARD_BUDGET_MODEL.groups.length, 15);
    assert.ok(STANDARD_BUDGET_MODEL.groups.some((g) => g.type === 'income' && g.name === 'Income'));
    assert.ok(STANDARD_BUDGET_MODEL.groups.some((g) => g.type === 'savings' && g.name === 'Savings & investments'));
    const allCategories = STANDARD_BUDGET_MODEL.groups.flatMap((g) => g.categories);
    assert.equal(allCategories.length, 40);
    assert.equal(allCategories.includes('Starting Balances'), false);
  });

  it('parses money strings to exact integer cents', () => {
    assert.equal(parseMoneyToCents('$1,234.56'), 123456);
    assert.equal(parseMoneyToCents('-42.10'), -4210);
    assert.equal(parseMoneyToCents('($15.00)'), -1500);
    assert.equal(parseMoneyToCents('+500'), 50000);
    assert.equal(parseMoneyToCents('not-a-number'), null);
  });

  it('analyzes quoted CSV rows, categorizes deterministically, detects duplicates, reconciles balances, and leaks zero raw descriptions', async () => {
    const privateMemo = 'SECRET_MERCHANT_ACCOUNT_9988';
    const csv = [
      'Date,Description,Amount',
      '2026-12-01,"ACME Payroll Direct Deposit",2500.00',
      '2026-12-02,"Trader Joe\'s #123",-125.50',
      '2026-12-02,"Trader Joe\'s #123",-125.50',
      `2026-12-03,"${privateMemo}",-49.00`,
      'bad-date,"Ignore me",-10.00',
    ].join('\n');

    const res = await analyzeBudgetCsv({
      csvText: csv,
      startingBalanceCents: 100000,
      expectedEndingBalanceCents: 100000 + 250000 - 12550 - 12550 - 4900,
    });

    assert.equal(res.kind, 'budget_check');
    assert.equal(res.transactionCount, 4);
    assert.equal(res.skippedRows, 1);
    assert.equal(res.duplicateRows, 1);
    assert.equal(res.uncategorizedRows, 1);
    assert.equal(res.totalInflowCents, 250000);
    assert.equal(res.totalOutflowCents, 30000);
    assert.equal(res.netCents, 220000);
    assert.equal(res.reconciliation.status, 'balanced');
    assert.equal(res.reconciliation.differenceCents, 0);
    assert.equal(res.checks.find((c) => c.check === 'budget.reconciliation')?.status, 'pass');
    assert.equal(JSON.stringify(res).includes(privateMemo), false);
  });

  it('flags balance mismatch and debit/credit columns cleanly', async () => {
    const csv = [
      'Date,Merchant,Debit,Credit',
      '12/01/2026,Rent Payment,1500.00,',
      '12/02/2026,Employer Payroll,,2000.00',
    ].join('\n');

    const res = await analyzeBudgetCsv({
      csvText: csv,
      startingBalanceCents: 50000,
      expectedEndingBalanceCents: 99000,
    });

    assert.equal(res.transactionCount, 2);
    assert.equal(res.totalInflowCents, 200000);
    assert.equal(res.totalOutflowCents, 150000);
    assert.equal(res.reconciliation.status, 'mismatch');
    assert.equal(res.reconciliation.differenceCents, 1000);
    assert.equal(res.checks.find((c) => c.check === 'budget.reconciliation')?.errorCode, 'BALANCE_MISMATCH');
  });

  it('neutralizes CSV formula injection prefixes in sanitizeCsvCell', () => {
    assert.equal(sanitizeCsvCell('=CMD|calc'), "'=CMD|calc");
    assert.equal(sanitizeCsvCell('+1+1'), "'+1+1");
    assert.equal(sanitizeCsvCell('-50'), "'-50");
    assert.equal(sanitizeCsvCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(sanitizeCsvCell('\tfoo'), "'\tfoo");
    assert.equal(sanitizeCsvCell('\rbar'), "'\rbar");
    assert.equal(sanitizeCsvCell('Groceries'), 'Groceries');
    assert.equal(sanitizeCsvCell(''), '');
  });
});
