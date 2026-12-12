import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadConfig } from '../src/config/index.ts';
import { USER_PUBLIC_FIELDS } from '../src/modules/users/models/user.model.ts';
import { createDatabase } from '../src/shared/db/index.ts';

type JsonRecord = Record<string, unknown>;
type QueryParams = readonly unknown[];

interface QueryDefinition {
  readonly name: string;
  readonly sql: string;
  readonly params: QueryParams;
}

interface RequiredIndexSpec {
  readonly column: string;
  readonly name?: string;
  readonly unique: boolean;
}

interface NormalizedIndex {
  name: string;
  unique: boolean;
  visible: boolean;
  type: string | null;
  columns: Array<string | null>;
  fullLength: boolean;
}

interface IndexValidationIssue {
  code: 'MISSING_REQUIRED_INDEX';
  column: string;
  message: string;
}

interface NormalizedPlanRow {
  table: string | null;
  accessType: string | null;
  selectedIndex: string | null;
  possibleIndexes: string | null;
  estimatedRows: number | null;
  filteredPercent: number | null;
  extra: string;
}

interface PlanWarning {
  code: 'FULL_TABLE_SCAN' | 'FULL_INDEX_SCAN' | 'FILESORT' | 'TEMPORARY_TABLE';
  query: string;
  message: string;
}

interface PlanInspectionResult {
  plan: NormalizedPlanRow[];
  warnings: PlanWarning[];
}

interface InspectedQueryReport {
  name: string;
  plan: NormalizedPlanRow[];
  jsonPlan: JsonRecord;
  runtimePlan: string | null;
  warnings: PlanWarning[];
}

interface ExplainReportSummary {
  queries: number;
  indexes: number;
  errors: number;
  warnings: number;
}

interface ExplainReport {
  schemaVersion: 1;
  generatedAt: string;
  strict: boolean;
  analyze: boolean;
  success: boolean;
  summary: ExplainReportSummary;
  indexes: NormalizedIndex[];
  queries: InspectedQueryReport[];
  issues: IndexValidationIssue[];
  warnings: PlanWarning[];
}

interface RunExplainOptions {
  strict?: boolean;
  analyze?: boolean;
}

interface ExplainOptions {
  readonly strict: boolean;
  readonly analyze: boolean;
}

interface DatabaseAdapter {
  query(sql: string, params?: QueryParams): Promise<unknown>;
  close(): Promise<void>;
}

interface PlanRuleContext {
  name: string;
  row: NormalizedPlanRow;
}

type PlanRule = (context: PlanRuleContext, warnings: PlanWarning[]) => void;

const REPORT_PATH = fileURLToPath(new URL('../coverage/query-plans.json', import.meta.url));

const PUBLIC_COLUMNS = USER_PUBLIC_FIELDS.join(', ');

function defineQuery(name: string, sql: string, params: readonly unknown[]): QueryDefinition {
  return Object.freeze({
    name,
    sql: sql.trim(),
    params: Object.freeze([...params]),
  });
}

const QUERIES: readonly QueryDefinition[] = Object.freeze([
  defineQuery(
    'cursor pagination',
    `SELECT ${PUBLIC_COLUMNS}
     FROM user
     WHERE id > ?
     ORDER BY id ASC
     LIMIT ?`,
    [0, 100],
  ),

  defineQuery(
    'username lookup',
    `SELECT ${PUBLIC_COLUMNS}
     FROM user
     WHERE username = ?
     LIMIT 1`,
    ['benchmark_nonexistent'],
  ),

  defineQuery(
    'credentials email lookup',
    `SELECT ${PUBLIC_COLUMNS}, password
     FROM user
     WHERE email = ?
     LIMIT 1`,
    ['benchmark@example.invalid'],
  ),
]);

const REQUIRED_INDEXES: readonly RequiredIndexSpec[] = Object.freeze([
  Object.freeze({
    column: 'id',
    name: 'PRIMARY',
    unique: true,
  }),
  Object.freeze({
    column: 'username',
    unique: true,
  }),
  Object.freeze({
    column: 'email',
    unique: true,
  }),
]);

/**
 * Shared validation utilities.
 */
function isObject(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const number = Number(value);

  return Number.isFinite(number) ? number : null;
}

