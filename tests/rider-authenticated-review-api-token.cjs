'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const yaml = fs.readFileSync(path.resolve(__dirname, '../.github/workflows/rider-android-authenticated-review.yml'), 'utf8');
const check = yaml.split('  credential-check:')[1]?.split('\n  capture:')[0];
assert.ok(check, 'authenticated review credential gate must exist');
assert.ok(check.includes('REVIEW_GITHUB_API_TOKEN: ${{ github.token }}'), 'use scoped GitHub Actions token instead of unauthenticated commit API requests');
assert.ok(check.includes('"Authorization": "Bearer " + token'), 'commit lookup must authenticate to avoid anonymous rate limit');
assert.ok(check.includes('if not token:') && check.includes('raise RuntimeError('), 'missing token must fail closed');
assert.ok(check.includes('urllib.error.HTTPError as error'), 'GitHub API errors must surface without leaking authorization headers');
assert.ok(check.includes('urllib.request.urlopen(request, timeout=20)'), 'commit fetch must remain bounded');
assert.ok(check.includes('"[merchant-visual-review]" in commit_message'), 'merchant-only branch selection must remain intact');
for (const role of ['RIDER', 'MERCHANT', 'CUSTOMER']) {
  assert.ok(check.includes('QG_' + role + '_REVIEW_PHONE'), 'role phone secret gate missing ' + role);
  assert.ok(check.includes('QG_' + role + '_REVIEW_PASSWORD'), 'role password secret gate missing ' + role);
}
// During the isolation incident hold, no credentials or authenticated capture may execute.
const capture = yaml.split('\n  capture:')[1]?.split('\n  play-pack-runtime:')[0];
const pack = yaml.split('\n  play-pack-runtime:')[1];
assert.ok(capture && pack, 'capture and independent account-free pack jobs must exist');
function jobCondition(block) {
  const lines = block.split('\n').filter(line => /^    if:/.test(line));
  assert.equal(lines.length, 1, 'job must have exactly one explicit condition');
  return lines[0].trim();
}
assert.equal(jobCondition(check), 'if: ${{ false }}', 'credential inspection must remain disabled during isolation hold');
assert.equal(jobCondition(capture), 'if: ${{ false }}', 'capture must remain unconditionally disabled during isolation hold');
assert.ok(!/^    needs:/m.test(pack), 'account-free packaging must not depend on disabled review jobs');
assert.ok(pack.includes("    if: ${{ github.event_name != 'pull_request' && !(github.event_name == 'push' && github.ref == 'refs/heads/main') && !(github.event_name == 'workflow_dispatch' && inputs.testing_artifacts_only) }}"), 'run artifact-backed packaging only on push or dispatch, not an unproducible PR head');
assert.ok(!check.includes('print(token)') && !check.includes('print(request.headers)'), 'API bearer token must not be logged');
console.log('Authenticated review GitHub API token guard passed');
