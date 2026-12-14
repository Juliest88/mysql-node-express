import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type {
  AnalyzeCoverageOptions,
  CoverageReport,
  FileCoverageSummary,
  MetricsById,
  MetricSummary,
  ThresholdsById,
} from './coverage.types.ts';
import { analyzeCoverage, METRICS, parseLcov } from './coverage-analysis.ts';

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const HTML_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
});

// For plain text and double-quoted attributes only, never URLs, scripts, or markup.
function escapeHtmlText(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (character) => HTML_ENTITIES[character] ?? character);
}

/**
 * HTML rendering.
 */
function formatPercent(value: number | null): string {
  return value === null ? 'N/A' : `${value.toFixed(2)}%`;
}

function metricClass(percent: number | null, threshold: number): string {
  if (percent === null) return 'neutral';
  if (percent === 100) return 'perfect';
  if (percent >= threshold) return 'passed';

  return 'failed';
}

function renderProgress(percent: number | null): string {
  if (percent === null) return '';

  return `
    <progress
      value="${percent}"
      max="100"
      aria-label="Coverage ${formatPercent(percent)}"
    ></progress>
  `;
}

function renderMetric(metric: MetricSummary, threshold: number): string {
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

function renderMetricCards(report: CoverageReport): string {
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

function renderMetricCells(metrics: MetricsById, thresholds: ThresholdsById): string {
  return METRICS.map(
    ({ id }) => `
    <td>
      ${renderMetric(metrics[id], thresholds[id])}
    </td>
  `,
  ).join('');
}

function renderGaps(row: FileCoverageSummary): string {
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

function renderFileRow(row: FileCoverageSummary, thresholds: ThresholdsById): string {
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

function renderSummary({ summary, passed }: CoverageReport): string {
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

export function renderHtml(report: CoverageReport): string {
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
  options: AnalyzeCoverageOptions = {},
): string {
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
function runCli(): void {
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
