"""研判模型选择：选了且可用就用；选了但不可用回落后台模型并 warn；没选跟随后台模型。"""

from __future__ import annotations

import logging

import pytest

from app.api.agent import issue_intake_model
from app.api.agent.issue_intake_contracts import IntakeJudgeRequest
from app.llm import model_catalog
from app.llm.model_catalog import CatalogModel

BACKGROUND = "background-model"
PICKED = "picked-model"


@pytest.fixture
def sources(monkeypatch):
    catalog: list[CatalogModel] = []

    async def _enabled_models() -> list[CatalogModel]:
        return list(catalog)

    async def _background() -> str:
        return BACKGROUND

    monkeypatch.setattr(model_catalog, "enabled_models", _enabled_models)
    monkeypatch.setattr(issue_intake_model, "resolve_background_model_key", _background)
    return catalog


@pytest.mark.asyncio
async def test_picked_and_available_is_used(sources):
    sources.append(CatalogModel(key=PICKED, name="Picked"))
    assert await issue_intake_model.resolve_judge_model_key(f" {PICKED} ") == PICKED


@pytest.mark.asyncio
async def test_picked_but_gone_falls_back_with_warning(sources, caplog):
    sources.append(CatalogModel(key="other", name="Other"))
    with caplog.at_level(logging.WARNING, logger=issue_intake_model.__name__):
        assert await issue_intake_model.resolve_judge_model_key(PICKED) == BACKGROUND
    assert issue_intake_model.WARN_CODE_MODEL_UNAVAILABLE in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize("requested", [None, "", "   "])
async def test_not_picked_follows_agent_without_catalog_lookup(monkeypatch, sources, requested):
    async def _boom() -> list[CatalogModel]:
        raise AssertionError("跟随 Agent 时不该查可用清单")

    monkeypatch.setattr(model_catalog, "enabled_models", _boom)
    assert await issue_intake_model.resolve_judge_model_key(requested) == BACKGROUND


def test_request_model_key_is_optional_and_bounded():
    base = {"rules": [{"id": "r", "question": "q"}], "source": "github", "actor": "a", "text": "t"}
    assert IntakeJudgeRequest.model_validate(base).model_key is None
    assert IntakeJudgeRequest.model_validate({**base, "model_key": PICKED}).model_key == PICKED
    with pytest.raises(ValueError):
        IntakeJudgeRequest.model_validate({**base, "model_key": "x" * 201})
