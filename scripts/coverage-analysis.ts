import { isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import type {
  AnalyzeCoverageOptions,
  CoverageRecord,
  CoverageReport,
  CoverageStatus,
  CoverageSummaryCounts,
  FileCoverageSummary,
  GatesById,
  MetricId,
  MetricsById,
  MetricSummary,
  ThresholdsById,
} from './coverage.types.ts';
import { QUALITY_THRESHOLDS } from './coverage-policy.ts';

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url));

interface MetricDefinition {
  readonly id: MetricId;
  readonly label: string;
  readonly hit: string;
  readonly found: string;
}

type RecordHandler = (record: CoverageRecord, value: string) => void;

export const METRICS: readonly MetricDefinition[] = Object.freeze([
  Object.freeze({
    id: 'lines',
    label: 'Lines',
    hit: 'LH',
    found: 'LF',
  }),
  Object.freeze({
    id: 'branches',
    label: 'Branches',
    hit: 'BRH',
    found: 'BRF',
  }),
  Object.freeze({
    id: 'functions',
    label: 'Functions',
    hit: 'FNH',
    found: 'FNF',
  }),
]);

const SUMMARY_FIELDS = new Set(METRICS.flatMap(({ hit, found }) => [hit, found]));

function parseCount(value: string, field: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error(`Invalid LCOV value for ${field}: ${value}`);
  }

  const count = Number(value);

  if (!Number.isSafeInteger(count)) {
    throw new Error(`Invalid LCOV count for ${field}`);
  }

  return count;
}

function parseLineNumber(value: string): number {
  const line = parseCount(value, 'line number');

  if (line < 1) {
    throw new Error('Invalid LCOV line number');
  }

  return line;
}

/**
 * Convert line numbers into compact ranges.
 *
 * Example: [1, 2, 3, 7, 9, 10] => "1-3, 7, 9-10"
 */
function compressRanges(lineNumbers: Iterable<number>): string {
  const sorted = [...new Set(lineNumbers)].sort((a, b) => a - b);
  const ranges: [number, number][] = [];

  for (const line of sorted) {
    const last = ranges.at(-1);

    if (last && line === last[1] + 1) {
      last[1] = line;
    } else {
      ranges.push([line, line]);
    }
  }

  return ranges
    .map(([start, end]) => (start === end ? String(start) : `${start}-${end}`))
    .join(', ');
}

/**
 * LCOV parser.
 */
function createRecord(): CoverageRecord {
  return {
    file: null,
    summary: new Map<string, number>(),
    uncoveredLines: new Set<number>(),
    uncoveredBranches: new Set<number>(),
  };
}

function parseLineCoverage(record: CoverageRecord, value: string): void {
  const [line, hits] = value.split(',');

  const lineNumber = parseLineNumber(line);

  if (parseCount(hits, 'DA hits') === 0) {
    record.uncoveredLines.add(lineNumber);
  }
}

function parseBranchCoverage(record: CoverageRecord, value: string): void {
  const [line, block, branch, taken] = value.split(',');

  const lineNumber = parseLineNumber(line);

  parseCount(block, 'BRDA block');
  parseCount(branch, 'BRDA branch');

  const hits = taken === '-' ? 0 : parseCount(taken, 'BRDA taken');

  if (hits === 0) {
    record.uncoveredBranches.add(lineNumber);
  }
}

const RECORD_HANDLERS: Readonly<Record<string, RecordHandler>> = Object.freeze({
  SF(record: CoverageRecord, value: string): void {
    record.file = value;
  },

  DA: parseLineCoverage,
  BRDA: parseBranchCoverage,
});

function parseRecordLine(record: CoverageRecord, line: string): void {
  const separator = line.indexOf(':');

  if (separator === -1) return;

  const field = line.slice(0, separator);
  const value = line.slice(separator + 1);

  if (SUMMARY_FIELDS.has(field)) {
    if (record.summary.has(field)) {
      throw new Error(`Duplicate LCOV summary field: ${field}`);
    }

    record.summary.set(field, parseCount(value, field));
    return;
  }

  if (Object.hasOwn(RECORD_HANDLERS, field)) {
    RECORD_HANDLERS[field](record, value);
  }
}

function validateRecord(record: CoverageRecord): void {
  if (!record.file) {
    throw new Error('LCOV record is missing its source file');
  }

  for (const { hit, found } of METRICS) {
    const hasHit = record.summary.has(hit);
    const hasFound = record.summary.has(found);

    if (hasHit !== hasFound) {
      throw new Error(`Incomplete LCOV metric ${hit}/${found}: ${record.file}`);
    }

    const hitCount = record.summary.get(hit);
    const foundCount = record.summary.get(found);

    if (hasHit && hitCount !== undefined && foundCount !== undefined && hitCount > foundCount) {
      throw new Error(`Invalid LCOV metric ${hit}/${found}: ${record.file}`);
    }
  }
}

