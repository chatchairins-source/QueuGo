#!/usr/bin/env python3
"""QueueGo CI failure monitor. Trusted default-branch runtime only.

Can open/close issues and request ONE retry for positively identified transient
failures. Cannot modify source code, merge, deploy, or execute failed PR code.
"""
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

WATCHED = {
    "QueueGo Native Android Pilot",
    "QueueGo Export Tested Country APKs",
    "QueueGo Native POS CI",
    "QueueGo Installed Country Offline Runtime",
    "QueueGo Rider Android Authenticated Review",
    "QueueGo RC Tests",
    "QueueGo Map Engine Buriram",
    "Customer P0 Android runtime matrix",
    "Native Merchant Grocery verification",
}
TRANSIENT = re.compile(
    r"(?i)(connection reset by peer|temporary failure in name resolution|"
    r"could not resolve host|HTTP[ /]*(429|502|503|504)\b|"
    r"rate limit exceeded|service unavailable|runner lost communication|"
    r"connection timed out|TLS handshake timeout)"
)
CODE_ERROR = re.compile(
    r"(?i)(AssertionError|ERR_ASSERTION|compilation error|unresolved reference|"
    r"e: file:///|> Task .* FAILED|failed to compile|syntaxerror|"
    r"cannot find symbol|permission denied|403 forbidden|missing.*secret)"
)
MATCH_ERROR = re.compile(
    r"(?i)(assertion|error:|FAILURE:|failed|exception|unresolved|timed out|"
    r"connection reset|could not resolve|rate limit)"
)
TITLE_PREFIX = "[QueueGo CI Recovery]"


def classify(logs):
    if CODE_ERROR.search(logs):
        return "code-or-policy"
    return "transient" if TRANSIENT.search(logs) else "unknown"


def excerpt(logs):
    lines = []
    for line in logs.splitlines():
        if not MATCH_ERROR.search(line):
            continue
        line = re.sub(r"(?i)(github_pat_|gh[pousr]_)[A-Za-z0-9_]+", "[REDACTED]", line)
        line = re.sub(r"(?i)(authorization:\s*(bearer|token)\s+)\S+", r"\1[REDACTED]", line)
        line = re.sub(r"https?://\S+", "[URL]", line)
        line = re.sub(r"(?i)(password|secret|token|api[_-]?key)\s*[:=]\s*\S+", r"\1=[REDACTED]", line)
        line = line.strip()[:220]
        if line and line not in lines:
            lines.append(line)
        if len(lines) == 12:
            break
    return "\n".join(lines)[:2400] or "Read the original GitHub job log for the exact failure."


class API:
    def __init__(self, repo, token):
        self.repo = repo
        self.token = token
        self.root = "https://api.github.com/repos/" + repo

    def call(self, method, path, body=None, text=False):
        headers = {
            "Authorization": "Bearer " + self.token,
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "queuego-ci-recovery",
        }
        raw_body = None
        if body is not None:
            raw_body = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        url = ("https://api.github.com" + path) if path.startswith("/search/issues?") else self.root + path
        req = urllib.request.Request(url, raw_body, headers, method=method)
        with urllib.request.urlopen(req, timeout=25) as res:
            data = res.read(2_000_000)
        return data.decode("utf-8", "replace") if text else (json.loads(data) if data else {})

    def get(self, path): return self.call("GET", path)
    def post(self, path, body=None): return self.call("POST", path, body or {})
    def patch(self, path, body): return self.call("PATCH", path, body)

    def issue(self, title):
        for page in range(1, 4):
            rows = self.get("/issues?state=open&per_page=100&page=" + str(page))
            for row in rows:
                if "pull_request" not in row and row.get("title") == title:
                    return row
            if len(rows) < 100:
                break
        # Older issues can fall beyond the first pages of the issue list.
        # Search by the stable branch fingerprint and require an exact title.
        fingerprint = title.rsplit(" @ ", 1)[-1]
        query = urllib.parse.urlencode({
            "q": f"repo:{self.repo} is:issue is:open in:title {fingerprint}",
            "per_page": 100,
        })
        rows = self.get("/search/issues?" + query).get("items", [])
        return next((row for row in rows if row.get("title") == title), None)


def recovery_title(workflow, branch):
    fingerprint = hashlib.sha256(branch.encode("utf-8")).hexdigest()[:16]
    return "%s %s @ %s" % (TITLE_PREFIX, workflow, fingerprint)


