'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const workflow = fs.readFileSync(
  path.join(__dirname, '..', '.github', 'workflows', 'queuego-hourly-parallel-android.yml'),
  'utf8'
);

test('hourly QA keeps a real schedule trigger', () => {
  assert.match(workflow, /schedule:\s*\n\s*- cron: ['"]7 \* \* \* \*['"]/);
});

test('scheduled and manual runs fail closed outside main and pin the immutable trigger SHA', () => {
  assert.match(workflow, /GITHUB_REF" != "refs\/heads\/main"/);
  assert.match(workflow, /test "\$GITHUB_SHA" = "\$\(git rev-parse HEAD\)"/);
  assert.match(workflow, /echo "sha=\$GITHUB_SHA" >> "\$GITHUB_OUTPUT"/);
  assert.doesNotMatch(workflow, /pulls\/736|resolve-hourly-native-pr\.cjs/);
});

test('PR event path still uses the same-repository immutable PR resolver', () => {
  assert.match(workflow, /resolve-hourly-pr-event\.cjs/);
  assert.match(workflow, /GITHUB_EVENT_NAME" == "pull_request"/);
});
