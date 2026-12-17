from __future__ import annotations

from pathlib import Path

APP_ROOT = Path(__file__).resolve().parents[2]


def test_production_epoch_binding_is_not_duplicated() -> None:
    offenders: list[str] = []
    allowed = {
        Path("agent/context/cache_boundary.py"),
        Path("llm/proxy/context.py"),  # installs the request baseline, never a per-call decision
    }
    for path in APP_ROOT.rglob("*.py"):
        if path.name.startswith("test_") or "__pycache__" in path.parts:
            continue
        relative = path.relative_to(APP_ROOT)
        source = path.read_text(encoding="utf-8")
        if ("current_cache_epoch.set(" in source or "current_context_meta.set(" in source) and relative not in allowed:
            offenders.append(relative.as_posix())

    assert offenders == []


def test_every_direct_agent_llm_call_has_coordinator_binding() -> None:
    expected_bindings = {
        # 压缩摘要请求（同步与后台共用）从 compact.py 拆到 compact_summary.py。
        Path("agent/context/compact_summary.py"): "bind_cache_decision(",
        Path("agent/context/compact_main_prefix.py"): "bind_cache_decision(",
        Path("agent/orchestrator.py"): "isolated_harness_llm(",
        Path("agent/nodes/harness.py"): "isolated_harness_llm(",
        # 主模型调用（含兜底切换 / 前缀冲突自愈）从 agent_node.py 拆到 agent_node_invoke.py。
        Path("agent/nodes/agent_node_invoke.py"): "bind_cache_decision(",
    }
    for relative, binding in expected_bindings.items():
        source = (APP_ROOT / relative).read_text(encoding="utf-8")
        assert binding in source, relative.as_posix()


def test_direct_dab_http_calls_include_coordinator_wire_fields() -> None:
    offenders: list[str] = []
    for path in APP_ROOT.rglob("*.py"):
        if path.name.startswith("test_") or "__pycache__" in path.parts:
            continue
        source = path.read_text(encoding="utf-8")
        if (
            "/llm/chat" in source
            and "client.post(" in source
            and "cache_decision_wire_fields(" not in source
            and "_build_request_payload(" not in source
            and "_build_request_payload_with_fingerprint(" not in source
        ):
            offenders.append(path.relative_to(APP_ROOT).as_posix())

    assert offenders == []
