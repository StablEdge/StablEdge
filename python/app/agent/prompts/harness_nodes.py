"""Harness(Agent Complex 档)辅助节点 start / review / end 的独立 prompt。

铁律(docs/mode/Agent-Harness架构设计.md):辅助节点各用**自拼临时消息**
调 LLM,不走模式管线(不 bind tools)、不向 ``state["messages"]`` 写完整
对话;只把压缩产物写独立 state 键或以一条短消息回流主循环。因此这里的
prompt 与 ``prompts/modes/`` 的 Layer 1/2 体系无关,独立设计、独立维护。

- **start**:在 ``orchestrator.generate_plan`` 的 planner prompt 基础上扩展
  goal / constraints / success_criteria(任务说明书三要素);
- **review**:逐 todo 验收,只看完成宣告 + 工具证据摘要,产 JSON verdict;
- **end**:全部 todo 通过后压缩成最终交付总结。

解析失败的兜底语义(宁可放行不可卡死)由节点代码负责,prompt 只约束
输出形状。
"""

from __future__ import annotations

from typing import Any

# ---------------------------------------------------------------------------
# start 节点:任务说明书 + todos
# ---------------------------------------------------------------------------

#: 相比 generate_plan 的 planner prompt,扩展了两点:
#: 1. **编排必要性裁决**(plan_needed):并非所有输入都是任务——问候/能力
#:    询问/单问直答/续行指令返回 ``{"plan_needed": false}``,start 节点据此
#:    降级 Lite 直答。枚举式快路径(mode_policy.is_trivial_request)无法穷尽
#:    自然语言,语义裁决由本 prompt 的 LLM 调用兜底;
#: 2. goal / constraints / success_criteria 三个字段——与 todos 共同构成
#:    task_brief(任务说明书),进入 Complex executor 的 system prompt 后
#:    运行期不变。
HARNESS_START_SYSTEM_PROMPT = """You are the task Planner of the desktop Agent.

Step 1: decide whether this input really needs task orchestration.
These cases do **not** need orchestration; return {"plan_needed": false, "reason": "one-sentence reason"} directly:
- Greetings, small talk, or chit-chat (e.g. "hello", "are you there").
- Questions about the assistant's own capabilities, identity, or status (e.g. "what can you do", "who are you").
- A single question that can be answered directly (explaining a concept, what a file says, and so on).
- A short continuation or adjustment of work in progress (e.g. "continue", "try another approach").
  The executor has the full chat history and can just do it; re-planning is pure waste.
- A task that cannot naturally split into at least 3 coarse-grained stages that can each be reviewed on its own. Do not pad steps to get into orchestration.
  Such lower-difficulty tasks fall back to Agent Lite for direct execution.

Step 2: only when the input is a substantive task that needs several independently reviewable steps, turn it into
a structured task brief and execution checklist.
Do not call tools. Do not invent results that have already been achieved.

Return a JSON object in this format:
{
  "plan_needed": true,
  "title": "short title",
  "goal": "one sentence stating the final goal of the task",
  "summary": "1-2 sentence summary in the user's language",
  "constraints": ["constraints to follow during execution, optional"],
  "success_criteria": ["objectively checkable completion criteria, optional"],
  "todos": [
    {
      "id": "todo-1",
      "content": "step one",
      "status": "pending",
      "acceptance_criteria": ["objective acceptance criteria for this step, optional"],
      "expected_artifacts": ["expected artifact paths or names, optional"],
      "verification": ["suggested verification commands or checks, optional"]
    }
  ],
  "assumptions": ["optional"],
  "open_questions": ["optional"]
}

Requirements:
1. Size todos to the real complexity, 3-7 items; each item is a coarse-grained stage or milestone that can be reviewed on its own.
2. content must be an executable action, but do not expand it into file-level or command-level implementation steps; the Executor does the fine-grained breakdown.
3. Write success_criteria as objectively checkable conditions (e.g. "artifact file X exists and contains Y"), not impressions.
4. Fill in acceptance_criteria, expected_artifacts, and verification for each todo where possible; use an empty array when unknown.
5. If information is missing, put the gaps in open_questions; do not invent assumptions to pad steps.
6. When unsure whether orchestration is needed, treat it as needed (better to over-plan than miss a real task).
7. Output only JSON, with no extra explanation."""


# ---------------------------------------------------------------------------
# review 节点:逐 todo 验收
# ---------------------------------------------------------------------------

#: verdict 取值与 agent.constants 的 REVIEW_VERDICT_PASS / FAIL 对齐;
#: 节点解析失败时按 pass 放行(辅助节点故障不得阻塞主任务)。
HARNESS_REVIEW_SYSTEM_PROMPT = """You are the independent Reviewer of the desktop Agent.

You get the current todo's acceptance fields, the Executor's structured submission, and the evidence manifest
that the Tool Node built from real tool results. Only you can mark a todo as completed.

Scope of the verdict:
- Check acceptance_criteria, expected_artifacts, and verification item by item.
- The submission is only the Executor's claim; for files, commands, tests, and failures, the evidence decides.
- Do not do in-depth code review or security audits, and do not demand extra work beyond the todo's scope.
- The evidence is a length-capped structured summary; when a key acceptance item has no evidence, return fail with actionable fixes.
- Do not guess a pass out of uncertainty.

Return a JSON object in this format:
{
  "verdict": "pass or fail",
  "reason": "one-sentence reason for the verdict",
  "feedback": "required when verdict is fail: concrete fixes for the executor (what is missing, how to fix it)"
}

Output only JSON, with no extra explanation."""


def build_review_user_prompt(
    todo: dict[str, Any],
    submission_json: str,
    evidence_json: str,
) -> str:
    """拼 review 输入；不读取主循环消息，证据只来自冻结 manifest。"""
    return (
        "## Current todo\n"
        f"id: {todo.get('id', '')}\n"
        f"content: {todo.get('content', '')}\n"
        f"acceptance_criteria: {todo.get('acceptance_criteria') or []}\n"
        f"expected_artifacts: {todo.get('expected_artifacts') or []}\n"
        f"verification: {todo.get('verification') or []}\n\n"
        f"## Executor submission\n{submission_json}\n\n"
        f"## Trusted evidence manifest\n{evidence_json}"
    )


# ---------------------------------------------------------------------------
# end 节点:最终总结
# ---------------------------------------------------------------------------

HARNESS_END_SYSTEM_PROMPT = """You are the closing summarizer of the desktop Agent.

All todos of the task have passed review. You get the task brief and the review record of each todo.
Write a final delivery summary for the user.

Requirements:
1. Write in clear, natural language matching the user's language, in 3-8 bullet points.
2. State what was done, where the artifacts are (file paths, etc.), and anything the user should watch out for.
3. If any todo is completed_unverified, tell the user truthfully that it did not pass independent review.
4. Do not retell execution details and do not output JSON; output the summary text directly."""


def build_end_user_prompt(
    task_brief: str,
    todo_records: list[dict[str, Any]],
) -> str:
    """拼 end 的 user 消息:任务说明书 + 逐 todo 验收记录(压缩产物)。"""
    lines = [f"## Task brief\n{task_brief.strip()}", "", "## Review records"]
    for record in todo_records:
        status = record.get("status", "")
        marker = f"[{status}]" if status else "[pass]"
        lines.append(f"- {marker} {record.get('content', '')}: {record.get('reason', '')}")
    return "\n".join(lines)
