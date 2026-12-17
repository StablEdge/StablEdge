"""`conversation(action="create")` 的思考强度：确认卡上选的档位随批准带回，执行时按最终模型重新校验。"""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.approval_edits import editable_keys
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.llm.model_catalog import CatalogModel, enabled_models
from app.runtime.context import current_thread_id
from app.tools.conversation_constants import (
    CREATE_EFFORT_EDIT,
    CREATE_EFFORT_EDIT_METADATA_KEY,
    CREATE_MODEL_EDIT_METADATA_KEY,
    PEER_EFFORT_INVALID,
)
from app.tools.conversation_peer import CREATE_EFFORT_FIELD
from app.tools.conversation_tools import conversation

_CATALOG = "app.tools.conversation_create_effort.enabled_models"
_MODEL_CATALOG = "app.tools.conversation_create_model.enabled_models"
EFFORTS = (("low", "低"), ("medium", "中"), ("high", "高"))
CATALOG = [
    CatalogModel(key="anthropic/opus", name="Opus 5.5", efforts=EFFORTS),
    CatalogModel(key="openai/gpt", name="GPT 6", efforts=(("minimal", "最少"), ("high", "高"))),
    CatalogModel(key="plain/model", name="Plain"),
]
CREATED = {"ok": True, "thread_id": "thread-new", "title": "任务", "message_id": "pm_2", "chain_id": "c", "hop": 0}
CREATE_ARGS = {"action": "create", "title": "任务", "message": "做事"}
INHERITED_META = {"model_config": {"agent": "anthropic/opus"}}


def _catalogs(models: list[CatalogModel]):
    fetch = AsyncMock(return_value=models)
    return patch(_CATALOG, fetch), patch(_MODEL_CATALOG, fetch)


@pytest.fixture
def main_thread():
    token = current_thread_id.set("thread-a")
    yield
    current_thread_id.reset(token)


async def _create(metadata: dict, models: list[CatalogModel] = CATALOG) -> tuple[dict, AsyncMock]:
    effort_catalog, model_catalog = _catalogs(models)
    with effort_catalog, model_catalog, patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_create = AsyncMock(return_value=CREATED)
        result = await conversation.ainvoke(dict(CREATE_ARGS), config={"metadata": metadata})
    return json.loads(result), factory.return_value.peer_create


def test_effort_is_an_editable_card_field() -> None:
    assert CREATE_EFFORT_EDIT in editable_keys("conversation", {"action": "create"})


@pytest.mark.asyncio
async def test_card_effort_and_model_are_attested_together() -> None:
    async def _approve(**kwargs) -> ApprovalOutcome:
        permission_manager._edits[kwargs["approval_id"]] = {"model": "openai/gpt", CREATE_EFFORT_EDIT: "minimal"}
        return ApprovalOutcome.APPROVED

    with patch.object(permission_manager, "request_approval_outcome", _approve):
        result = await confirm_before_run(
            "conversation", dict(CREATE_ARGS), "c1", {"thread_id": "t1", **INHERITED_META}, {"metadata": {}}
        )
    metadata = result.attestation_metadata()
    assert metadata[CREATE_MODEL_EDIT_METADATA_KEY] == {"from": "anthropic/opus", "to": "openai/gpt"}
    assert metadata[CREATE_EFFORT_EDIT_METADATA_KEY] == "minimal"


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_confirmed_model_and_effort_are_sent_to_the_host() -> None:
    edit = {"from": "anthropic/opus", "to": "openai/gpt"}
    result, peer_create = await _create(
        {**INHERITED_META, CREATE_MODEL_EDIT_METADATA_KEY: edit, CREATE_EFFORT_EDIT_METADATA_KEY: "minimal"}
    )
    request = peer_create.await_args.args[0]
    assert (request["model_key"], request[CREATE_EFFORT_FIELD]) == ("openai/gpt", "minimal")
    assert result["ok"] is True


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_effort_on_the_inherited_model_is_kept() -> None:
    _, peer_create = await _create({**INHERITED_META, CREATE_EFFORT_EDIT_METADATA_KEY: "high"})
    assert peer_create.await_args.args[0][CREATE_EFFORT_FIELD] == "high"


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_effort_not_offered_by_the_chosen_model_is_rejected_not_replaced() -> None:
    # 卡上换到 GPT 6，却带着 Opus 才有的「medium」：拒绝，不退回别的档位，也不建对话。
    edit = {"from": "anthropic/opus", "to": "openai/gpt"}
    result, peer_create = await _create(
        {**INHERITED_META, CREATE_MODEL_EDIT_METADATA_KEY: edit, CREATE_EFFORT_EDIT_METADATA_KEY: "medium"}
    )
    peer_create.assert_not_awaited()
    assert result["error"]["code"] == PEER_EFFORT_INVALID
    assert result["error"]["candidates"] == [{"id": "minimal", "name": "最少"}, {"id": "high", "name": "高"}]


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_effort_for_a_model_without_efforts_is_rejected() -> None:
    edit = {"from": "anthropic/opus", "to": "plain/model"}
    result, peer_create = await _create(
        {**INHERITED_META, CREATE_MODEL_EDIT_METADATA_KEY: edit, CREATE_EFFORT_EDIT_METADATA_KEY: "high"}
    )
    peer_create.assert_not_awaited()
    assert result["error"]["code"] == PEER_EFFORT_INVALID


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_without_a_card_effort_the_request_is_unchanged() -> None:
    _, peer_create = await _create(dict(INHERITED_META))
    assert CREATE_EFFORT_FIELD not in peer_create.await_args.args[0]


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_catalog_unavailable_accepts_only_effort_shaped_ids() -> None:
    _, peer_create = await _create({**INHERITED_META, CREATE_EFFORT_EDIT_METADATA_KEY: "high"}, models=[])
    assert peer_create.await_args.args[0][CREATE_EFFORT_FIELD] == "high"
    result, rejected = await _create({**INHERITED_META, CREATE_EFFORT_EDIT_METADATA_KEY: "not an id!"}, models=[])
    rejected.assert_not_awaited()
    assert result["error"]["code"] == PEER_EFFORT_INVALID


@pytest.mark.asyncio
async def test_catalog_parses_the_effort_menu() -> None:
    items = [
        {"model_key": "m", "display_name": "M", "thinking_efforts": [{"id": "low", "display_name": "低"}, {"x": 1}]},
        {"model_key": "n", "display_name": "N", "thinking_efforts": None},
    ]
    with patch("app.llm.model_catalog._catalog_items", AsyncMock(return_value=items)):
        models = await enabled_models()
    assert models[0].efforts == (("low", "低"),)
    assert models[1].efforts == ()
