from __future__ import annotations

import asyncio
import json

import pytest

from app.tools import ask_user_tool


def test_tool_schema_exposes_per_question_multi_select() -> None:
    schema = ask_user_tool.ask_user.args_schema.model_json_schema()
    questions = schema["properties"]["questions"]
    question_ref = questions["anyOf"][0]["items"]["$ref"]
    question_schema = schema["$defs"][question_ref.rsplit("/", 1)[-1]]

    assert question_schema["properties"]["allow_multiple"]["type"] == "boolean"
    assert question_schema["properties"]["options"]["items"]["$ref"].endswith("/AskUserOption")


@pytest.mark.asyncio
async def test_multi_question_answer_supports_selection_and_free_text(monkeypatch) -> None:
    events: list[tuple[str, dict]] = []

    async def capture_event(name: str, payload: dict, **_kwargs) -> None:
        events.append((name, payload))

    monkeypatch.setattr(ask_user_tool, "dispatch", capture_event)
    task = asyncio.create_task(
        ask_user_tool.ask_user.coroutine(
            questions=[
                {
                    "id": "style",
                    "question": "选择风格",
                    "options": [{"label": "简洁"}, {"label": "详细"}],
                    "allow_multiple": True,
                },
                {
                    "id": "note",
                    "question": "补充要求",
                    "options": [],
                    "allow_multiple": False,
                },
            ]
        )
    )
    await asyncio.sleep(0)

    assert events[0][0] == "ask_user_question"
    payload = events[0][1]
    assert [item["id"] for item in payload["questions"]] == ["style", "note"]
    assert ask_user_tool.submit_answer(
        payload["question_id"],
        json.dumps(
            {
                "answers": [
                    {
                        "question_id": "style",
                        "selected": ["简洁", "详细"],
                        "free_text": "",
                    },
                    {
                        "question_id": "note",
                        "selected": [],
                        "free_text": "保留现有目录",
                    },
                ]
            },
            ensure_ascii=False,
        ),
    )

    result = json.loads(await task)
    assert result == {
        "answers": [
            {
                "question_id": "style",
                "question": "选择风格",
                "selected": ["简洁", "详细"],
                "free_text": "",
            },
            {
                "question_id": "note",
                "question": "补充要求",
                "selected": [],
                "free_text": "保留现有目录",
            },
        ]
    }


@pytest.mark.asyncio
async def test_credential_kind_emits_domain_and_accepts_only_ack_markers(monkeypatch) -> None:
    events: list[dict] = []

    async def capture_event(_name: str, payload: dict, **_kwargs) -> None:
        events.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture_event)
    task = asyncio.create_task(ask_user_tool.ask_user.coroutine(input_kind="credential", domain="Example.com"))
    await asyncio.sleep(0)
    payload = events[0]
    assert payload["input_kind"] == "credential"
    assert payload["domain"] == "example.com"
    assert payload["questions"][0]["input_kind"] == "credential"
    assert payload["questions"][0]["options"] == []
    batch_id = payload["question_id"]

    # 自由文本（可能是误填的密码）不算回答。
    assert not ask_user_tool.submit_answer(
        batch_id,
        json.dumps({"answers": [{"question_id": "credential", "selected": [], "free_text": "hunter2"}]}),
    )
    assert not task.done()

    assert ask_user_tool.submit_answer(
        batch_id,
        json.dumps(
            {
                "answers": [
                    {
                        "question_id": "credential",
                        "selected": ["credential_saved"],
                        "free_text": "alice",
                    }
                ]
            }
        ),
    )
    result = json.loads(await task)
    item = result["answers"][0]
    assert item["selected"] == ["credential_saved"]
    assert item["username"] == "alice"
    assert item["domain"] == "example.com"
    assert "hunter2" not in json.dumps(result)
    assert 'browser(action="login"' in item["free_text"]


@pytest.mark.asyncio
async def test_credential_kind_declined_tells_agent_not_to_retry(monkeypatch) -> None:
    events: list[dict] = []

    async def capture_event(_name: str, payload: dict, **_kwargs) -> None:
        events.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture_event)
    task = asyncio.create_task(ask_user_tool.ask_user.coroutine(input_kind="credential", domain="example.com"))
    await asyncio.sleep(0)
    assert ask_user_tool.submit_answer(
        events[0]["question_id"],
        json.dumps({"answers": [{"question_id": "credential", "selected": ["credential_declined"]}]}),
    )
    result = json.loads(await task)
    assert result["answers"][0]["selected"] == ["credential_declined"]
    assert result["answers"][0]["username"] == ""
    assert "拒绝" in result["answers"][0]["free_text"]


def test_credential_domain_is_reduced_to_host_matching_login() -> None:
    # 模型偶尔把整条 URL 当 domain：卡片与回执里的 domain 必须是 login 能接受的主机名。
    for raw, host in [
        ("https://WWW.Example.com/login?next=/", "www.example.com"),
        ("http://bot@example.com:8443/a", "example.com:8443"),
        (" .example.com. ", "example.com"),
    ]:
        assert ask_user_tool._credential_question("", raw)[0]["domain"] == host


@pytest.mark.asyncio
async def test_credential_kind_requires_domain() -> None:
    result = await ask_user_tool.ask_user.coroutine(input_kind="credential")
    assert "domain" in result


@pytest.mark.asyncio
async def test_rejects_partial_batch_until_every_question_is_answered(monkeypatch) -> None:
    events: list[dict] = []

    async def capture_event(_name: str, payload: dict, **_kwargs) -> None:
        events.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture_event)
    task = asyncio.create_task(
        ask_user_tool.ask_user.coroutine(
            questions=[
                {"id": "one", "question": "第一题", "options": [{"label": "A"}]},
                {"id": "two", "question": "第二题", "options": [{"label": "B"}]},
            ]
        )
    )
    await asyncio.sleep(0)
    batch_id = events[0]["question_id"]

    assert not ask_user_tool.submit_answer(
        batch_id,
        json.dumps(
            {
                "answers": [
                    {"question_id": "one", "selected": ["A"], "free_text": ""},
                    {"question_id": "two", "selected": [], "free_text": ""},
                ]
            }
        ),
    )
    assert not task.done()

    assert ask_user_tool.submit_answer(
        batch_id,
        json.dumps(
            {
                "answers": [
                    {"question_id": "one", "selected": ["A"], "free_text": ""},
                    {"question_id": "two", "selected": [], "free_text": "自定义回答"},
                ]
            },
            ensure_ascii=False,
        ),
    )
    await task
