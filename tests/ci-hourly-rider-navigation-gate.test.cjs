'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'queuego-hourly-parallel-android.yml'), 'utf8');

test('hourly Android QA is actually scheduled and pins the immutable Main SHA', () => {
  assert.ok(workflow.includes("cron: '7 * * * *'"));
  assert.ok(workflow.includes('sha="$GITHUB_SHA"'));
  assert.ok(workflow.includes('github.event.pull_request.head.sha'));
  assert.ok(workflow.includes('Manual and scheduled Android QA must run from main'));
  assert.ok(workflow.includes('needs.resolve-source.outputs.sha'));
  assert.ok(!workflow.includes('/pulls/736'));
  assert.ok(!workflow.includes('queuego-native-root.json'));
});

test('hourly Android matrix retains three isolated role lanes and isolated RPC', () => {
  assert.ok(workflow.includes('max-parallel: 3'));
  assert.ok(workflow.includes('fail-fast: false'));
  assert.ok(workflow.includes('role: [customer, merchant, rider]'));
  assert.ok(workflow.includes('rpc-catalog:'));
});

test('Rider hourly smoke compiles navigation-map JVM tests as well as Rider APK', () => {
  assert.ok(workflow.includes('if [[ "${{ matrix.role }}" == "rider" ]]; then'));
  assert.ok(workflow.includes('tasks+=( ":rider-navigation-map:testDebugUnitTest" )') || workflow.includes('tasks+=( ":rider-navigation-map:testDebugUnitTest" )') || workflow.includes('tasks+=(":rider-navigation-map:testDebugUnitTest")'));
  assert.ok(workflow.includes('gradle -p native-android "${tasks[@]}" --no-daemon --stacktrace'));
  assert.ok(workflow.includes('native-android/rider-navigation-map/build/test-results/testDebugUnitTest/'));
  assert.ok(workflow.includes('native-android/rider-navigation-map/build/reports/tests/testDebugUnitTest/'));
});
