"""CI/CD 对话的 head `cicd` 键、system 指引与常驻工具（方案 §13.2）。"""

from __future__ import annotations

from types import SimpleNamespace

from app.agent.prompts import definition_keys
from app.agent.prompts.cicd_prompt import (
    CICD_GUIDE,
    CICD_HEAD_MAX_CHARS,
    CICD_RESIDENT_TOOLS,
    cicd_block,
    cicd_value,
    resident_tools,
)
from app.agent.services.mode_policy import LOW_FREQUENCY_DEFERRED_TOOLS, deferred_tool_names
from app.tools.cicd_constants import CICD_TOOL_NAME

_RUN = {"id": "r1", "number": 12, "name": "ci", "state": "failure", "branch": "main", "commit": "abc1234"}


def test_empty_and_missing_facts():
    assert cicd_value(None) == ""
    assert cicd_value({}) == ""
    assert cicd_value({"repoRoot": "D:/repo"}) == "Repository: D:/repo"


def test_secret_env_names_are_listed_without_values():
    text = cicd_value({"repoRoot": "D:/repo", "secretEnv": ["GH_TOKEN", "NPM_TOKEN"], "facts": {}})
    assert "Available secret variables: GH_TOKEN, NPM_TOKEN" in text
    assert "Available secret variables: none" in cicd_value({"repoRoot": "D:/repo", "secretEnv": []})
    assert "Available secret variables" not in cicd_value({"repoRoot": "D:/repo"})


def test_error_facts_point_to_status_retry():
    text = cicd_value({"repoRoot": "D:/repo", "facts": {"error": {"code": "CICD_CONTEXT_TIMEOUT", "message": "超时"}}})
    assert "CICD_CONTEXT_TIMEOUT: 超时" in text
    assert "status" in text


def test_full_facts_render_project_head_runs_and_failure():
    facts = {
        "project": {"platform": "github", "host": "github.com", "repoPath": "o/r", "status": "ok", "canWrite": True},
        "head": {"branch": "main", "commit": "abcdef123456", "upstream": "origin/main", "ahead": 1, "behind": 0},
        "headRuns": {"overall": "failure", "runs": [_RUN]},
        "recentRuns": [{**_RUN, "event": "push"}],
        "latestFailure": {
            "run": _RUN,
            "log": {"jobName": "build", "jobId": "j9", "step": "test", "text": "line1\nline2", "truncated": True},
        },
    }
    text = cicd_value({"repoRoot": "D:/repo", "facts": facts})
    assert "github · github.com · o/r" in text
    assert "can run / rerun / cancel" in text
    assert "main @ abcdef1" in text and "ahead 1 behind 0" in text
    assert "#12 ci failure main abc1234 id=r1" in text
    assert "(push)" in text
    assert "Failed job: build id=j9 · step test" in text
    assert "beginning truncated" in text and "    line2" in text


def test_partial_errors_are_reported():
    facts = {
        "headRunsError": {"code": "E1", "message": "a"},
        "recentRunsError": {"code": "E2", "message": "b"},
        "latestFailure": {"run": _RUN, "error": {"code": "E3", "message": "c"}},
    }
    text = cicd_value({"repoRoot": "D:/repo", "facts": facts})
    assert "Runs on current commit: unavailable (E1: a)" in text
    assert "Recent runs: unavailable (E2: b)" in text
    assert "Log unavailable (E3: c)" in text


def test_value_is_truncated():
    log = {"jobName": "b", "jobId": "j", "text": "y" * (CICD_HEAD_MAX_CHARS * 2)}
    text = cicd_value({"repoRoot": "D:/repo", "facts": {"latestFailure": {"run": _RUN, "log": log}}})
    assert len(text) == CICD_HEAD_MAX_CHARS


def test_block_and_resident_tools_only_for_cicd_conversation():
    assert cicd_block(False) == ""
    assert CICD_GUIDE in cicd_block(True)
    assert resident_tools(False) == frozenset()
    assert resident_tools(True) == CICD_RESIDENT_TOOLS
    assert CICD_TOOL_NAME in CICD_RESIDENT_TOOLS


def test_deferred_tool_names_skip_resident():
    names = sorted(LOW_FREQUENCY_DEFERRED_TOOLS)
    tools = [SimpleNamespace(name=name) for name in names]
    assert deferred_tool_names(tools) == names
    kept = deferred_tool_names(tools, resident=CICD_RESIDENT_TOOLS)
    assert not set(kept) & CICD_RESIDENT_TOOLS
    assert set(kept) == set(names) - CICD_RESIDENT_TOOLS


def test_head_provider_reads_host_facts():
    from app.api.agent.definition_message import TURN_PROVIDERS

    provider = next(p for p in TURN_PROVIDERS if p.key == definition_keys.HEAD_CICD)
    assert provider.compute({}) == ""
    assert provider.compute({"cicd": {"repoRoot": "D:/repo"}}) == "Repository: D:/repo"


def test_cicd_is_a_tracked_head_key():
    assert definition_keys.HEAD_CICD in definition_keys.HEAD_KEYS
    assert definition_keys.HEAD_CICD not in definition_keys.UNTRACKED_HEAD_KEYS
    assert definition_keys.HEAD_CICD not in definition_keys.SNAPSHOT_HEAD_KEYS
