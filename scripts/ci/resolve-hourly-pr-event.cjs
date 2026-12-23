'use strict';

function resolvePullRequestSource(event, repository) {
  const pr = event && event.pull_request;
  if (!repository || !pr || pr.base?.ref !== 'main' ||
      pr.base?.repo?.full_name !== repository ||
      pr.head?.repo?.full_name !== repository ||
      !Number.isInteger(pr.number) ||
      !/^[a-f0-9]{40}$/.test(pr.head?.sha || '')) {
    throw new Error('Untrusted or malformed same-repository main PR event; refuse source selection');
  }
  return {sha: pr.head.sha, pr: pr.number};
}

if (require.main === module) {
  try {
    const [eventPath, repository] = process.argv.slice(2);
    if (!eventPath || !repository) throw new Error('Usage: resolver EVENT.json OWNER/REPO');
    const event = require('node:fs').readFileSync(eventPath, 'utf8');
    const selected = resolvePullRequestSource(JSON.parse(event), repository);
    process.stdout.write('sha=' + selected.sha + '\\n');
    process.stdout.write('pr=' + selected.pr + '\\n');
  } catch (error) {
    process.stderr.write('::error::' + error.message + '\\n');
    process.exitCode = 1;
  }
}

module.exports = {resolvePullRequestSource};
