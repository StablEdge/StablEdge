"""方案 C：规则预检子集放行——相同、子集、空集、超集、内容变更五种情况。"""

from __future__ import annotations

import pytest

from app.agent.services.project_instruction_coverage import (
    rule_entry_keys,
    rulesets_covered_by_active,
)
from app.agent.services.project_instruction_preflight import (
    PROJECT_INSTRUCTIONS_REFRESH_REQUIRED,
    preflight_project_instructions,
)
from app.agent.services.test_project_instruction_preflight import (
    _empty_snapshot,
    _snapshot,
    _state,
)
from app.agent.state import AgentState
from app.runtime.context import current_thread_id

_LOADER = "app.agent.services.project_instruction_preflight.load_project_instructions"
_ROOT_FILE = "src/main.py"
_API_FILE = "services/api/a.py"
_WEB_FILE = "services/web/b.py"
_EMPTY_FILE = "empty_dir/file.txt"


def _scoped(target_path: str, *rule_snapshots: dict) -> dict:
    """模拟子目录目标：作用域链包含根规则与沿途嵌套规则的全部条目。"""
    first = rule_snapshots[0]
    entries = tuple(entry for snapshot in rule_snapshots for entry in snapshot["entries"])
    return {
        **first,
        "content": "\n".join(entry["content"] for entry in entries),
        "target_path": target_path,
        "entries": entries,
        "ruleset_fingerprint": f"rs:{target_path}",
    }


def _api_chain() -> dict:
    nested = _snapshot(rule_path="services/api/AGENTS.md", content="api only")
    return _scoped(_API_FILE, _snapshot(), nested)


def _web_chain(content: str = "web only") -> dict:
    nested = _snapshot(rule_path="services/web/AGENTS.md", content=content)
    return _scoped(_WEB_FILE, _snapshot(), nested)


def _active_state(*snapshots: dict) -> AgentState:
    state = _state(snapshots[0])
    state["project_instruction_active_snapshots"] = list(snapshots)
    state["project_instruction_active_bundle_fingerprint"] = "active-bundle"
    return state


async def _preflight(monkeypatch, state: AgentState, resolved: dict[str, dict], path: str):
    async def fake_load(_thread_id: str, **kwargs):
        return resolved[str(kwargs.get("tool_path") or "")]

    monkeypatch.setattr(_LOADER, fake_load)
    token = current_thread_id.set("thread-coverage")
    try:
        # 写调用：受新规则管辖时会被拦下（#22），子集放行与否才看得出来。
        call = {"id": "c1", "name": "text_file", "args": {"action": "modify", "path": path}}
        return await preflight_project_instructions([call], state)
    finally:
        current_thread_id.reset(token)


def _assert_passed(result) -> None:
    assert not result.refresh_required
    assert not result.rejected
    assert result.state_update == {}


def _assert_refresh(result) -> None:
    assert result.refresh_required
    assert PROJECT_INSTRUCTIONS_REFRESH_REQUIRED in result.rejected[0][0].content
    assert result.state_update


def test_entry_keys_include_member_path_scope_and_content_hash() -> None:
    keys = rule_entry_keys([_snapshot(), "not-a-snapshot", {"entries": ["bad"]}])
    assert len(keys) == 1
    member_id, relative_path, scope_root, content_hash = next(iter(keys))
    assert (member_id, relative_path, scope_root) == ("workspace-a", "AGENTS.md", ".")
    assert content_hash.startswith("sha256:")
    other_member = _snapshot(member_id="workspace-b")
    assert not rulesets_covered_by_active([other_member], [_snapshot()])


@pytest.mark.asyncio
async def test_identical_ruleset_passes(monkeypatch) -> None:
    api = _api_chain()
    result = await _preflight(monkeypatch, _active_state(api), {_API_FILE: api}, _API_FILE)
    _assert_passed(result)


@pytest.mark.asyncio
async def test_subset_ruleset_passes_when_switching_back_to_parent(monkeypatch) -> None:
    # 生效作用域是 services/api（根 + 嵌套），回到根目录时只需根规则：子集，直接放行。
    result = await _preflight(monkeypatch, _active_state(_api_chain()), {_ROOT_FILE: _snapshot()}, _ROOT_FILE)
    _assert_passed(result)


@pytest.mark.asyncio
async def test_subset_passes_for_previously_seen_sibling_scope(monkeypatch) -> None:
    state = _active_state(_api_chain(), _web_chain())
    result = await _preflight(monkeypatch, state, {_WEB_FILE: _web_chain()}, _WEB_FILE)
    _assert_passed(result)


@pytest.mark.asyncio
async def test_empty_ruleset_passes(monkeypatch) -> None:
    empty = _empty_snapshot(target_path=_EMPTY_FILE)
    result = await _preflight(monkeypatch, _active_state(_api_chain()), {_EMPTY_FILE: empty}, _EMPTY_FILE)
    _assert_passed(result)


@pytest.mark.asyncio
async def test_superset_with_unseen_rule_file_requires_refresh(monkeypatch) -> None:
    # 生效的只有根规则，进入 services/web 后出现未生效的嵌套规则：超集，必须刷新。
    result = await _preflight(monkeypatch, _active_state(_snapshot()), {_WEB_FILE: _web_chain()}, _WEB_FILE)
    _assert_refresh(result)
    assert "web only" in result.state_update["project_agent_instructions"]


@pytest.mark.asyncio
async def test_updated_rule_content_on_same_path_requires_refresh(monkeypatch) -> None:
    state = _active_state(_api_chain(), _web_chain())
    updated = _web_chain(content="web only v2")
    result = await _preflight(monkeypatch, state, {_WEB_FILE: updated}, _WEB_FILE)
    _assert_refresh(result)
    assert "web only v2" in result.state_update["project_agent_instructions"]


@pytest.mark.asyncio
async def test_updated_root_rule_with_same_path_is_not_a_subset(monkeypatch) -> None:
    changed_root = _snapshot(content="root rule v2")
    result = await _preflight(monkeypatch, _active_state(_api_chain()), {_ROOT_FILE: changed_root}, _ROOT_FILE)
    _assert_refresh(result)
