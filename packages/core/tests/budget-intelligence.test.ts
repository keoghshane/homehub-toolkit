import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { analyzeActualBudgetDb } from '../src/budget-intelligence.js';

function createSyntheticActualDb(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT PRIMARY KEY, name TEXT, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, cat_group TEXT, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT, transfer_acct TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE rules (id TEXT PRIMARY KEY, conditions TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE transactions (
      id TEXT PRIMARY KEY, acct TEXT, category TEXT, amount INTEGER, description TEXT,
      notes TEXT, date INTEGER, cleared INTEGER DEFAULT 1, isParent INTEGER DEFAULT 0,
      transfer_id TEXT, tombstone INTEGER DEFAULT 0
    );
  `);

  db.exec(`
    INSERT INTO accounts VALUES ('a1', 'Checking', 0, 0, 0);
    INSERT INTO category_groups VALUES ('g_inc', 'Income', 1, 0, 0);
    INSERT INTO category_groups VALUES ('g_food', 'Food', 0, 0, 0);
    INSERT INTO category_groups VALUES ('g_home', 'Home', 0, 0, 0);
    INSERT INTO categories VALUES ('c_inc', 'Income', 'g_inc', 1, 0, 0);
    INSERT INTO categories VALUES ('c_groc', 'Groceries & convenience', 'g_food', 0, 0, 0);
    INSERT INTO categories VALUES ('c_mort', 'Mortgage', 'g_home', 0, 0, 0);
    INSERT INTO categories VALUES ('c_start', 'Starting Balances', 'g_inc', 1, 1, 0);

    INSERT INTO payees VALUES ('p_emp', 'Employer Payroll', NULL, 0);
    INSERT INTO payees VALUES ('p_tj', 'Trader Joes', NULL, 0);
    INSERT INTO payees VALUES ('p_tj_pending', 'TRADER JOES #102 PENDING', NULL, 0);
    INSERT INTO payees VALUES ('p_covered', 'Covered Utility', NULL, 0);

    INSERT INTO rules VALUES ('r1', '[{"field":"payee","op":"contains","value":"Covered Utility"}]', 0);

    -- Recurring income & groceries over 4 months
    INSERT INTO transactions VALUES ('t1', 'a1', 'c_inc', 500000, 'p_emp', NULL, 20260915, 1, 0, NULL, 0);
    INSERT INTO transactions VALUES ('t2', 'a1', 'c_inc', 500000, 'p_emp', NULL, 20261015, 1, 0, NULL, 0);
    INSERT INTO transactions VALUES ('t3', 'a1', 'c_inc', 500000, 'p_emp', NULL, 20261115, 1, 0, NULL, 0);
    INSERT INTO transactions VALUES ('t4', 'a1', 'c_inc', 500000, 'p_emp', NULL, 20261215, 1, 0, NULL, 0);

    INSERT INTO transactions VALUES ('t5', 'a1', 'c_groc', -12000, 'p_tj', NULL, 20261001, 1, 0, NULL, 0);
    INSERT INTO transactions VALUES ('t6', 'a1', 'c_groc', -12000, 'p_tj', NULL, 20261101, 1, 0, NULL, 0);
    INSERT INTO transactions VALUES ('t7', 'a1', 'c_groc', -12000, 'p_tj', NULL, 20261201, 1, 0, NULL, 0);

    -- Likely SimpleFIN pending/posted duplicate within 2 days
    INSERT INTO transactions VALUES ('t8', 'a1', 'c_groc', -8500, 'p_tj_pending', NULL, 20261210, 0, 0, NULL, 0);
    INSERT INTO transactions VALUES ('t9', 'a1', 'c_groc', -8500, 'p_tj', NULL, 20261212, 1, 0, NULL, 0);

    -- Uncategorized transaction
    INSERT INTO transactions VALUES ('t10', 'a1', NULL, -2500, 'p_covered', NULL, 20261218, 1, 0, NULL, 0);

    -- Starting balance should be ignored in go-forward budget
    INSERT INTO transactions VALUES ('t11', 'a1', 'c_start', 100000, NULL, NULL, 20260101, 1, 0, NULL, 0);
  `);
  db.close();
}

describe('budget-intelligence.ts', () => {
  it('reconciles accounts, detects SimpleFIN overlap duplicates, suggests uncovered rules, and computes go-forward budget', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hht-intel-'));
    const dbPath = path.join(dir, 'db.sqlite');
    try {
      createSyntheticActualDb(dbPath);
      const res = analyzeActualBudgetDb({
        actualDbPath: dbPath,
        overlapDays: 90,
        duplicateWindowDays: 3,
        minRuleOccurrences: 2,
        referenceDate: '2026-12-21',
      });

      assert.equal(res.kind, 'budget_intel');
      assert.equal(res.accountCount, 1);
      assert.equal(res.uncategorizedTotal, 1);
      assert.equal(res.existingRuleCount, 1);

      const checking = res.accounts[0]!;
      assert.equal(checking.accountName, 'Checking');
      assert.equal(checking.unclearedBalanceCents, -8500);
      assert.equal(checking.uncategorizedCount, 1);

      // Should detect Trader Joes pending/posted pair within 2 days
      assert.equal(res.duplicates.length, 1);
      assert.equal(res.duplicates[0]?.matchType, 'likely');
      assert.equal(res.duplicates[0]?.daysApart, 2);
      assert.equal(res.duplicates[0]?.amountCents, -8500);

      // Should suggest rules for Employer Payroll and Trader Joes, but NOT Covered Utility
      const suggestedPayees = res.suggestedRules.map((r) => r.payeeName);
      assert.ok(suggestedPayees.includes('Employer Payroll'));
      assert.ok(suggestedPayees.includes('Trader Joes'));
      assert.equal(suggestedPayees.includes('Covered Utility'), false);

      // Starting Balances must not appear in go-forward budget
      assert.equal(
        res.goForwardBudget.categories.some((c) => c.categoryName === 'Starting Balances'),
        false,
      );
      assert.ok(res.goForwardBudget.avgMonthlyIncomeCents > 0);
      assert.ok(res.goForwardBudget.avgMonthlyExpenseCents > 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails cleanly when db.sqlite does not exist', () => {
    const res = analyzeActualBudgetDb({ actualDbPath: '/tmp/nonexistent-actual-db-12345.sqlite' });
    assert.equal(res.status, 'fail');
    assert.equal(res.checks[0]?.errorCode, 'ACTUAL_DB_MISSING');
  });

  it('warns when a companion -wal file exists next to db.sqlite', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hht-intel-wal-'));
    const dbPath = path.join(dir, 'db.sqlite');
    try {
      createSyntheticActualDb(dbPath);
      writeFileSync(`${dbPath}-wal`, Buffer.from('WAL_PLACEHOLDER'));
      const res = analyzeActualBudgetDb({
        actualDbPath: dbPath,
        referenceDate: '2026-12-21',
      });
      assert.equal(res.walFileDetected, true);
      const walCheck = res.checks.find((c) => c.check === 'budget_intel.wal_snapshot');
      assert.equal(walCheck?.status, 'warn');
      assert.equal(walCheck?.errorCode, 'LIVE_WAL_FILE_DETECTED');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
