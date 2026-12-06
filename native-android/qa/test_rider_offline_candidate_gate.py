import unittest

from rider_offline_candidate_gate import (
    select_successful_exact_source_run,
    validate_required_run_id,
)


HEAD = "a" * 40
NAME = "Rider in-process Thailand routing"


def run(run_id, conclusion, head=HEAD, name=NAME):
    return {"id": run_id, "name": name, "head_sha": head, "conclusion": conclusion}


class RiderOfflineCandidateGateTests(unittest.TestCase):
    def test_old_failed_run_does_not_block_later_success(self):
        selected = select_successful_exact_source_run(
            [run(10, "failure"), run(11, "success")], HEAD, NAME
        )
        self.assertEqual(selected["id"], 11)

    def test_failed_run_without_success_means_wait_not_accept(self):
        self.assertIsNone(
            select_successful_exact_source_run([run(10, "failure")], HEAD, NAME)
        )

    def test_only_exact_head_and_workflow_are_eligible(self):
        runs = [
            run(20, "success", head="b" * 40),
            run(21, "success", name="Other workflow"),
            run(22, "failure"),
        ]
        self.assertIsNone(select_successful_exact_source_run(runs, HEAD, NAME))

    def test_newest_success_is_selected(self):
        selected = select_successful_exact_source_run(
            [run(10, "success"), run(12, "success"), run(11, "success")], HEAD, NAME
        )
        self.assertEqual(selected["id"], 12)

    def test_required_run_id_pins_exact_success(self):
        selected = select_successful_exact_source_run(
            [run(10, "success"), run(11, "success")], HEAD, NAME, "10"
        )
        self.assertEqual(selected["id"], 10)

    def test_required_failed_run_fails_closed(self):
        with self.assertRaisesRegex(RuntimeError, "Required exact-source"):
            select_successful_exact_source_run(
                [run(10, "failure"), run(11, "success")], HEAD, NAME, "10"
            )

    def test_required_run_not_yet_visible_means_wait(self):
        self.assertIsNone(
            select_successful_exact_source_run([run(11, "success")], HEAD, NAME, "10")
        )

    def test_invalid_required_run_id_is_rejected(self):
        for value in ("-1", "0", "１２", "abc"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                validate_required_run_id(value)


if __name__ == "__main__":
    unittest.main()
