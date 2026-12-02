"""Select exact-source Rider offline CI evidence without treating superseded cancellations as failures."""

def select_exact_source_run(matching):
    """Return ('success'|'failure'|'pending', run).

    A cancelled duplicate is not evidence of a failed source gate. If another
    exact-source run is queued or running, wait for it. Only a completed,
    non-cancelled failure with no active replacement is terminal.
    """
    successful = [
        run for run in matching
        if run.get("status") == "completed" and run.get("conclusion") == "success"
    ]
    if successful:
        return "success", max(successful, key=lambda run: int(run["id"]))

    active = [
        run for run in matching
        if run.get("status") in ("queued", "in_progress", "waiting", "requested", "pending")
    ]
    if active:
        return "pending", None

    failures = [
        run for run in matching
        if run.get("status") == "completed"
        and run.get("conclusion") in ("failure", "timed_out", "action_required")
    ]
    if failures:
        return "failure", max(failures, key=lambda run: int(run["id"]))

    # Cancelled/skipped duplicates are superseded attempts, not a negative
    # source result. Keep waiting for a replacement until the caller's deadline.
    return "pending", None