def trusted(run, repo):
    source = run.get("head_repository") or {}
    return (
        run.get("name") in WATCHED
        and source.get("full_name", "").lower() == repo.lower()
        and run.get("event") in ("push", "pull_request", "workflow_dispatch")
        and run.get("status") == "completed"
        and bool(run.get("head_sha"))
    )


def live_head(gh, run):
    branch = run.get("head_branch")
    if not branch:
        return False
    try:
        data = gh.get("/branches/" + urllib.parse.quote(branch, safe=""))
        return data.get("commit", {}).get("sha") == run["head_sha"]
    except (urllib.error.HTTPError, urllib.error.URLError):
        return False


def failed_jobs(gh, rid):
    jobs = []
    for page in (1, 2):
        rows = gh.get("/actions/runs/%d/jobs?per_page=100&page=%d" % (rid, page)).get("jobs", [])
        jobs += [j for j in rows if j.get("conclusion") in ("failure", "timed_out")]
        if len(rows) < 100:
            break
    return jobs[:8]


def inspect(gh, rid):
    jobs = failed_jobs(gh, rid)
    chunks = []
    for job in jobs[:3]:
        try:
            chunks.append(gh.call("GET", "/actions/jobs/%d/logs" % job["id"], text=True))
        except (urllib.error.HTTPError, urllib.error.URLError):
            chunks.append("")
    modes = [classify(chunk) for chunk in chunks]
    if jobs and len(jobs) <= 3 and modes and all(m == "transient" for m in modes):
        kind = "transient"
    elif "code-or-policy" in modes:
        kind = "code-or-policy"
    else:
        kind = "unknown"
    return kind, jobs, excerpt("\n".join(chunks))


def already_handled(gh, issue, marker):
    """De-duplicate events, scheduled sweeps and reruns; never retry twice."""
    if marker in (issue.get("body") or ""):
        return True
    rows = gh.get("/issues/%d/comments?per_page=100" % issue["number"])
    return any(marker in (c.get("body") or "") for c in rows)


def comment_once(gh, issue, marker, body):
    if already_handled(gh, issue, marker):
        return
    gh.post("/issues/%d/comments" % issue["number"], {"body": body + "\n\n" + marker})


def process(gh, rid, dry=False):
    run = gh.get("/actions/runs/%d" % rid)
    if not trusted(run, gh.repo):
        print("SKIP untrusted or unfinished run", rid)
        return
    if not live_head(gh, run):
        print("SKIP stale branch HEAD", rid)
        return

    title = recovery_title(run["name"], run["head_branch"])
    issue = gh.issue(title)
    url = run.get("html_url", "https://github.com/%s/actions/runs/%d" % (gh.repo, rid))
    attempt = int(run.get("run_attempt", 1))
    marker = "<!-- ci-recovery-run:%s-attempt:%s -->" % (rid, attempt)

    if run.get("conclusion") == "success":
        if issue and ("Source SHA: " + run["head_sha"]) in (issue.get("body") or "").splitlines():
            print("Resolved issue", issue["number"])
            if not dry:
                comment_once(gh, issue, marker, "CI passed for exact source: " + url)
                gh.patch("/issues/%d" % issue["number"], {"state": "closed", "state_reason": "completed"})
        return
    if run.get("conclusion") not in ("failure", "timed_out"):
        return
    # Multiple workflow_run events and manual recovery may observe
    # the same failed run. An existing marker means its response already ran.
    if issue and already_handled(gh, issue, marker):
        print("ALREADY TRIAGED (no duplicate retry)", rid)
        return

    mode, jobs, snippet = inspect(gh, rid)
    retry = mode == "transient" and attempt == 1 and bool(jobs)
    action = "One safe retry of failed jobs" if retry else "Human or authorized code-agent fix required"
    body = (
        "Automatic QueueGo CI triage (no production changes).\n\n"
        "Workflow: %s\n\nBranch: %s\n\nSource SHA: %s\n\n"
        "Run: %s\n\nAttempt: %d\n\nCause: %s\n\nNext action: %s\n\n"
        "Failed-job evidence (sanitized):\n\n    %s\n\n"
        "Fix the identified cause, run only affected checks and required checks, then review before any merge or deployment.\n\n%s"
    ) % (run["name"], run.get("head_branch"), run["head_sha"], url,
         attempt, mode, action, snippet.replace("\n", "\n    "), marker)
    print("TRIAGE", rid, mode, action)
    if dry:
        print(body[:1800])
        return
    if not issue:
        issue = gh.post("/issues", {"title": title, "body": body})
        print("Created issue", issue["number"])
    else:
        previous = issue.get("body") or ""
        comment_once(gh, issue, marker, body + "\n\nPrevious triage:\n" + previous)
        gh.patch("/issues/%d" % issue["number"], {"body": body})
        print("Updated issue", issue["number"])

    if retry:
        try:
            gh.post("/actions/runs/%d/rerun-failed-jobs" % rid)
            print("GitHub accepted bounded retry", rid)
        except urllib.error.HTTPError as error:
            print("Retry unavailable: HTTP", error.code)


