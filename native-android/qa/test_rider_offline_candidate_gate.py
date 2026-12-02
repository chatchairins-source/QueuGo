import unittest

from rider_offline_candidate_gate import select_exact_source_run


def run(run_id, status, conclusion=None):
    return {"id": run_id, "status": status, "conclusion": conclusion}


class ExactSourceCandidateTests(unittest.TestCase):
    def test_cancelled_duplicate_does_not_fail_while_replacement_runs(self):
        state, selected = select_exact_source_run([
            run(100, "completed", "cancelled"),
            run(101, "in_progress"),
        ])
        self.assertEqual(state, "pending")
        self.assertIsNone(selected)

    def test_successful_exact_source_run_wins_over_cancelled_duplicate(self):
        selected_run = run(102, "completed", "success")
        state, selected = select_exact_source_run([
            run(100, "completed", "cancelled"),
            selected_run,
        ])
        self.assertEqual(state, "success")
        self.assertEqual(selected, selected_run)

    def test_only_completed_non_cancelled_failure_is_terminal(self):
        failed = run(103, "completed", "failure")
        state, selected = select_exact_source_run([
            run(100, "completed", "cancelled"),
            failed,
        ])
        self.assertEqual(state, "failure")
        self.assertEqual(selected, failed)

    def test_all_cancelled_attempts_remain_pending_for_replacement(self):
        state, selected = select_exact_source_run([
            run(100, "completed", "cancelled"),
            run(101, "completed", "cancelled"),
        ])
        self.assertEqual(state, "pending")
        self.assertIsNone(selected)

    def test_empty_run_list_remains_pending(self):
        self.assertEqual(select_exact_source_run([]), ("pending", None))


if __name__ == "__main__":
    unittest.main()
