"""HITL（human-in-the-loop）路由：tool approval / ask_user 答复。

两条路由都返回 `{"success": bool}` 形态——**注意**：与其它路由的
`{"success": True, "data": ...}` 信封不同，这里的 `success` 直接表示
"approval / answer 是否被找到并消费"。前端依赖此差异做"按钮 disable /
保留 UI"决策。**不要**统一改成标准信封。`/tool-approval` 找不到等待中的卡时另带
`code: APPROVAL_NOT_PENDING` 与 `reason`（timeout / stream_ended / unknown），前端据此说明卡片为何失效。
"""

from __future__ import annotations

import json

from fastapi import APIRouter, HTTPException

from app.tools.ask_user_tool import submit_answer as submit_question_answer
from app.tools.task_graph_tools import submit_task_graph_result

from .contracts import (
    AnswerQuestionRequest,
    TaskGraphOperationResultRequest,
    ToolApprovalRequest,
)

router = APIRouter()


@router.post("/tool-approval")
async def submit_tool_approval(req: ToolApprovalRequest):
    from app.agent.services.approval_pending import APPROVAL_NOT_PENDING
    from app.agent.services.tool_permissions import permission_manager

    found = permission_manager.submit_approval_with_tool(
        approval_id=req.approval_id,
        approved=req.approved,
        tool_name=req.tool_name,
        session_wide=req.session_wide,
        session_scope=req.session_scope,
        edits=req.edits,
    )
    if not found:
        reason = permission_manager.groups.ended_reason(req.approval_id)
        return {"success": False, "code": APPROVAL_NOT_PENDING, "reason": reason}
    return {"success": found}


@router.post("/answer-question")
async def answer_question(req: AnswerQuestionRequest):
    found = submit_question_answer(req.question_id, req.answer)
    return {"success": found}


@router.post("/task-graph-operation-result")
async def task_graph_operation_result(req: TaskGraphOperationResultRequest):
    result = None
    if req.result_json:
        try:
            decoded = json.loads(req.result_json)
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=422, detail="result_json must be valid JSON") from exc
        if not isinstance(decoded, dict):
            raise HTTPException(status_code=422, detail="result_json must encode an object")
        result = decoded
    found = submit_task_graph_result(
        req.operation_id,
        success=req.success,
        result=result,
        error=req.error,
    )
    return {"success": found}