function requireRows(rows: unknown, context: string): JsonRecord[] {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`Empty or invalid result: ${context}`);
  }

  if (!rows.every(isObject)) {
    throw new Error(`Invalid result rows: ${context}`);
  }

  return rows;
}

/**
 * Index inspection.
 */
function groupIndexes(rows: readonly JsonRecord[]): Map<string, JsonRecord[]> {
  const indexes = new Map<string, JsonRecord[]>();

  for (const row of rows) {
    const name = row.Key_name;

    if (typeof name !== 'string' || name.length === 0) {
      throw new Error('Invalid index metadata: missing Key_name');
    }

    const entries = indexes.get(name);
    if (entries) {
      entries.push(row);
    } else {
      indexes.set(name, [row]);
    }
  }

  return indexes;
}

function normalizeIndex(name: string, entries: readonly JsonRecord[]): NormalizedIndex {
  const columns = [...entries].sort((a, b) => Number(a.Seq_in_index) - Number(b.Seq_in_index));

  const type = columns[0]?.Index_type;

  return {
    name,
    unique: columns.every((row) => toNullableNumber(row.Non_unique) === 0),
    visible: columns.every((row) => row.Visible === 'YES'),
    type: typeof type === 'string' ? type : null,
    columns: columns.map((row) => (typeof row.Column_name === 'string' ? row.Column_name : null)),
    fullLength: columns.every((row) => row.Sub_part === null || row.Sub_part === undefined),
  };
}

