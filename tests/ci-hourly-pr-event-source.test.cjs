'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {resolvePullRequestSource} = require('../scripts/ci/resolve-hourly-pr-event.cjs');

const repository = 'chatchairins-source/QueuGo';
const sha = '73b7c7bc2784429ffee0aebd4701cf5677966759';
const valid = {
  pull_request: {
    number: 1964,
    head: {sha, repo: {full_name: repository}},
    base: {ref: 'main', repo: {full_name: repository}}
  }
};

test('same-repository main PR pins its immutable event HEAD and PR number', () => {
  assert.deepEqual(resolvePullRequestSource(valid, repository), {sha, pr: 1964});
});
test('fork PR fails closed', () => {
  const fork = structuredClone(valid);
  fork.pull_request.head.repo.full_name = 'untrusted/QueuGo';
  assert.throws(() => resolvePullRequestSource(fork, repository), /Untrusted/);
});
test('non-main base fails closed', () => {
  const other = structuredClone(valid);
  other.pull_request.base.ref = 'release';
  assert.throws(() => resolvePullRequestSource(other, repository), /Untrusted/);
});
test('missing or malformed immutable SHA fails closed', () => {
  const bad = structuredClone(valid);
  bad.pull_request.head.sha = 'not-a-sha';
  assert.throws(() => resolvePullRequestSource(bad, repository), /Untrusted/);
});
test('CLI emits sha and pr as separate GitHub output records', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-hourly-pr-'));
  try {
    const eventPath = path.join(directory, 'event.json');
    fs.writeFileSync(eventPath, JSON.stringify(valid));
    const result = spawnSync(
      process.execPath,
      [require.resolve('../scripts/ci/resolve-hourly-pr-event.cjs'), eventPath, repository],
      {encoding: 'utf8'}
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'sha=' + sha + '\npr=1964\n');
    assert.equal(result.stderr, '');
  } finally {
    fs.rmSync(directory, {recursive: true, force: true});
  }
});
