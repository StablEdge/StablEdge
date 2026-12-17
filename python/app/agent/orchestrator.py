from __future__ import annotations

import json
import re
from typing import Any
from uuid import uuid4

from app.agent.constants import (
    HARNESS_STATE_SCHEMA_VERSION,
    TODO_STATUS_COMPLETED_UNVERIFIED,
    TODO_STATUS_PENDING,
)
from app.agent.context.harness_llm import ROLE_PLAN, ROLE_PLANNER, ROLE_REVIEW, isolated_harness_llm
from app.agent.context.memory_block import long_term_memory_block
from app.agent.context.project_instructions import project_instructions_block
from app.agent.context.usage_log import (
    CALL_KIND_HARNESS_PLANNER,
    CALL_KIND_HARNESS_REVIEW,
    CALL_KIND_PLAN,
    record_call_usage,
)
from app.agent.model_slots import SLOT_PLANNER, slot_model_or_agent, with_purpose_effort
from app.agent.prompts.definition import DEFINITION_PROTOCOL
from app.agent.services.tool_call_utils import extract_usage
from app.llm.proxy.context import current_request_purpose
from app.primitives.messages import AIMessage, BaseMessage, SystemMessage
from app.runtime.context import current_thread_id

_JSON_BLOCK_RE = re.compile(r"```(?:json)?\s*(\{[\s\S]*\}|\[[\s\S]*\])\s*```", re.IGNORECASE)

#: Plan 模式下 planner 返回了解析不出步骤的内容(登记见 docs/error-codes.md)。
PLAN_UNPARSEABLE_CODE = "PLAN_UNPARSEABLE"
#: 执行方案时用户正文为空的兜底句;与前端 `planConstants.PLAN_EXECUTE_FALLBACK_REQUEST` 逐字一致。
PLAN_EXECUTE_FALLBACK_REQUEST = "请按已确认方案开始执行。"
#: 执行上下文里要求 agent 先按方案建 todo 清单:Lite 执行不回写方案 todo,进度只能由 todo_write 承载。
PLAN_EXECUTION_TODO_INSTRUCTION = (
    "Before starting, call todo_write to build a checklist from the plan's Todo steps, "
    "reusing each todo's id from the plan. "
    "Update the checklist as you make progress."
)


class PlanUnparseableError(RuntimeError):
    """``strict`` 规划拿不到可用步骤:交给调用方重试或报错,不以兜底假步骤冒充方案。"""

    code = PLAN_UNPARSEABLE_CODE


def _extract_json_payload(text: str) -> Any:
    raw = (text or "").strip()
    if not raw:
        return {}

    match = _JSON_BLOCK_RE.search(raw)
    if match:
        raw = match.group(1).strip()

    for candidate in (raw, raw[raw.find("{") : raw.rfind("}") + 1] if "{" in raw and "}" in raw else raw):
        if not candidate:
            continue
        try:
            return json.loads(candidate)
        except json.JSONDecodeError:
            continue
    return {}


def _list_of_strings(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()]


def _normalize_plan_todos(value: Any) -> list[dict[str, Any]]:
    todos: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    if isinstance(value, list):
        for index, item in enumerate(value, start=1):
            if isinstance(item, dict):
                content = str(item.get("content") or item.get("text") or item.get("title") or "").strip()
                todo_id = str(item.get("id") or f"todo-{index}").strip()
                status = str(item.get("status") or TODO_STATUS_PENDING).strip() or TODO_STATUS_PENDING
                acceptance_criteria = _list_of_strings(item.get("acceptance_criteria"))
                expected_artifacts = _list_of_strings(item.get("expected_artifacts"))
                verification = _list_of_strings(item.get("verification"))
                if item.get("forced_pass") or status == "forced_pass":
                    status = TODO_STATUS_COMPLETED_UNVERIFIED
            else:
                content = str(item).strip()
                todo_id = f"todo-{index}"
                status = TODO_STATUS_PENDING
                acceptance_criteria = []
                expected_artifacts = []
                verification = []
            if not content:
                continue
            if todo_id in seen_ids:
                todo_id = f"todo-{index}"
            seen_ids.add(todo_id)
            todos.append(
                {
                    "id": todo_id,
                    "content": content,
                    "status": status,
                    "acceptance_criteria": acceptance_criteria,
                    "expected_artifacts": expected_artifacts,
                    "verification": verification,
                }
            )
    return todos


