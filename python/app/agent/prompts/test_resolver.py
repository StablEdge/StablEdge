import pytest

from app.agent.prompts.resolver import USER_PREFERENCES_INTRO, PromptResolver, PromptSource
from app.config import config


class _Engine:
    def __init__(self, template: dict | None):
        self.template = template

    async def get_enterprise_prompt_template(self, pipeline: str, slot: str) -> dict | None:
        assert pipeline == "agent"
        assert slot == "role"
        return self.template


@pytest.mark.asyncio
async def test_user_addition_appends_without_replacing_enterprise(monkeypatch) -> None:
    """用户设置是追加：企业基底必须整段留在前面，否则内置工具纪律会被静默清空。"""
    monkeypatch.setattr(
        config,
        "prompt_overrides",
        [
            {
                "pipeline": "agent",
                "slot": "role",
                "content": "  reply in English  ",
                "enabled": True,
                "updated_at": 42,
            }
        ],
    )
    resolver = PromptResolver(_Engine({"content": "enterprise role", "revision": "e1"}))

    resolved = await resolver.resolve("agent", "role", "builtin role")

    assert resolved.content.startswith("enterprise role")
    assert "reply in English" in resolved.content
    assert "<user_preferences>" in resolved.content
    assert resolved.user_addition == "reply in English"
    # 基底仍标记为企业，追加不是一个"来源"；revision 同时留下两层的痕迹。
    assert resolved.source is PromptSource.ENTERPRISE
    assert resolved.revision == "e1+user:42"


@pytest.mark.asyncio
async def test_user_addition_declares_its_precedence(monkeypatch) -> None:
    """包裹段落要写明冲突时以上层为准，否则矛盾指令下的行为不可预测。"""
    monkeypatch.setattr(
        config,
        "prompt_overrides",
        [
            {
                "pipeline": "chat",
                "slot": "role",
                "content": "always answer in one sentence",
                "enabled": True,
                "updated_at": 7,
            }
        ],
    )

    resolved = await PromptResolver(None).resolve("chat", "role", "builtin role")

    assert USER_PREFERENCES_INTRO in resolved.content
    assert resolved.content.index(USER_PREFERENCES_INTRO) < resolved.content.index("always answer in one sentence")


@pytest.mark.asyncio
async def test_enterprise_then_builtin_fallback(monkeypatch) -> None:
    monkeypatch.setattr(config, "prompt_overrides", [])
    enterprise = await PromptResolver(_Engine({"content": "enterprise role", "revision": "e1"})).resolve(
        "agent", "role", "builtin role"
    )
    built_in = await PromptResolver(_Engine(None)).resolve("agent", "role", "builtin role")

    assert enterprise.source is PromptSource.ENTERPRISE
    assert enterprise.content == "enterprise role"
    assert built_in.source is PromptSource.BUILTIN
    assert built_in.content == "builtin role"
    assert built_in.revision.startswith("sha256:")


@pytest.mark.asyncio
async def test_resolve_inherited_omits_user_addition(monkeypatch) -> None:
    """设置页显示的基底不能带上用户追加，否则"你的补充附加在哪一层之后"就说不清了。"""
    monkeypatch.setattr(
        config,
        "prompt_overrides",
        [
            {
                "pipeline": "agent",
                "slot": "role",
                "content": "desktop role",
                "enabled": True,
                "updated_at": 42,
            }
        ],
    )
    resolver = PromptResolver(_Engine({"content": "enterprise role", "revision": "e1"}))

    resolved = await resolver.resolve_inherited("agent", "role", "builtin role")

    assert resolved.content == "enterprise role"
    assert resolved.source is PromptSource.ENTERPRISE
    assert resolved.user_addition == ""


@pytest.mark.asyncio
async def test_resolve_inherited_rejects_non_editable_slot() -> None:
    with pytest.raises(ValueError):
        await PromptResolver(None).resolve_inherited("task_builder", "role", "builtin")


@pytest.mark.asyncio
async def test_subagent_operator_pipeline_is_editable() -> None:
    from app.agent.services.mode_policy import PIPELINE_SUBAGENT_OPERATOR

    resolved = await PromptResolver(None).resolve(PIPELINE_SUBAGENT_OPERATOR, "role", "operator builtin")
    assert resolved.content == "operator builtin"
    assert resolved.source is PromptSource.BUILTIN


@pytest.mark.asyncio
async def test_disabled_or_empty_user_addition_is_ignored(monkeypatch) -> None:
    monkeypatch.setattr(
        config,
        "prompt_overrides",
        [
            {
                "pipeline": "agent",
                "slot": "role",
                "content": "",
                "enabled": False,
                "updated_at": 1,
            }
        ],
    )

    resolved = await PromptResolver(_Engine(None)).resolve("agent", "role", "builtin")

    assert resolved.source is PromptSource.BUILTIN
    assert resolved.content == "builtin"
    assert "<user_preferences>" not in resolved.content
