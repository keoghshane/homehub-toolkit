export type Profile = 'hardware' | 'vm';

export interface OperatorSettings {
  templateDir: string;
  dataDir: string;
  profile: Profile;
  maxAgeHours: string;
  timeoutMs: string;
}

export interface ContainerSummary {
  running: number;
  total: number;
}

export interface DiskRootSummary {
  usedPercent: number;
}

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'skip';
export type RunStatus = 'pass' | 'warn' | 'fail';
export type RunKind =
  | 'preflight'
  | 'diagnostics'
  | 'backup_inspect'
  | 'restore_drill'
  | 'photo_migration'
  | 'budget_check'
  | 'budget_intel';

export type EnvTier = 'required' | 'optional' | 'feature-dependent' | 'derived';
export type EnvTierBucket = EnvTier | 'unclassified';

export interface NormalizedCheck {
  check: string;
  status: CheckStatus;
  durationMs: number;
  errorCode: string | null;
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  version: string;
  compatibleTemplateVersion: string;
  bindHost: string;
  diagnosticsRunning: boolean;
  restoreDrillRunning?: boolean;
  photoMigrationRunning?: boolean;
  uiServed?: boolean;
}

export interface PreflightRequest {
  templateDir: string;
  dataDir?: string;
  profile?: Profile;
}

export interface EnvSyntaxError {
  line: number;
  errorCode: 'ENV_MISSING_EQUALS' | 'ENV_INVALID_KEY' | 'ENV_UNCLOSED_QUOTE' | 'ENV_TRAILING_CHARACTERS';
}

export interface DuplicateKeyFinding {
  key: string;
  lines: number[];
}

export interface PlaceholderFinding {
  key: string;
  line: number;
  tier: EnvTierBucket;
}

export interface FeatureMissingFinding {
  key: string;
  feature: string;
  toggleKey: string;
}

export interface DerivedErrorFinding {
  key: string;
  line: number | null;
  expectedPort: number;
  errorCode:
    | 'DERIVED_URL_MISSING'
    | 'DERIVED_BASE_MISSING'
    | 'DERIVED_URL_INVALID'
    | 'DERIVED_PROTOCOL_MISMATCH'
    | 'DERIVED_DOMAIN_MISMATCH'
    | 'DERIVED_PORT_MISMATCH';
}

export interface PreflightEnvSummary {
  valid: boolean;
  syntaxErrors: EnvSyntaxError[];
  duplicateKeys: DuplicateKeyFinding[];
  placeholders: PlaceholderFinding[];
  missingRequired: string[];
  missingFeatureDependent: FeatureMissingFinding[];
  derivedErrors: DerivedErrorFinding[];
  presentKeysByTier: Record<EnvTierBucket, string[]>;
}

export interface PreflightResponse {
  runId: string;
  kind: 'preflight';
  profile: Profile;
  templateVersion: string;
  templateCommit: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checks: NormalizedCheck[];
  envSummary: PreflightEnvSummary | null;
}

export interface DiagnosticsRequest {
  templateDir: string;
  profile?: Profile;
  timeoutMs?: number;
}

export interface DiagnosticsResponse {
  runId: string;
  kind: 'diagnostics';
  profile: Profile;
  templateVersion: string;
  templateCommit: string;
  commandArgs: string[];
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  containers: ContainerSummary | null;
  diskRoot: DiskRootSummary | null;
  checks: NormalizedCheck[];
}

export interface BackupInspectRequest {
  templateDir: string;
  dataDir?: string;
  maxAgeHours?: number;
}

export interface BackupTargetReport {
  target: 'immich' | 'paperless';
  pattern: string;
  latestFile: string | null;
  sizeBytes: number | null;
  modifiedAt: string | null;
  ageHours: number | null;
  level1Status: CheckStatus;
  level2Status: CheckStatus;
  status: CheckStatus;
  errorCode: string | null;
}

export interface LocalBackupCoverageSummary {
  configured: boolean;
  repoCount: number;
  snapshotCount: number;
  latestSnapshotAt: string | null;
  ageHours: number | null;
  status: CheckStatus;
  errorCode: string | null;
}

export interface OffsiteBackupCoverageSummary {
  configured: boolean;
  configPresent: boolean;
  repoCount: number;
  activePlanCount: number;
  schemes: string[];
  remoteProbed: false;
  status: CheckStatus;
  errorCode: string | null;
}

export interface BackupCoverageSummary {
  local: LocalBackupCoverageSummary;
  offsite: OffsiteBackupCoverageSummary;
}

