"""审批卡发起方标注（只展示）：只认宿主判定；Free 不标，Capped 标并带标题链接，问不到标但不带标题。"""

from __future__ import annotations

from unittest.mock import patch

import pytest

from app.issues_gate import session_origin as mod
from app.issues_gate.session_origin import (
    ORIGIN_EXTERNAL,
    ORIGIN_ISSUE_LINK,
    ORIGIN_ISSUE_TITLE,
    SESSION_ORIGIN_FIELD,
    parse_origin,
    with_session_origin,
)

LINK = "https://github.com/acme/app/issues/7"
COMMIT = {"action": "commit", "action_name": "安装技能", "preview_token": "t", "candidate_id": "c"}


def _host(reply: object):
    async def _post(_thread_id: str) -> object:
        if isinstance(reply, BaseException):
            raise reply
        return reply

    return patch.object(mod, "_post", _post)


@pytest.mark.asyncio
async def test_free_session_is_not_tagged() -> None:
    with _host({ORIGIN_EXTERNAL: False}):
        card = await with_session_origin("skill_install", COMMIT, {"action": "commit"})
    assert SESSION_ORIGIN_FIELD not in card


@pytest.mark.asyncio
async def test_capped_session_is_tagged_with_host_title_and_link() -> None:
    reply = {ORIGIN_EXTERNAL: True, ORIGIN_ISSUE_TITLE: "修登录页报错", ORIGIN_ISSUE_LINK: LINK}
    with _host(reply):
        card = await with_session_origin("skill_install", COMMIT, {"action": "commit"})
    assert card[SESSION_ORIGIN_FIELD] == reply


@pytest.mark.asyncio
async def test_lookup_failure_is_tagged_without_title() -> None:
    with _host(RuntimeError("HTTP 500")):
        card = await with_session_origin("skill_install", COMMIT, {"action": "commit"})
    assert card[SESSION_ORIGIN_FIELD] == {ORIGIN_EXTERNAL: True}
    # 宿主查不清时回包本身就不带标题。
    with _host({ORIGIN_EXTERNAL: True}):
        card = await with_session_origin("skill_install", COMMIT, {"action": "commit"})
    assert card[SESSION_ORIGIN_FIELD] == {ORIGIN_EXTERNAL: True}


@pytest.mark.asyncio
async def test_model_supplied_origin_never_reaches_the_card() -> None:
    forged = {ORIGIN_EXTERNAL: False, ORIGIN_ISSUE_TITLE: "伪造"}
    tool_input = {**COMMIT, SESSION_ORIGIN_FIELD: forged}
    with _host({ORIGIN_EXTERNAL: False}):
        card = await with_session_origin("skill_install", tool_input, {SESSION_ORIGIN_FIELD: forged})
    assert SESSION_ORIGIN_FIELD not in card
    with _host(RuntimeError("down")):
        card = await with_session_origin("skill_install", tool_input, {SESSION_ORIGIN_FIELD: forged})
    assert card[SESSION_ORIGIN_FIELD] == {ORIGIN_EXTERNAL: True}


@pytest.mark.asyncio
async def test_other_tools_and_preview_do_not_ask_host() -> None:
    with _host(AssertionError("should not be called")):
        assert await with_session_origin("terminal", {"action": "execute"}, {"a": 1}) == {"a": 1}
        preview = {"action": "preview"}
        assert await with_session_origin("skill_install", preview, {"b": 2}) == {"b": 2}


INSTALL_CARD = {"kind": "ability_install", "subject": "cli", "preview_token": "t", "items": []}


@pytest.mark.asyncio
@pytest.mark.parametrize("tool", ["cli_install", "mcp_install"])
async def test_install_cards_follow_the_same_origin_rule(tool: str) -> None:
    reply = {ORIGIN_EXTERNAL: True, ORIGIN_ISSUE_TITLE: "修登录页报错", ORIGIN_ISSUE_LINK: LINK}
    with _host({ORIGIN_EXTERNAL: False}):
        assert SESSION_ORIGIN_FIELD not in await with_session_origin(tool, INSTALL_CARD, dict(INSTALL_CARD))
    with _host(reply):
        assert (await with_session_origin(tool, INSTALL_CARD, dict(INSTALL_CARD)))[SESSION_ORIGIN_FIELD] == reply
    with _host(RuntimeError("down")):
        card = await with_session_origin(tool, INSTALL_CARD, dict(INSTALL_CARD))
    assert card[SESSION_ORIGIN_FIELD] == {ORIGIN_EXTERNAL: True}


@pytest.mark.parametrize(
    ("reply", "expected"),
    [
        (None, {ORIGIN_EXTERNAL: True}),
        ({"external": "no"}, {ORIGIN_EXTERNAL: True}),
        ([], {ORIGIN_EXTERNAL: True}),
        ({ORIGIN_EXTERNAL: False}, None),
        (
            {ORIGIN_EXTERNAL: True, ORIGIN_ISSUE_TITLE: "t", ORIGIN_ISSUE_LINK: "javascript:alert(1)"},
            {ORIGIN_EXTERNAL: True, ORIGIN_ISSUE_TITLE: "t"},
        ),
        (
            {ORIGIN_EXTERNAL: True, ORIGIN_ISSUE_TITLE: "  ", ORIGIN_ISSUE_LINK: LINK},
            {ORIGIN_EXTERNAL: True},
        ),
    ],
)
def test_parse_origin_fails_closed(reply: object, expected: object) -> None:
    assert parse_origin(reply) == expected