def related_runs(gh, source):
    """All latest tracked workflows for exactly one source commit.

    A green workflow must NOT terminate processing; a failed sibling needs
    triage now. Pending siblings are left alone and trigger another event on
    completion. Older failures for a workflow are superseded by its latest
    run on the same source commit.
    """
    sha = source["head_sha"]
    params = urllib.parse.urlencode({"head_sha": sha, "per_page": 100})
    rows = gh.get("/actions/runs?" + params).get("workflow_runs", [])
    selected = {}
    for row in rows:
        if row.get("head_sha") != sha or row.get("head_branch") != source.get("head_branch"):
            continue
        if not row.get("head_repository") or not trusted_identity(row, gh.repo):
            continue
        old = selected.get(row["name"])
        if old is None or (row.get("created_at", ""), int(row.get("run_number", 0))) > (
            old.get("created_at", ""), int(old.get("run_number", 0))
        ):
            selected[row["name"]] = row
    return [selected[k] for k in sorted(selected)]


def trusted_identity(run, repo):
    source = run.get("head_repository") or {}
    return source.get("full_name", "").lower() == repo.lower() and run.get("name") in WATCHED


def reconcile(gh, rid, dry=False):
    """Respond to one completed workflow by immediately checking its siblings."""
    source = gh.get("/actions/runs/%d" % rid)
    if not trusted(source, gh.repo) or not live_head(gh, source):
        print("SKIP stale/untrusted batch", rid)
        return
    selected = related_runs(gh, source)
    # GitHub's run collection is eventually consistent. Always include the
    # triggering event even if its completion has not appeared in the list yet.
    if not any(row["name"] == source["name"] for row in selected):
        selected.append(source)
    completed = []
    waiting = []
    for row in selected:
        label = "%s: %s / %s" % (
            row["name"], row.get("status"), row.get("conclusion") or "pending"
        )
        print("CROSS-CHECK", label, "run", row["id"])
        if row.get("status") != "completed":
            waiting.append(row["name"])
            continue
        completed.append(row)
    # There is no waiting for the next hourly check: every successful,
    # failed, or timed-out workflow completion schedules another batch.
    for row in completed:
        if row.get("conclusion") in ("success", "failure", "timed_out"):
            process(gh, row["id"], dry)
    print("SUMMARY complete=%d outstanding=%d" % (len(completed), len(waiting)))
    if waiting:
        print("AWAIT WORKFLOW EVENTS:", ", ".join(sorted(waiting)))


def main():
    gh = API(os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_TOKEN"])
    dry = os.getenv("QG_RECOVERY_DRY_RUN", "false").lower() == "true"
    event = os.environ.get("GITHUB_EVENT_NAME")
    if event == "workflow_run":
        with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as infile:
            rid = int(json.load(infile)["workflow_run"]["id"])
        reconcile(gh, rid, dry)
    elif event == "workflow_dispatch":
        reconcile(gh, int(os.environ["QG_SOURCE_RUN_ID"]), dry)
    elif event == "schedule":
        # Backstop only: the primary path is immediate workflow_run events.
        runs = gh.get("/actions/runs?status=completed&per_page=50").get("workflow_runs", [])
        cutoff = datetime.now(timezone.utc) - timedelta(hours=18)
        newest_by_head = {}
        for run in runs:
            when = datetime.fromisoformat(run["updated_at"].replace("Z", "+00:00"))
            if when >= cutoff and run.get("name") in WATCHED:
                key = (run.get("head_sha"), run.get("head_branch"))
                newest_by_head.setdefault(key, run)
        for source in list(newest_by_head.values())[:5]:
            reconcile(gh, source["id"], dry)
    else:
        sys.exit("Unsupported CI monitor trigger")


if __name__ == "__main__":
    main()
