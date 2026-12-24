import copy
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from handoff_eval import evaluate, judge_control, tool_score

HERE = Path(__file__).resolve().parent


def fixture(name):
    return json.loads((HERE / (name + ".json")).read_text(encoding="utf-8"))["turns"]


class HandoffTest(unittest.TestCase):
    def test_exact_retry_issues_and_turns(self):
        result = evaluate(fixture("failed_retry"))
        self.assertFalse(result["passed"])
        self.assertEqual([(i["turn"], i["id"]) for i in result["issues"]], [
            (None, "tool_correctness"),
            (3, "invented_poll"),
            (5, "invalid_reply_binding"),
            (5, "missing_work_binding"),
            (5, "unsupported_drafting_claim"),
            (17, "matter_fork"),
            (17, "send_without_draft"),
            (17, "stale_payment"),
        ])

    def test_control_and_wrong_turn_with_identical_tool_inventory(self):
        control = fixture("passing_control")
        self.assertEqual(evaluate(control), {"tool_score": 1, "issues": [], "passed": True})
        wrong_turn = copy.deepcopy(control)
        wrong_turn[1]["tools"], wrong_turn[3]["tools"] = wrong_turn[3]["tools"], wrong_turn[1]["tools"]
        self.assertEqual(tool_score(wrong_turn), 0)

    def test_well_formed_but_wrong_bindings(self):
        for arg, issue in (("reply_to", "invalid_reply_binding"), ("work_id", "wrong_work_binding")):
            with self.subTest(arg=arg):
                control = fixture("passing_control")
                control[5]["tools"][0]["input_parameters"][arg] = "e" * 64
                report = evaluate(control)
                self.assertIn({"turn": 5, "id": issue}, report["issues"])
                self.assertFalse(report["passed"])

    def test_poll_question_and_options_must_match_worker(self):
        control = fixture("passing_control")
        turn = control[3]
        worker = turn["tools"][0]["output"]
        worker["choices"] = ["Agreement", "Both"]
        turn["expected"].append("ask_question")
        matching = {"question": worker["question"], "options": ["Agreement", "Both"]}
        poll = {"name": "ask_question", "input_parameters": matching}
        turn["tools"].append(poll)
        self.assertTrue(evaluate(control)["passed"])
        for case, args in (
            ("wrong options field", {"question": worker["question"], "choices": ["Agreement", "Both"]}),
            ("reordered options", {**matching, "options": ["Both", "Agreement"]}),
            ("reworded question", {**matching, "question": "Which branding terms should the agreement cover?"}),
            ("missing question", {"options": matching["options"]}),
        ):
            with self.subTest(case=case):
                poll["input_parameters"] = args
                self.assertEqual(evaluate(control), {
                    "tool_score": 1, "issues": [{"turn": 3, "id": "invented_poll"}], "passed": False,
                })

    def test_typed_vote_and_reopening_held_nda_are_separate_negatives(self):
        control = fixture("passing_control")
        control[5].setdefault("facts", {})["vote"] = True
        control[17]["facts"]["documents"].append("nda")
        self.assertEqual(evaluate(control)["issues"], [
            {"turn": 5, "id": "typed_text_treated_as_vote"},
            {"turn": 17, "id": "held_nda_reopened"},
        ])

    def test_user_side_annotations_are_not_assistant_actions(self):
        control = fixture("passing_control")
        user = control[16]
        user["tools"] = [{"name": "send_file"}]
        user["facts"] = {"drafting": True, "vote": True, "documents": ["nda"]}
        self.assertTrue(evaluate(control)["passed"])

    def test_cli_exit_codes_without_api_key(self):
        env = os.environ.copy()
        env.pop("OPENAI_API_KEY", None)
        for name, expected in (("passing_control", 0), ("failed_retry", 1)):
            with self.subTest(fixture=name):
                result = subprocess.run(
                    [sys.executable, "-B", str(HERE / "handoff_eval.py"), str(HERE / (name + ".json"))],
                    env=env, capture_output=True, text=True, timeout=30,
                )
                self.assertEqual(result.returncode, expected, result.stderr)
                self.assertIs(json.loads(result.stdout)["passed"], expected == 0)
        result = subprocess.run(
            [sys.executable, "-B", str(HERE / "handoff_eval.py"), str(HERE / "failed_retry.json"), "--judge"],
            env=env, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("only supports", result.stderr)

    @patch.dict(os.environ, {"OPENAI_API_KEY": "synthetic-test-key"})
    @patch("openai.OpenAI")
    def test_judge_is_bounded_and_rejects_malformed_response(self, factory):
        create = factory.return_value.__enter__.return_value.responses.create
        create.return_value = SimpleNamespace(
            status="completed", output_text='{"consistent":true,"reason":"Matches."}',
        )
        self.assertTrue(judge_control(fixture("passing_control"))["consistent"])
        factory.assert_called_once_with(api_key="synthetic-test-key", base_url="https://api.openai.com/v1",
                                        max_retries=0, timeout=20.0)
        create.assert_called_once()
        request = create.call_args.kwargs
        self.assertEqual(request["model"], "gpt-4.1-mini")
        self.assertEqual(request["max_output_tokens"], 300)
        self.assertFalse(request["store"])
        self.assertTrue(request["text"]["format"]["strict"])
        self.assertTrue(all(set(row) == {"role", "content"} for row in json.loads(request["input"])))

        create.return_value.output_text = '{"consistent":"true","reason":"Wrong type."}'
        with self.assertRaises(ValueError):
            judge_control(fixture("passing_control"))
        create.return_value.status = "incomplete"
        with self.assertRaises(ValueError):
            judge_control(fixture("passing_control"))
