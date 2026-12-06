"""Selection policy for authenticated Rider QA's exact-source offline run."""
from __future__ import annotations


TERMINAL_FAILURES = {"failure", "cancelled", "timed_out"}


def validate_required_run_id(value: str) -> str:
    value = value.strip()
    if value and (not value.isascii() or not value.isdecimal() or int(value) <= 0):
        raise ValueError("Invalid certification-linked Rider routing run id")
    return value


def select_successful_exact_source_run(runs, head: str, workflow_name: str, required_run_id: str = ""):
    """Return newest eligible success; None means keep waiting within caller's deadline.

    Historical failed runs do not poison a later successful run for the same SHA.
    If certification explicitly pins a run ID, a terminal failure of that exact run
    fails closed rather than silently substituting another run.
    """
    required_run_id = validate_required_run_id(required_run_id)
    matching = [
        run for run in runs
        if run.get("name") == workflow_name and run.get("head_sha") == head
    ]
    if required_run_id:
        matching = [run for run in matching if str(run.get("id")) == required_run_id]
        if any(run.get("conclusion") in TERMINAL_FAILURES for run in matching):
            raise RuntimeError("Required exact-source Rider routing run failed")
    successful = [run for run in matching if run.get("conclusion") == "success"]
    return max(successful, key=lambda run: int(run["id"])) if successful else None