export interface BackupInspectResponse {
  runId: string;
  kind: 'backup_inspect';
  templateVersion: string;
  templateCommit: string;
  validationLevel: string;
  validationScope: string;
  provesApplicationRecovery: boolean;
  maxAgeHours: number;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  targets: BackupTargetReport[];
  coverage?: BackupCoverageSummary;
  checks: NormalizedCheck[];
}

export interface RestoreDrillRequest {
  templateDir: string;
  dataDir?: string;
  timeoutMs?: number;
}

export interface RestoreDrillTargetReport {
  target: 'immich' | 'paperless';
  pattern: string;
  latestFile: string | null;
  image: string;
  isClusterDump: boolean;
  archiveStatus: CheckStatus;
  sqlRestoreStatus: CheckStatus;
  tableCount: number | null;
  durationMs: number;
  status: CheckStatus;
  errorCode: string | null;
}

export interface RestoreDrillResponse {
  runId: string;
  kind: 'restore_drill';
  templateVersion: string;
  templateCommit: string;
  validationLevel: string;
  validationScope: string;
  provesSqlRestore: boolean;
  provesApplicationRecovery: boolean;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  targets: RestoreDrillTargetReport[];
  checks: NormalizedCheck[];
}

export interface RunSummary {
  id: string;
  kind: RunKind;
  templateVersion: string;
  templateCommit: string;
  profile: Profile;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  containers: ContainerSummary | null;
  diskRoot: DiskRootSummary | null;
  checkCount: number;
}

export interface RunsListResponse {
  runs: RunSummary[];
}

export interface RunDetail extends RunSummary {
  checks: NormalizedCheck[];
}

export interface ApiErrorBody {
  errorCode: string;
}

export type PhotoLayout = 'preserve' | 'by-year-month';

export interface PhotoExtensionCount {
  ext: string;
  count: number;
  bytes: number;
}

export interface PhotoScanResponse {
  runId: string;
  kind: 'photo_migration';
  mode: 'scan';
  originalsPreserved: true;
  totalFilesScanned: number;
  mediaFiles: number;
  ignoredFiles: number;
  unreadableFiles: number;
  totalBytes: number;
  duplicateGroups: number;
  duplicateFiles: number;
  extensionBreakdown: PhotoExtensionCount[];
  truncated: boolean;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checks: NormalizedCheck[];
}

export interface PhotoMigrateResponse {
  runId: string;
  kind: 'photo_migration';
  mode: 'migrate';
  layout: PhotoLayout;
  originalsPreserved: true;
  totalMediaFiles: number;
  copiedFiles: number;
  alreadyPresentFiles: number;
  conflictFiles: number;
  failedFiles: number;
  copiedBytes: number;
  integrityMismatchFiles: number;
  truncated: boolean;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checks: NormalizedCheck[];
}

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

export interface BudgetCategoryTotal {
  category: string;
  count: number;
  inflowCents: number;
  outflowCents: number;
  netCents: number;
}

export interface BudgetAnalyzeResponse {
  runId: string;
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
  reconciliation: {
    status: 'balanced' | 'mismatch' | 'not_checked';
    startingBalanceCents: number | null;
    expectedEndingBalanceCents: number | null;
    computedEndingBalanceCents: number | null;
    differenceCents: number | null;
  };
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checks: NormalizedCheck[];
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

export interface BudgetIntelResponse {
  runId: string;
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

export interface ImmichGoStatus {
  installed: boolean;
  version: string | null;
  errorCode: string | null;
  suggestedCommand: string;
}

export interface ImmichStatusResponse {
  reachable: boolean;
  apiKeyProvided: boolean;
  photos: number | null;
  videos: number | null;
  usageBytes: number | null;
  status: RunStatus;
  errorCode: string | null;
  durationMs: number;
  checks: NormalizedCheck[];
}

export interface StarterRecipe {
  day: string;
  slug: string;
  name: string;
  description: string;
  prepTime: string;
  cookTime: string;
  servings: number;
  tags: string[];
  ingredients: Array<{ text: string; aisle: string }>;
  instructions: string[];
}

export interface MealieStarterPack {
  packVersion: string;
  recipeCount: number;
  recipes: StarterRecipe[];
  shoppingListByAisle: Record<string, string[]>;
}

export interface MealiePreloadResult {
  createdCount: number;
  skippedExistingCount: number;
  failedCount: number;
  errorCode: string | null;
}