def normalize_plan_payload(data: Any, *, original_request: str, plan_id: str | None = None) -> dict[str, Any]:
    payload = data if isinstance(data, dict) else {}
    # 编排必要性裁决(harness start prompt 产出):显式 false 表示 planner 判定
    # 本输入不需要编排(问候/能力询问/续行指令),start 节点据此降级 Lite。
    # 缺省/非 bool 一律视为需要(plan 模式 prompt 不产出该字段,向后兼容)。
    raw_plan_needed = payload.get("plan_needed")
    plan_needed = raw_plan_needed if isinstance(raw_plan_needed, bool) else True
    todos = _normalize_plan_todos(payload.get("todos"))
    # 兜底假 todos 只在"需要编排"时填充:planner 判定无需编排时若仍伪造
    # 「明确目标和边界」三连,会把"你好"也推进完整编排循环。
    if not todos and plan_needed:
        todos = [
            {"id": "todo-1", "content": "明确目标和边界", "status": "pending"},
            {"id": "todo-2", "content": "执行关键步骤并收集结果", "status": "pending"},
            {"id": "todo-3", "content": "汇总结果并给出结论", "status": "pending"},
        ]

    title = str(payload.get("title") or "执行方案").strip() or "执行方案"
    summary = str(payload.get("summary") or payload.get("goal") or original_request).strip() or original_request

    answered_questions = payload.get("answered_questions")
    if isinstance(answered_questions, dict):
        answered_questions = {str(k): str(v) for k, v in answered_questions.items() if str(v).strip()}
    else:
        answered_questions = {}

    return {
        "plan_id": plan_id or str(payload.get("plan_id") or uuid4()),
        "schema_version": HARNESS_STATE_SCHEMA_VERSION,
        "plan_needed": plan_needed,
        # planner 判定无需编排时的一句话原因(日志/调试用;需要编排时为空)。
        "skip_reason": "" if plan_needed else str(payload.get("reason") or "").strip(),
        "title": title,
        "summary": summary,
        "todos": todos,
        "assumptions": _list_of_strings(payload.get("assumptions")),
        "open_questions": _list_of_strings(payload.get("open_questions") or payload.get("questions")),
        "answered_questions": answered_questions,
        "original_request": original_request,
        "status": str(payload.get("status") or "awaiting_confirmation"),
        # harness(Agent Complex)扩展字段:plan 模式下模型不产出 → 空值,
        # 旧消费方不读这三个键,向后兼容。
        "goal": str(payload.get("goal") or "").strip(),
        "constraints": _list_of_strings(payload.get("constraints")),
        "success_criteria": _list_of_strings(payload.get("success_criteria")),
    }


def plan_to_markdown(plan: dict[str, Any]) -> str:
    lines = [f"# {plan.get('title') or 'Plan'}", "", str(plan.get("summary") or "").strip()]
    todos = plan.get("todos") or []
    if todos:
        lines.extend(["", "## Todo"])
        for todo in todos:
            lines.append(f"- [{todo.get('status', 'pending')}] {todo.get('content', '')}")
    assumptions = plan.get("assumptions") or []
    if assumptions:
        lines.extend(["", "## Assumptions"])
        lines.extend(f"- {item}" for item in assumptions)
    answered = plan.get("answered_questions") or {}
    questions = plan.get("open_questions") or []
    if answered:
        lines.extend(["", "## Confirmed by the user"])
        for q, a in answered.items():
            lines.append(f"- **{q}**: {a}")
        unanswered = [q for q in questions if q not in answered]
        if unanswered:
            lines.extend(["", "## Still to confirm"])
            lines.extend(f"- {item}" for item in unanswered)
    elif questions:
        lines.extend(["", "## To confirm"])
        lines.extend(f"- {item}" for item in questions)
    return "\n".join(lines).strip()


def plan_to_execution_context(plan: dict[str, Any]) -> str:
    return (
        "Below is the plan the user confirmed; follow it strictly. "
        "If you need to adjust it during execution, explain why first, then continue. "
        f"{PLAN_EXECUTION_TODO_INSTRUCTION}\n\n"
        f"{plan_to_markdown(plan)}"
    )


def decorate_request_with_plan(current: str, plan: dict[str, Any] | None) -> str:
    if not plan:
        return current
    current_text = (current or "").strip() or PLAN_EXECUTE_FALLBACK_REQUEST
    return f"{current_text}\n\n{plan_to_execution_context(plan)}"


async def _invoke_json_model(
    engine,
    model_id: str,
    system_prompt: str,
    messages: list[BaseMessage],
) -> tuple[AIMessage, Any]:
    llm = with_purpose_effort(await engine.get_model(model_id), model_id)
    # 历史里的用户消息按 definition 分段，规划与验收同样要知道各段的含义。
    system = f"{system_prompt}\n\n{DEFINITION_PROTOCOL}"
    response = await llm.ainvoke([SystemMessage(content=system), *messages])
    purpose = current_request_purpose.get()
    call_kind = {
        ROLE_PLAN: CALL_KIND_PLAN,
        ROLE_PLANNER: CALL_KIND_HARNESS_PLANNER,
        ROLE_REVIEW: CALL_KIND_HARNESS_REVIEW,
    }.get(purpose or "")
    if call_kind:
        record_call_usage(
            thread_id=str(current_thread_id.get() or ""),
            turn=0,
            model_key=model_id,
            usage=extract_usage(response),
            call_kind=call_kind,
        )
    parsed = _extract_json_payload(getattr(response, "content", ""))
    return response, parsed