export function parseLcov(source: string): CoverageRecord[] {
  const records: CoverageRecord[] = [];
  let record = createRecord();

  for (const line of source.split(/\r?\n/)) {
    if (line === 'end_of_record') {
      validateRecord(record);
      records.push(record);
      record = createRecord();
      continue;
    }

    if (line.trim()) {
      parseRecordLine(record, line);
    }
  }

  if (record.file) {
    throw new Error('Incomplete LCOV record: missing end_of_record');
  }

  if (records.length === 0) {
    throw new Error('No coverage records found in LCOV report');
  }

  return records;
}

/**
 * Coverage analysis.
 */
function calculateMetric(covered: number, total: number): MetricSummary {
  return {
    covered,
    total,
    percent: total > 0 ? (covered / total) * 100 : null,
  };
}

function extractMetrics(record: CoverageRecord): MetricsById {
  return Object.fromEntries(
    METRICS.map(({ id, hit, found }) => [
      id,
      calculateMetric(record.summary.get(hit) ?? 0, record.summary.get(found) ?? 0),
    ]),
  ) as MetricsById;
}

function normalizeFile(file: string, projectRoot: string): string {
  const path = isAbsolute(file) ? relative(projectRoot, file) : file;

  return path.replaceAll('\\', '/');
}

function recordedPercentages(metrics: MetricsById): number[] {
  return Object.values(metrics)
    .map(({ percent }) => percent)
    .filter((percent): percent is number => percent !== null);
}

function minimumCoverage(metrics: MetricsById): number | null {
  const percentages = recordedPercentages(metrics);

  return percentages.length ? Math.min(...percentages) : null;
}

function isPerfect(metrics: MetricsById): boolean {
  const percentages = recordedPercentages(metrics);

  return percentages.length > 0 && percentages.every((percent) => percent === 100);
}

function validateThresholds(thresholds: ThresholdsById): void {
  for (const { id } of METRICS) {
    const value = thresholds[id];

    if (!Number.isFinite(value) || value < 0 || value > 100) {
      throw new Error(`Invalid coverage threshold: ${id}`);
    }
  }
}

function evaluateGates(metrics: MetricsById, thresholds: ThresholdsById): GatesById {
  return Object.fromEntries(
    METRICS.map(({ id }) => {
      const percent = metrics[id].percent;

      return [id, percent === null ? null : percent >= thresholds[id]];
    }),
  ) as GatesById;
}

function coverageStatus(metrics: MetricsById, thresholds: ThresholdsById): CoverageStatus {
  const gates = Object.values(evaluateGates(metrics, thresholds));

  if (gates.includes(false)) return 'failed';

  if (gates.every((gate) => gate === null)) {
    return 'unknown';
  }

  return isPerfect(metrics) ? 'perfect' : 'passed';
}

function createFileSummary(
  record: CoverageRecord,
  projectRoot: string,
  thresholds: ThresholdsById,
): FileCoverageSummary {
  const metrics = extractMetrics(record);

  return {
    file: normalizeFile(record.file!, projectRoot),
    metrics,
    minimum: minimumCoverage(metrics),
    status: coverageStatus(metrics, thresholds),
    uncoveredLines: compressRanges(record.uncoveredLines),
    uncoveredBranches: compressRanges(record.uncoveredBranches),
  };
}

function calculateTotals(rows: readonly FileCoverageSummary[]): MetricsById {
  return Object.fromEntries(
    METRICS.map(({ id }) => {
      const totals = rows.reduce(
        (sum, row) => ({
          covered: sum.covered + row.metrics[id].covered,
          total: sum.total + row.metrics[id].total,
        }),
        { covered: 0, total: 0 },
      );

      return [id, calculateMetric(totals.covered, totals.total)];
    }),
  ) as MetricsById;
}

function ensureUniqueFiles(rows: readonly FileCoverageSummary[]): void {
  const seen = new Set<string>();

  for (const { file } of rows) {
    if (seen.has(file)) {
      throw new Error(`Multiple LCOV records for ${file}; merge LCOV traces first`);
    }

    seen.add(file);
  }
}

export function analyzeCoverage(
  records: readonly CoverageRecord[],
  {
    projectRoot = PROJECT_ROOT,
    thresholds = QUALITY_THRESHOLDS as ThresholdsById,
  }: AnalyzeCoverageOptions = {},
): CoverageReport {
  validateThresholds(thresholds);

  const rows = records.map((record) => createFileSummary(record, projectRoot, thresholds));

  ensureUniqueFiles(rows);

  rows.sort(
    (a, b) => (a.minimum ?? Infinity) - (b.minimum ?? Infinity) || a.file.localeCompare(b.file),
  );

  const totals = calculateTotals(rows);
  const gates = evaluateGates(totals, thresholds);

  const summary: CoverageSummaryCounts = {
    files: rows.length,
    perfect: 0,
    passed: 0,
    failed: 0,
    unknown: 0,
  };

  for (const row of rows) {
    summary[row.status]++;
  }

  return {
    rows,
    totals,
    gates,
    thresholds,
    summary,
    passed: Object.values(gates).every((gate) => gate === true),
  };
}
