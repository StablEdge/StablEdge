"""执行方案那一轮发给模型的执行上下文(Plan 模式优化方案 §4.1)。"""

from __future__ import annotations

from app.agent.orchestrator import (
    PLAN_EXECUTE_FALLBACK_REQUEST,
    PLAN_EXECUTION_TODO_INSTRUCTION,
    decorate_request_with_plan,
    plan_to_execution_context,
)

_PLAN = {
    "plan_id": "plan-1",
    "title": "整理报表",
    "summary": "汇总并校验",
    "todos": [
        {"id": "todo-1", "content": "收集数据", "status": "pending"},
        {"id": "todo-2", "content": "生成报表", "status": "pending"},
    ],
}


def test_execution_context_asks_for_todo_write_with_plan_ids() -> None:
    context = plan_to_execution_context(_PLAN)
    assert PLAN_EXECUTION_TODO_INSTRUCTION in context
    assert "todo_write" in context
    assert "收集数据" in context
    # 要求在方案正文之前,模型读到方案时已知道先建清单。
    assert context.index("todo_write") < context.index("收集数据")


def test_empty_request_uses_shared_fallback_sentence() -> None:
    decorated = decorate_request_with_plan("  ", _PLAN)
    assert decorated.startswith(PLAN_EXECUTE_FALLBACK_REQUEST)


def test_without_plan_request_is_untouched() -> None:
    assert decorate_request_with_plan("原样", None) == "原样"


def test_fallback_sentence_matches_frontend_constant() -> None:
    from pathlib import Path

    frontend = Path(__file__).resolve().parents[3] / "src" / "entities" / "chat" / "planConstants.ts"
    assert f'PLAN_EXECUTE_FALLBACK_REQUEST = "{PLAN_EXECUTE_FALLBACK_REQUEST}"' in frontend.read_text(encoding="utf-8")
