"""定时轮请求（宿主 H3）：`MessageRequest.schedule_run_id` 随 scheduled_task 轮下发并被接收。"""

from __future__ import annotations

from app.api.agent.test_invocation_cache_boundary import MessageRequest
from app.tools.sleep_background import NON_USER_SYSTEM_ORIGINS

SCHEDULED_TASK = "scheduled_task"
RUN_ID = "tsr_1"


def test_scheduled_turn_carries_schedule_run_id() -> None:
    req = MessageRequest.model_validate(
        {
            "thread_id": "thread-schedule",
            "content": "汇总今天的提交",
            "system_origin": SCHEDULED_TASK,
            "unattended": True,
            "unattended_profile": "read-only",
            "schedule_run_id": RUN_ID,
        }
    )
    assert (req.system_origin, req.unattended, req.schedule_run_id) == (SCHEDULED_TASK, True, RUN_ID)


def test_schedule_run_id_defaults_to_none() -> None:
    req = MessageRequest(thread_id="thread-plain", content="你好")
    assert req.schedule_run_id is None
    assert "schedule_run_id" in req.model_dump()


def test_scheduled_task_is_not_a_user_message() -> None:
    assert SCHEDULED_TASK in NON_USER_SYSTEM_ORIGINS