export function normalizeIndexes(rows: unknown): NormalizedIndex[] {
  if (!Array.isArray(rows) || !rows.every(isObject)) {
    throw new Error('Invalid index metadata');
  }

  return [...groupIndexes(rows)]
    .map(([name, entries]) => normalizeIndex(name, entries))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function matchesIndex(index: NormalizedIndex, requirement: RequiredIndexSpec): boolean {
  return (
    (!requirement.name || index.name === requirement.name) &&
    index.unique === requirement.unique &&
    index.visible &&
    index.type === 'BTREE' &&
    index.fullLength &&
    index.columns.length === 1 &&
    index.columns[0] === requirement.column
  );
}

export function validateIndexes(indexes: readonly NormalizedIndex[]): IndexValidationIssue[] {
  return REQUIRED_INDEXES.filter(
    (requirement) => !indexes.some((index) => matchesIndex(index, requirement)),
  ).map(({ column }) => ({
    code: 'MISSING_REQUIRED_INDEX',
    column,
    message: `Missing visible unique BTREE index on user.${column}`,
  }));
}

/**
 * Execution plan normalization.
 */
function normalizePlanRow(row: JsonRecord): NormalizedPlanRow {
  return {
    table: typeof row.table === 'string' ? row.table : null,
    accessType: typeof row.type === 'string' ? row.type : null,
    selectedIndex: typeof row.key === 'string' ? row.key : null,
    possibleIndexes: typeof row.possible_keys === 'string' ? row.possible_keys : null,
    estimatedRows: toNullableNumber(row.rows),
    filteredPercent: toNullableNumber(row.filtered),
    extra: String(row.Extra ?? ''),
  };
}

function createWarning(code: PlanWarning['code'], query: string, message: string): PlanWarning {
  return {
    code,
    query,
    message,
  };
}

/**
 * Execution plan rules.
 */
function inspectFullTableScan({ name, row }: PlanRuleContext, warnings: PlanWarning[]): void {
  if (row.accessType !== 'ALL') return;

  warnings.push(
    createWarning('FULL_TABLE_SCAN', name, `Full table scan on ${row.table ?? 'unknown table'}`),
  );
}

function inspectFullIndexScan({ name, row }: PlanRuleContext, warnings: PlanWarning[]): void {
  if (row.accessType !== 'index') return;

  warnings.push(
    createWarning(
      'FULL_INDEX_SCAN',
      name,
      `Full index scan using ${row.selectedIndex ?? 'unknown index'}`,
    ),
  );
}

function inspectFilesort({ name, row }: PlanRuleContext, warnings: PlanWarning[]): void {
  if (!/\bUsing filesort\b/i.test(row.extra)) return;

  warnings.push(createWarning('FILESORT', name, 'Execution plan requires an additional sort'));
}

function inspectTemporaryTable({ name, row }: PlanRuleContext, warnings: PlanWarning[]): void {
  if (!/\bUsing temporary\b/i.test(row.extra)) return;

  warnings.push(createWarning('TEMPORARY_TABLE', name, 'Execution plan uses a temporary table'));
}

const PLAN_RULES: readonly PlanRule[] = Object.freeze([
  inspectFullTableScan,
  inspectFullIndexScan,
  inspectFilesort,
  inspectTemporaryTable,
]);

function deduplicateWarnings(warnings: readonly PlanWarning[]): PlanWarning[] {
  return [
    ...new Map(
      warnings.map((warning) => [`${warning.code}:${warning.query}:${warning.message}`, warning]),
    ).values(),
  ];
}

export function inspectPlan(name: string, rows: unknown): PlanInspectionResult {
  const plan = requireRows(rows, name).map(normalizePlanRow);

  const warnings: PlanWarning[] = [];

  for (const row of plan) {
    const context: PlanRuleContext = { name, row };

    for (const rule of PLAN_RULES) {
      rule(context, warnings);
    }
  }

  return {
    plan,
    warnings: deduplicateWarnings(warnings),
  };
}

/**
 * MySQL EXPLAIN adapters.
 */
function extractExplainValue(rows: unknown): unknown {
  const [row] = requireRows(rows, 'EXPLAIN');
  if (row === undefined) throw new Error('Empty or invalid result: EXPLAIN');

  const value = row.EXPLAIN ?? Object.values(row)[0];

  if (value === null || value === undefined || value === '') {
    throw new Error('MySQL returned an invalid execution plan');
  }

  return value;
}

async function readTraditionalPlan(
  db: DatabaseAdapter,
  query: QueryDefinition,
): Promise<PlanInspectionResult> {
  const rows = await db.query(`EXPLAIN FORMAT=TRADITIONAL ${query.sql}`, query.params);

  return inspectPlan(query.name, rows);
}

async function readJsonPlan(db: DatabaseAdapter, query: QueryDefinition): Promise<JsonRecord> {
  const rows = await db.query(`EXPLAIN FORMAT=JSON ${query.sql}`, query.params);

  const value = extractExplainValue(rows);

  const plan: unknown = typeof value === 'string' ? JSON.parse(value) : value;

  if (!isObject(plan)) {
    throw new Error(`Invalid JSON execution plan: ${query.name}`);
  }

  return plan;
}

async function readRuntimePlan(db: DatabaseAdapter, query: QueryDefinition): Promise<string> {
  const rows = await db.query(`EXPLAIN ANALYZE FORMAT=TREE ${query.sql}`, query.params);

  const plan = extractExplainValue(rows);

  if (typeof plan !== 'string') {
    throw new Error(`Invalid runtime execution plan: ${query.name}`);
  }

  return plan;
}

/**
 * Query diagnostics orchestration.
 */
async function inspectQuery(
  db: DatabaseAdapter,
  query: QueryDefinition,
  analyze: boolean,
): Promise<InspectedQueryReport> {
  const { plan, warnings } = await readTraditionalPlan(db, query);

  const jsonPlan = await readJsonPlan(db, query);

  const runtimePlan = analyze ? await readRuntimePlan(db, query) : null;

  return {
    name: query.name,
    plan,
    jsonPlan,
    runtimePlan,
    warnings,
  };
}

async function inspectQueries(
  db: DatabaseAdapter,
  analyze: boolean,
): Promise<InspectedQueryReport[]> {
  const queries: InspectedQueryReport[] = [];

  // Run sequentially to minimize interference
  // between execution-plan measurements.
  for (const query of QUERIES) {
    queries.push(await inspectQuery(db, query, analyze));
  }

  return queries;
}

/**
 * Report aggregation.
 */
function createReport({
  indexes,
  issues,
  queries,
  strict,
  analyze,
}: {
  indexes: NormalizedIndex[];
  issues: IndexValidationIssue[];
  queries: InspectedQueryReport[];
  strict: boolean;
  analyze: boolean;
}): ExplainReport {
  const warnings = queries.flatMap((query) => query.warnings);

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    strict,
    analyze,
    success: issues.length === 0 && (!strict || warnings.length === 0),
    summary: {
      queries: queries.length,
      indexes: indexes.length,
      errors: issues.length,
      warnings: warnings.length,
    },
    indexes,
    queries,
    issues,
    warnings,
  };
}