def _with_long_term_memory(system_prompt: str, long_term_memory: str | None) -> str:
    block = long_term_memory_block(long_term_memory)
    return f"{system_prompt}\n\n{block}" if block else system_prompt


def _with_project_context(
    system_prompt: str,
    *,
    project_agent_instructions: str | None,
    long_term_memory: str | None,
) -> str:
    prompt = f"{system_prompt}{project_instructions_block(project_agent_instructions)}"
    return _with_long_term_memory(prompt, long_term_memory)


async def generate_plan(
    engine,
    *,
    messages: list[BaseMessage],
    model_config: dict[str, str],
    original_request: str,
    system_prompt: str | None = None,
    project_agent_instructions: str | None = None,
    project_agent_instructions_fingerprint: str = "",
    long_term_memory: str | None = None,
    conversation_id: str | None = None,
    strict: bool = False,
) -> dict[str, Any]:
    """生成结构化执行方案(plan 模式与 harness start 节点共用)。

    ``strict`` 为真时,模型输出里解析不出任何步骤就抛 ``PlanUnparseableError``,
    而不是由 ``normalize_plan_payload`` 填入「明确目标和边界」等占位步骤——用户要确认
    执行的方案不能是与需求无关的模板。

    ``system_prompt`` 缺省用内置 planner prompt(plan 模式原行为不变);
    harness start 节点传入扩展版 prompt(goal/constraints/success_criteria,
    见 ``prompts/harness_nodes.HARNESS_START_SYSTEM_PROMPT``)。
    ``long_term_memory`` 只传深刻记忆：规划阶段不检索经验，目录只会占上下文。
    """
    model_id = slot_model_or_agent(model_config, SLOT_PLANNER)
    default_prompt = """You are the Planner of the desktop Agent.

Your only job: turn the user's current request into a structured execution plan.
Do not call tools. Do not invent results that have already been achieved.

Return a JSON object in this format:
{
  "title": "short title",
  "summary": "1-2 sentence summary in the user's language",
  "todos": [
    {"id": "todo-1", "content": "step one", "status": "pending"}
  ],
  "assumptions": ["optional"],
  "open_questions": ["optional"]
}

Requirements:
1. Keep todos to 2-7 items.
2. Each content must be an actionable step, not filler.
3. If information is missing, put the missing items in open_questions.
4. Output only the JSON, with no extra explanation."""
    prompt = _with_project_context(
        system_prompt or default_prompt,
        project_agent_instructions=project_agent_instructions,
        long_term_memory=long_term_memory,
    )
    if conversation_id:
        with isolated_harness_llm(
            conversation_id=conversation_id,
            role=ROLE_PLAN,
            system_content=prompt,
            messages=messages,
            model_key=model_id,
            project_instructions_fingerprint=project_agent_instructions_fingerprint,
            global_memory=long_term_memory or "",
        ):
            response, parsed = await _invoke_json_model(engine, model_id, prompt, messages)
    else:
        response, parsed = await _invoke_json_model(engine, model_id, prompt, messages)
    if strict and not (isinstance(parsed, dict) and _normalize_plan_todos(parsed.get("todos"))):
        raise PlanUnparseableError("Planner returned no parseable plan steps")
    plan = normalize_plan_payload(parsed, original_request=original_request)
    if current_request_purpose.get() == ROLE_PLANNER:
        plan["_llm_usage"] = extract_usage(response)
    return plan


def plan_to_task_brief(plan: dict[str, Any]) -> str:
    """把 start 节点产出的 plan 压成任务说明书文本(系统消息 head 的 ``task`` 键,
    只在变化时发出)。

    刻意**不含** todo status:状态随执行变化,进度由 head 的 ``todos`` 与
    SSE(todo_status)承载,说明书本身在一轮内不变。
    """
    lines = [f"# {plan.get('title') or 'Task brief'}"]
    goal = str(plan.get("goal") or "").strip()
    if goal:
        lines.extend(["", f"Goal: {goal}"])
    summary = str(plan.get("summary") or "").strip()
    if summary:
        lines.extend(["", summary])
    constraints = plan.get("constraints") or []
    if constraints:
        lines.extend(["", "## Constraints"])
        lines.extend(f"- {item}" for item in constraints)
    criteria = plan.get("success_criteria") or []
    if criteria:
        lines.extend(["", "## Acceptance criteria"])
        lines.extend(f"- {item}" for item in criteria)
    todos = plan.get("todos") or []
    if todos:
        lines.extend(["", "## Checklist"])
        lines.extend(f"{i}. {todo.get('content', '')}" for i, todo in enumerate(todos, start=1))
    return "\n".join(lines).strip()
