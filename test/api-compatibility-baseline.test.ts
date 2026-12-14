import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(
  new URL('../scripts/api/api-compatibility-baseline.sh', import.meta.url),
);
const zeroSha = '0'.repeat(40);

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'mysql-api-policy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = join(root, 'output');
  mkdirSync(output);
  mkdirSync(join(root, '.github'));
  mkdirSync(join(root, 'src/config'), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  git('init', '--initial-branch=trunk');
  git('config', 'user.name', 'Policy Test');
  git('config', 'user.email', 'policy@example.test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', '/dev/null');
  function commit(marker: string, waiver = true) {
    writeFileSync(join(root, 'src/config/openapi.json'), JSON.stringify({ marker }));
    const path = join(root, '.github/oasdiff-approved-breaking-changes.txt');
    if (waiver) writeFileSync(path, marker);
    else rmSync(path, { force: true });
    git('add', '.github', 'src');
    git('commit', '-m', marker);
    return git('rev-parse', 'HEAD');
  }
  const previous = commit('previous');
  const trusted = commit('trusted');
  git('update-ref', 'refs/remotes/origin/trunk', trusted);
  git('checkout', '-b', 'feature');
  const feature = commit('untrusted');
  function run(overrides: Record<string, string>) {
    return spawnSync('sh', [script], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        EVENT_NAME: 'push',
        DEFAULT_BRANCH: 'trunk',
        PR_BASE_SHA: '',
        PR_BASE_REF: '',
        PUSH_BEFORE_SHA: feature,
        PUSH_REF: 'refs/heads/feature',
        RUNNER_TEMP: output,
        ...overrides,
      },
    });
  }
  function check(overrides: Record<string, string>, baseline: string, policy: string) {
    const result = run(overrides);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      readFileSync(join(output, 'openapi-base.json'), 'utf8'),
      JSON.stringify({ marker: baseline }),
    );
    assert.equal(readFileSync(join(output, 'oasdiff-waivers.txt'), 'utf8'), policy);
  }
  return { previous, trusted, feature, git, commit, run, check };
}

test('default-branch PR uses its base revision for both inputs', (t) => {
  const f = fixture(t);
  f.check(
    { EVENT_NAME: 'pull_request', PR_BASE_REF: 'trunk', PR_BASE_SHA: f.previous },
    'previous',
    'previous',
  );
});

test('PR targeting a feature branch ignores feature-controlled waivers', (t) => {
  const f = fixture(t);
  f.check(
    { EVENT_NAME: 'pull_request', PR_BASE_REF: 'feature', PR_BASE_SHA: f.feature },
    'untrusted',
    'trusted',
  );
});

test('default-branch push uses its previous revision rather than the current policy', (t) => {
  const f = fixture(t);
  f.check({ PUSH_REF: 'refs/heads/trunk', PUSH_BEFORE_SHA: f.previous }, 'previous', 'previous');
});

test('feature push uses previous feature API but trusted default-branch waivers', (t) => {
  const f = fixture(t);
  f.check({}, 'untrusted', 'trusted');
});

test('new feature branch uses default-branch revision for both inputs', (t) => {
  const f = fixture(t);
  f.check({ PUSH_BEFORE_SHA: zeroSha }, 'trusted', 'trusted');
});

test('missing trusted policy history fails closed', (t) => {
  const f = fixture(t);
  f.git('update-ref', '-d', 'refs/remotes/origin/trunk');
  assert.notEqual(f.run({}).status, 0);
});

test('missing waiver file in a valid trusted revision produces an empty policy', (t) => {
  const f = fixture(t);
  f.git('checkout', 'trunk');
  const withoutWaivers = f.commit('no-waivers', false);
  f.git('update-ref', 'refs/remotes/origin/trunk', withoutWaivers);
  f.check({}, 'untrusted', '');
});

test('unsupported events and malformed environment values are rejected', (t) => {
  const f = fixture(t);
  const cases = [
    [{ EVENT_NAME: 'workflow_dispatch' }, /Unsupported EVENT_NAME/],
    [{ EVENT_NAME: '' }, /EVENT_NAME is required/],
    [{ DEFAULT_BRANCH: '' }, /DEFAULT_BRANCH is required/],
    [{ DEFAULT_BRANCH: 'invalid..branch' }, /Invalid DEFAULT_BRANCH/],
    [{ PUSH_REF: '' }, /PUSH_REF is required/],
    [{ PUSH_REF: 'feature' }, /Invalid PUSH_REF/],
    [{ PUSH_BEFORE_SHA: 'HEAD' }, /Invalid PUSH_BEFORE_SHA/],
    [{ EVENT_NAME: 'pull_request', PR_BASE_SHA: f.feature }, /PR_BASE_REF is required/],
    [
      { EVENT_NAME: 'pull_request', PR_BASE_REF: 'trunk', PR_BASE_SHA: '' },
      /PR_BASE_SHA is required/,
    ],
    [{ RUNNER_TEMP: '' }, /RUNNER_TEMP is required/],
  ] as const;
  for (const [overrides, expected] of cases) {
    const result = f.run(overrides);
    assert.notEqual(result.status, 0, JSON.stringify(overrides));
    assert.match(result.stderr, expected);
  }
});

test('unknown commit IDs and initial default-branch pushes fail closed', (t) => {
  const f = fixture(t);
  const cases: Record<string, string>[] = [
    { PUSH_BEFORE_SHA: 'f'.repeat(40) },
    { PUSH_REF: 'refs/heads/trunk', PUSH_BEFORE_SHA: zeroSha },
  ];
  for (const overrides of cases) {
    assert.notEqual(f.run(overrides).status, 0);
  }
});
