import { readFileSync, writeFileSync } from 'node:fs';

const escape = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const metrics = [
  ['Lines', 'LH', 'LF'],
  ['Branches', 'BRH', 'BRF'],
  ['Functions', 'FNH', 'FNF'],
];
const rows = readFileSync('coverage/lcov.info', 'utf8')
  .split('end_of_record')
  .flatMap((record) => {
    const fields = Object.fromEntries(
      record
        .trim()
        .split('\n')
        .filter((line) => /^(SF|LH|LF|BRH|BRF|FNH|FNF):/.test(line))
        .map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1)]),
    );
    return fields.SF ? [fields] : [];
  });
const totals = Object.fromEntries(
  metrics
    .flatMap(([, hit, found]) => [hit, found])
    .map((key) => [key, rows.reduce((sum, row) => sum + Number(row[key] ?? 0), 0)]),
);
function cell(row, hit, found) {
  const total = Number(row[found] ?? 0);
  const covered = Number(row[hit] ?? 0);
  const percent = total ? (covered / total) * 100 : null;
  return `<td>${percent === null ? 'N/A' : `${percent.toFixed(1)}%`} <small>${covered}/${total}</small></td>`;
}
const cells = (row) => metrics.map(([, hit, found]) => cell(row, hit, found)).join('');
writeFileSync(
  'coverage/index.html',
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Test coverage</title><style>body{font:16px system-ui;margin:40px auto;max-width:1000px;padding:0 20px;color:#182230;background:#f8fafc}table{border-collapse:collapse;width:100%;background:white}th,td{padding:12px;text-align:left;border-bottom:1px solid #dbe3ea}th{background:#e7edf4}small{color:#586579;white-space:nowrap}h1{letter-spacing:-.04em}code{overflow-wrap:anywhere}</style><h1>Test coverage</h1><p>Native Node.js LCOV summary. Files not loaded by the runner may be absent. N/A means no recorded denominator.</p><table><thead><tr><th>File</th>${metrics.map(([label]) => `<th>${label}</th>`).join('')}</tr></thead><tbody><tr><th>Total</th>${cells(totals)}</tr>${rows.map((row) => `<tr><td><code>${escape(row.SF)}</code></td>${cells(row)}</tr>`).join('')}</tbody></table></html>`,
);
console.log('HTML summary: coverage/index.html');
