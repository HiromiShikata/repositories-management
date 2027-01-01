#!/usr/bin/env bash
set -euo pipefail

workflow_file="${1:-${CI_FAILURE_ISSUE_CREATOR_WORKFLOW:-$(cd "$(dirname "$0")/.." && pwd)/.github/workflows/ci-failure-issue-creator.yml}}"

python3 - "$workflow_file" <<'PY'
import sys
from pathlib import Path

import yaml


class Expression:
    def __init__(self, text, context):
        self.tokens = self.tokenize(text)
        self.position = 0
        self.context = context

    @staticmethod
    def tokenize(text):
        tokens = []
        index = 0
        while index < len(text):
            if text[index].isspace():
                index += 1
            elif text.startswith("||", index) or text.startswith("&&", index) or text.startswith("==", index) or text.startswith("!=", index):
                tokens.append(text[index:index + 2])
                index += 2
            elif text[index] in "().":
                tokens.append(text[index])
                index += 1
            elif text[index] == "'":
                end = text.find("'", index + 1)
                if end < 0:
                    raise ValueError(f"unterminated string in {text!r}")
                tokens.append(("string", text[index + 1:end]))
                index = end + 1
            else:
                end = index
                while end < len(text) and (text[end].isalnum() or text[end] in "_-"):
                    end += 1
                if end == index:
                    raise ValueError(f"unsupported character {text[index]!r} in {text!r}")
                tokens.append(("name", text[index:end]))
                index = end
        return tokens

    def take(self, expected=None):
        token = self.tokens[self.position]
        if expected is not None and token != expected:
            raise ValueError(f"expected {expected!r}, got {token!r}")
        self.position += 1
        return token

    def parse(self):
        result = self.parse_or()
        if self.position != len(self.tokens):
            raise ValueError(f"unexpected token {self.tokens[self.position]!r}")
        return result

    def parse_or(self):
        result = self.parse_and()
        while self.position < len(self.tokens) and self.tokens[self.position] == "||":
            self.take("||")
            right = self.parse_and()
            result = bool(result) or bool(right)
        return result

    def parse_and(self):
        result = self.parse_equal()
        while self.position < len(self.tokens) and self.tokens[self.position] == "&&":
            self.take("&&")
            right = self.parse_equal()
            result = bool(result) and bool(right)
        return result

    def parse_equal(self):
        result = self.parse_value()
        while self.position < len(self.tokens) and self.tokens[self.position] in ("==", "!="):
            operator = self.take()
            right = self.parse_value()
            result = result == right if operator == "==" else result != right
        return result

    def parse_value(self):
        if self.tokens[self.position] == "(":
            self.take("(")
            result = self.parse_or()
            self.take(")")
            return result
        token = self.take()
        if token[0] == "string":
            return token[1]
        if token[0] != "name":
            raise ValueError(f"expected value, got {token!r}")
        value = self.context[token[1]]
        while self.position < len(self.tokens) and self.tokens[self.position] == ".":
            self.take(".")
            property_token = self.take()
            if property_token[0] != "name":
                raise ValueError(f"expected property name, got {property_token!r}")
            value = value[property_token[1]]
        return value


def condition(workflow, job_name, step_name):
    jobs = workflow["jobs"]
    job_if = jobs[job_name]["if"]
    step_if = next(step["if"] for step in jobs[job_name]["steps"] if step.get("name") == step_name)
    return job_if, step_if


workflow = yaml.safe_load(Path(sys.argv[1]).read_text())
job_if, step_if = condition(workflow, "create-or-comment-issue", "Create or comment on CI failure issue")
base = {
    "github": {"event": {"workflow_run": {}, "repository": {"default_branch": "main"}}, "workflow": "CI Fetch Check Run Details Test"},
}
cases = [
    ("failure on default branch", "failure", "main", "CI", True),
    ("timeout-cancelled on default branch", "cancelled", "main", "CI", True),
    ("success on default branch", "success", "main", "CI", False),
    ("cancelled on non-default branch", "cancelled", "feature", "CI", False),
    ("the workflow's own name", "failure", "main", "CI Failure Issue Creator", False),
]
for name, conclusion, branch, workflow_name, expected in cases:
    context = {"github": {"event": {"workflow_run": {"conclusion": conclusion, "head_branch": branch, "name": workflow_name}, "repository": {"default_branch": "main"}}, "workflow": "CI Failure Issue Creator"}}
    actual = bool(Expression(job_if, context).parse())
    if actual != expected:
        print(f"FAIL job {name}: expected {str(expected).lower()}, got {str(actual).lower()}")
        raise SystemExit(1)
    print(f"PASS job {name}: {str(actual).lower()}")

for notify, expected in [("true", True), ("false", False)]:
    context = {"steps": {"details": {"outputs": {"notify": notify}}}}
    actual = bool(Expression(step_if, context).parse())
    if actual != expected:
        print(f"FAIL step notify={notify}: expected {str(expected).lower()}, got {str(actual).lower()}")
        raise SystemExit(1)
    print(f"PASS step notify={notify}: {str(actual).lower()}")

print("Passed: 7, Failed: 0")
PY
