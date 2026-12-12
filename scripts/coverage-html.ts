import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { QUALITY_THRESHOLDS } from './coverage-policy.ts';

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url));

const METRICS = Object.freeze([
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

const HTML_ENTITIES = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
});

// For plain text and double-quoted attributes only, never URLs, scripts, or markup.
function escapeHtmlText(value) {
  return String(value).replace(/[&<>"']/g, (character) => HTML_ENTITIES[character]);
}

function parseCount(value, field) {
  if (!/^\d+$/.test(value)) {
    throw new Error(`Invalid LCOV value for ${field}: ${value}`);
  }

  const count = Number(value);

  if (!Number.isSafeInteger(count)) {
    throw new Error(`Invalid LCOV count for ${field}`);
  }

  return count;
}

function parseLineNumber(value) {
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
export function compressRanges(lineNumbers: Iterable<number>) {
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

type CoverageRecord = {
  file: string | null;
  summary: Map<string, number>;
  uncoveredLines: Set<number>;
  uncoveredBranches: Set<number>;
};

function createRecord(): CoverageRecord {
  return {
    file: null,
    summary: new Map(),
    uncoveredLines: new Set(),
    uncoveredBranches: new Set(),
  };
}

function parseLineCoverage(record, value) {
  const [line, hits] = value.split(',');

  const lineNumber = parseLineNumber(line);

  if (parseCount(hits, 'DA hits') === 0) {
    record.uncoveredLines.add(lineNumber);
  }
}

function parseBranchCoverage(record, value) {
  const [line, block, branch, taken] = value.split(',');

  const lineNumber = parseLineNumber(line);

  parseCount(block, 'BRDA block');
  parseCount(branch, 'BRDA branch');

  const hits = taken === '-' ? 0 : parseCount(taken, 'BRDA taken');

  if (hits === 0) {
    record.uncoveredBranches.add(lineNumber);
  }
}

const RECORD_HANDLERS = Object.freeze({
  SF(record, value) {
    record.file = value;
  },

  DA: parseLineCoverage,
  BRDA: parseBranchCoverage,
});

function parseRecordLine(record, line) {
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

function validateRecord(record) {
  if (!record.file) {
    throw new Error('LCOV record is missing its source file');
  }

  for (const { hit, found } of METRICS) {
    const hasHit = record.summary.has(hit);
    const hasFound = record.summary.has(found);

    if (hasHit !== hasFound) {
      throw new Error(`Incomplete LCOV metric ${hit}/${found}: ${record.file}`);
    }

    if (hasHit && record.summary.get(hit) > record.summary.get(found)) {
      throw new Error(`Invalid LCOV metric ${hit}/${found}: ${record.file}`);
    }
  }
}

export function parseLcov(source) {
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

function calculateMetric(covered, total) {
  return {
    covered,
    total,
    percent: total > 0 ? (covered / total) * 100 : null,
  };
}

function extractMetrics(record) {
  return Object.fromEntries(
    METRICS.map(({ id, hit, found }) => [
      id,
      calculateMetric(record.summary.get(hit) ?? 0, record.summary.get(found) ?? 0),
    ]),
  );
}

function normalizeFile(file, projectRoot) {
  const path = isAbsolute(file) ? relative(projectRoot, file) : file;

  return path.replaceAll('\\', '/');
}

function recordedPercentages(metrics: Record<string, ReturnType<typeof calculateMetric>>) {
  return Object.values(metrics)
    .map(({ percent }) => percent)
    .filter((percent) => percent !== null);
}

function minimumCoverage(metrics) {
  const percentages = recordedPercentages(metrics);

  return percentages.length ? Math.min(...percentages) : null;
}

function isPerfect(metrics) {
  const percentages = recordedPercentages(metrics);

  return percentages.length > 0 && percentages.every((percent) => percent === 100);
}

function validateThresholds(thresholds) {
  for (const { id } of METRICS) {
    const value = thresholds[id];

    if (!Number.isFinite(value) || value < 0 || value > 100) {
      throw new Error(`Invalid coverage threshold: ${id}`);
    }
  }
}

function evaluateGates(metrics, thresholds) {
  return Object.fromEntries(
    METRICS.map(({ id }) => {
      const percent = metrics[id].percent;

      return [id, percent === null ? null : percent >= thresholds[id]];
    }),
  );
}

function coverageStatus(metrics, thresholds) {
  const gates = Object.values(evaluateGates(metrics, thresholds));

  if (gates.includes(false)) return 'failed';

  if (gates.every((gate) => gate === null)) {
    return 'unknown';
  }

  return isPerfect(metrics) ? 'perfect' : 'passed';
}

function createFileSummary(record, projectRoot, thresholds) {
  const metrics = extractMetrics(record);

  return {
    file: normalizeFile(record.file, projectRoot),
    metrics,
    minimum: minimumCoverage(metrics),
    status: coverageStatus(metrics, thresholds),
    uncoveredLines: compressRanges(record.uncoveredLines),
    uncoveredBranches: compressRanges(record.uncoveredBranches),
  };
}

function calculateTotals(rows) {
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
  );
}

function ensureUniqueFiles(rows) {
  const seen = new Set();

  for (const { file } of rows) {
    if (seen.has(file)) {
      throw new Error(`Multiple LCOV records for ${file}; merge LCOV traces first`);
    }

    seen.add(file);
  }
}

export function analyzeCoverage(
  records,
  { projectRoot = PROJECT_ROOT, thresholds = QUALITY_THRESHOLDS } = {},
) {
  validateThresholds(thresholds);

  const rows = records.map((record) => createFileSummary(record, projectRoot, thresholds));

  ensureUniqueFiles(rows);

  rows.sort(
    (a, b) => (a.minimum ?? Infinity) - (b.minimum ?? Infinity) || a.file.localeCompare(b.file),
  );

  const totals = calculateTotals(rows);
  const gates = evaluateGates(totals, thresholds);

  const summary = {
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

/**
 * HTML rendering.
 */

function formatPercent(value) {
  return value === null ? 'N/A' : `${value.toFixed(2)}%`;
}

function metricClass(percent, threshold) {
  if (percent === null) return 'neutral';
  if (percent === 100) return 'perfect';
  if (percent >= threshold) return 'passed';

  return 'failed';
}

function renderProgress(percent) {
  if (percent === null) return '';

  return `
    <progress
      value="${percent}"
      max="100"
      aria-label="Coverage ${formatPercent(percent)}"
    ></progress>
  `;
}

function renderMetric(metric, threshold) {
  const { percent, covered, total } = metric;
  const status = metricClass(percent, threshold);

  return `
    <div class="metric ${status}">
      <strong>${formatPercent(percent)}</strong>
      <small>${covered}/${total}</small>
      ${renderProgress(percent)}
    </div>
  `;
}

function renderMetricCards(report) {
  return METRICS.map(
    ({ id, label }) => `
    <article class="card">
      <span class="muted">${label}</span>
      ${renderMetric(report.totals[id], report.thresholds[id])}
      <small>
        Quality gate: ${report.thresholds[id]}%
      </small>
    </article>
  `,
  ).join('');
}

function renderMetricCells(metrics, thresholds) {
  return METRICS.map(
    ({ id }) => `
    <td>
      ${renderMetric(metrics[id], thresholds[id])}
    </td>
  `,
  ).join('');
}

function renderGaps(row) {
  const gaps = [
    ['Lines', row.uncoveredLines],
    ['Branch locations', row.uncoveredBranches],
  ].filter(([, value]) => value);

  return gaps.length
    ? gaps
        .map(
          ([label, value]) => `
        <div class="gap">
          <span>${label}</span>
          <code>${escapeHtmlText(value)}</code>
        </div>
      `,
        )
        .join('')
    : '—';
}

function renderFileRow(row, thresholds) {
  return `
    <tr
      data-file="${escapeHtmlText(row.file)}"
      data-status="${row.status}"
      data-minimum="${row.minimum ?? 101}"
      data-lines="${row.metrics.lines.percent ?? 101}"
      data-branches="${row.metrics.branches.percent ?? 101}"
      data-functions="${row.metrics.functions.percent ?? 101}"
    >
      <th scope="row">
        <code>${escapeHtmlText(row.file)}</code>
      </th>
      ${renderMetricCells(row.metrics, thresholds)}
      <td>${renderGaps(row)}</td>
      <td>
        <span class="status ${row.status}">
          ${row.status}
        </span>
      </td>
    </tr>
  `;
}

function renderSummary({ summary, passed }) {
  return `
    <div class="summary">
      <span>Files: <strong>${summary.files}</strong></span>
      <span>Perfect: <strong>${summary.perfect}</strong></span>
      <span>Below target: <strong>${summary.failed}</strong></span>
      <span>No data: <strong>${summary.unknown}</strong></span>
      <span class="${passed ? 'passed' : 'failed'}">
        Aggregate quality gates:
        <strong>${passed ? 'PASS' : 'FAIL / N/A'}</strong>
      </span>
    </div>
  `;
}

const STYLES = `
  :root {
    color-scheme: light dark;
    --background: #f8fafc;
    --surface: #fff;
    --border: #e2e8f0;
    --text: #0f172a;
    --muted: #475569;
    --green: #15803d;
    --amber: #a16207;
    --red: #b91c1c;
    --track: #e2e8f0;
  }

  @media (prefers-color-scheme: dark) {
    :root {
      --background: #0b1120;
      --surface: #111827;
      --border: #293548;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --green: #4ade80;
      --amber: #facc15;
      --red: #fca5a5;
      --track: #293548;
    }
  }

  * { box-sizing: border-box; }

  body {
    margin: 0;
    background: var(--background);
    color: var(--text);
    font: 14px/1.6 system-ui, sans-serif;
  }

  main {
    max-width: 1440px;
    margin: auto;
    padding: 32px 24px;
  }

  h1 {
    margin: 0;
    font-size: 32px;
    letter-spacing: -.04em;
  }

  .muted, small { color: var(--muted); }

  .cards {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 16px;
    margin: 24px 0;
  }

  .card, .panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
  }

  .card { padding: 20px; }

  .card .metric strong { font-size: 30px; }

  .metric {
    display: grid;
    gap: 4px;
    min-width: 100px;
    font-variant-numeric: tabular-nums;
  }

  .metric small { font-weight: normal; }

  .perfect { color: var(--green); }
  .passed { color: var(--green); }
  .failed { color: var(--red); }
  .neutral, .unknown { color: var(--muted); }

  progress {
    appearance: none;
    width: 100%;
    height: 6px;
    border: 0;
    border-radius: 6px;
    overflow: hidden;
    accent-color: currentColor;
  }

  progress::-webkit-progress-bar {
    background: var(--track);
  }

  progress::-webkit-progress-value {
    background: currentColor;
  }

  progress::-moz-progress-bar {
    background: currentColor;
  }

  .summary {
    display: flex;
    flex-wrap: wrap;
    gap: 12px 24px;
    margin: 24px 0;
  }

  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: 12px;
    padding: 16px;
  }

  .toolbar label {
    display: grid;
    gap: 4px;
    color: var(--muted);
  }

  input, select {
    font: inherit;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 9px 12px;
  }

  .search { flex: 1; min-width: 180px; }

  .table-wrapper { overflow-x: auto; }

  table {
    width: 100%;
    border-collapse: collapse;
  }

  th, td {
    padding: 14px;
    text-align: left;
    vertical-align: top;
    border-top: 1px solid var(--border);
  }

  thead th { white-space: nowrap; }

  tbody th { font-weight: 500; }

  .total { background: var(--background); }

  code {
    font: 12px/1.6 ui-monospace, monospace;
    overflow-wrap: anywhere;
  }

  .gap {
    display: grid;
    gap: 2px;
    margin-bottom: 8px;
    color: var(--muted);
  }

  .status {
    font-size: 12px;
    font-weight: 600;
    text-transform: uppercase;
  }

  .footer {
    margin-top: 20px;
    color: var(--muted);
  }

  [hidden] { display: none !important; }

  @media (max-width: 640px) {
    main { padding: 20px 12px; }
    .cards { grid-template-columns: 1fr; }
    h1 { font-size: 26px; }
  }

  @media print {
    .toolbar { display: none; }
    body { background: white; color: black; }
  }
`;

const CLIENT_SCRIPT = `
  const search = document.getElementById('search');
  const filter = document.getElementById('filter');
  const sort = document.getElementById('sort');
  const table = document.getElementById('files');
  const count = document.getElementById('visible-count');

  const rows = Array.from(table.querySelectorAll('tr'));

  function matchesFilter(row) {
    const status = row.dataset.status;

    switch (filter.value) {
      case 'all':
        return true;
      case 'incomplete':
        return status !== 'perfect' && status !== 'unknown';
      default:
        return status === filter.value;
    }
  }

  function compareRows(a, b) {
    if (sort.value === 'file') {
      return a.dataset.file.localeCompare(b.dataset.file);
    }

    return Number(a.dataset[sort.value]) -
      Number(b.dataset[sort.value]) ||
      a.dataset.file.localeCompare(b.dataset.file);
  }

  function update() {
    const query = search.value.trim().toLowerCase();
    let visible = 0;

    for (const row of rows.sort(compareRows)) {
      const matches = row.dataset.file
        .toLowerCase()
        .includes(query);

      row.hidden = !matches || !matchesFilter(row);

      if (!row.hidden) visible++;

      table.appendChild(row);
    }

    count.textContent = visible + ' / ' + rows.length + ' files';
  }

  search.addEventListener('input', update);
  filter.addEventListener('change', update);
  sort.addEventListener('change', update);

  update();
`;

export function renderHtml(report) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport"
        content="width=device-width,initial-scale=1">
  <title>Coverage Dashboard</title>
  <style>${STYLES}</style>
</head>
<body>
  <main>
    <header>
      <h1>Coverage Dashboard</h1>
      <p class="muted">Native Node.js · LCOV analysis</p>
    </header>

    <section class="cards" aria-label="Coverage overview">
      ${renderMetricCards(report)}
    </section>

    ${renderSummary(report)}

    <section class="panel" aria-label="File coverage">
      <div class="toolbar">
        <label class="search">
          Search files
          <input id="search" type="search"
                 placeholder="Search by filename...">
        </label>

        <label>
          Filter
          <select id="filter">
            <option value="all">All files</option>
            <option value="incomplete">Incomplete coverage</option>
            <option value="failed">Below threshold</option>
            <option value="passed">Passing, not perfect</option>
            <option value="perfect">100% recorded coverage</option>
            <option value="unknown">No coverage data</option>
          </select>
        </label>

        <label>
          Sort by
          <select id="sort">
            <option value="minimum">Lowest coverage</option>
            <option value="lines">Lines</option>
            <option value="branches">Branches</option>
            <option value="functions">Functions</option>
            <option value="file">Filename</option>
          </select>
        </label>

        <span id="visible-count"
              class="muted"
              aria-live="polite"></span>
      </div>

      <div class="table-wrapper">
        <table>
          <thead>
            <tr>
              <th scope="col">File</th>
              ${METRICS.map(({ label }) => `<th scope="col">${label}</th>`).join('')}
              <th scope="col">Uncovered</th>
              <th scope="col">Status</th>
            </tr>
          </thead>

          <tbody>
            <tr class="total">
              <th scope="row">Total</th>
              ${renderMetricCells(report.totals, report.thresholds)}
              <td colspan="2">Aggregate coverage</td>
            </tr>
          </tbody>

          <tbody id="files">
            ${report.rows.map((row) => renderFileRow(row, report.thresholds)).join('')}
          </tbody>
        </table>
      </div>
    </section>

    <footer class="footer">
      N/A means no recorded denominator.
      Files not loaded by the test runner may be absent.
      Perfect coverage refers to recorded metrics only.
      Branch locations identify source lines, not individual
      branch expressions.
    </footer>
  </main>

  <script>${CLIENT_SCRIPT}</script>
</body>
</html>`;
}

/**
 * File system adapter.
 */

export function generateHtmlReport(
  lcovPath = 'coverage/lcov.info',
  outputPath = 'coverage/index.html',
  options = {},
) {
  const input = resolve(PROJECT_ROOT, lcovPath);
  const output = resolve(PROJECT_ROOT, outputPath);

  const source = readFileSync(input, 'utf8');
  const records = parseLcov(source);
  const report = analyzeCoverage(records, options);
  const html = renderHtml(report);

  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, html, 'utf8');

  return outputPath;
}

/**
 * CLI adapter.
 */

function runCli() {
  try {
    const output = generateHtmlReport();

    console.log(`HTML summary: ${output}`);
  } catch (error) {
    console.error(
      `Coverage report failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
