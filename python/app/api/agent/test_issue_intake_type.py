"""研判建议类型（Q175）：只认五个 key，非法值、缺失一律为 None，不报错。"""

from __future__ import annotations

import json

import pytest

from app.api.agent import issue_intake_routes
from app.api.agent.issue_intake_contracts import ISSUE_TYPE_KEYS, IntakeJudgeRequest

BASE = {
    "verdicts": [{"rule": "actionable_request", "pass": True, "evidence": ["登录页"]}],
    "suggestion": "unknown",
}


def _parse(**extra: object):
    return issue_intake_routes.parse_judgement(json.dumps({**BASE, **extra}, ensure_ascii=False))


def test_type_keys_match_host_enum():
    assert ISSUE_TYPE_KEYS == ("office", "meeting", "research", "code", "finance")


@pytest.mark.parametrize("key", ISSUE_TYPE_KEYS)
def test_known_type_is_kept(key: str):
    assert _parse(suggested_type=key).suggested_type == key


def test_known_type_is_trimmed():
    assert _parse(suggested_type="  meeting ").suggested_type == "meeting"


@pytest.mark.parametrize("value", ["bug", "Code", "代码", "", 3, ["code"], {"type": "code"}, True])
def test_unknown_type_becomes_none_without_error(value: object):
    parsed = _parse(suggested_type=value)
    assert parsed.suggested_type is None
    assert parsed.suggestion == "unknown"


def test_missing_or_null_type_is_none():
    assert _parse().suggested_type is None
    assert _parse(suggested_type=None).suggested_type is None


def test_prompt_lists_only_the_five_keys():
    request = IntakeJudgeRequest.model_validate(
        {
            "rules": [{"id": "actionable_request", "question": "是否请求本人做事？"}],
            "source": "github",
            "actor": "alice",
            "text": "请修登录页",
        }
    )
    system = issue_intake_routes.build_messages(request, "EXTERNAL-DATA-fixed")[0]["content"]
    assert "suggested_type" in system
    for key in ISSUE_TYPE_KEYS:
        assert key in system