/**
 * Public diagnostics API.
 *
 * The caller owns the database lifecycle.
 */
export async function runExplain(
  db: DatabaseAdapter,
  { strict = false, analyze = true }: RunExplainOptions = {},
): Promise<ExplainReport> {
  if (!db || typeof db.query !== 'function') {
    throw new Error('A valid database adapter is required');
  }

  const indexRows = await db.query('SHOW INDEX FROM user');

  const indexes = normalizeIndexes(indexRows);
  const issues = validateIndexes(indexes);

  const queries = await inspectQueries(db, analyze);

  return createReport({
    indexes,
    issues,
    queries,
    strict,
    analyze,
  });
}

/**
 * Terminal presentation.
 */
function printIndexes(indexes: readonly NormalizedIndex[]): void {
  console.log('\n=== Database indexes ===');

  console.table(
    indexes.map((index) => ({
      ...index,
      columns: index.columns.join(', '),
    })),
  );
}

function printQuery(query: InspectedQueryReport): void {
  console.log(`\n=== ${query.name} ===`);

  console.table(query.plan);

  if (query.runtimePlan !== null) {
    console.log(query.runtimePlan);
  }
}

function printDiagnostics(report: ExplainReport): void {
  for (const issue of report.issues) {
    console.error(`[ERROR] ${issue.code}: ${issue.message}`);
  }

  for (const warning of report.warnings) {
    console.warn(`[WARN] ${warning.code}: ${warning.query}: ${warning.message}`);
  }
}

function printReport(report: ExplainReport): void {
  printIndexes(report.indexes);

  for (const query of report.queries) {
    printQuery(query);
  }

  printDiagnostics(report);

  console.log('\n=== Query diagnostics summary ===');

  console.table([report.summary]);

  console.log(`Strict mode: ${report.strict ? 'enabled' : 'disabled'}`);

  console.log(`Runtime analysis: ${report.analyze ? 'enabled' : 'disabled'}`);

  if (report.success) {
    console.log('Query plan checks passed.');
  } else {
    console.error('Query plan checks failed.');
  }
}

/**
 * JSON report adapter.
 */
export function saveReport(report: ExplainReport, outputPath: string = REPORT_PATH): string {
  mkdirSync(dirname(outputPath), {
    recursive: true,
  });

  writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });

  return outputPath;
}

/**
 * Environment configuration.
 */
function parseBoolean(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;

  throw new Error(`${name} must be either true or false`);
}

export function parseOptions(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ExplainOptions {
  return Object.freeze({
    strict: parseBoolean(env.EXPLAIN_STRICT, false, 'EXPLAIN_STRICT'),
    analyze: parseBoolean(env.EXPLAIN_ANALYZE, true, 'EXPLAIN_ANALYZE'),
  });
}

/**
 * CLI composition root.
 */
async function runCli(): Promise<void> {
  const options = parseOptions();

  rmSync(REPORT_PATH, { force: true });

  const db = createDatabase(loadConfig().db) as unknown as DatabaseAdapter;

  let operationFailed = false;
  let operationError: unknown;

  try {
    const report = await runExplain(db, options);

    printReport(report);

    const outputPath = saveReport(report);

    console.log(`JSON report: ${outputPath}`);

    if (!report.success) {
      process.exitCode = 1;
    }
  } catch (error) {
    operationFailed = true;
    operationError = error;
  }

  try {
    await db.close();
  } catch (error) {
    if (!operationFailed) {
      throw error;
    }

    console.error('Database cleanup failed after diagnostics failure.');
  }

  if (operationFailed) {
    throw operationError;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runCli();
  } catch (error) {
    const failure = error as { code?: unknown; name?: unknown } | null;
    console.error(`Query diagnostics failed: ${failure?.code ?? failure?.name ?? 'UNKNOWN_ERROR'}`);

    process.exitCode = 1;
  }
}
