"""子代理 / Team 成员发出的提问卡：放行到父对话，并标明是谁问的。

子树里的自定义事件默认不进父对话（见 ``stream_event_policy``）；提问卡和审批卡一样要用户
当场处理，所以放行。卡片上附带来源字段，前端据此显示「来自子代理 xxx」，并在该 worker
结束时把它名下没答的卡片标记为过期。答案仍按 ``question_id`` 交回 ``ask_user_tool`` 的
等待登记，发问的协程（跑在子代理里）被唤醒；作答路由不校验对话归属。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.eventbus.constants import META_SUBAGENT_LABEL, META_SUBAGENT_NAME, META_WORKER_ID

#: ``ask_user_tool.dispatch_and_wait`` 派发的自定义事件名，与对应 SSE 帧同值；真源在 ``eventbus.names``，0.4.7 删转导出。
from app.agent.eventbus.names import CUSTOM_EVENT_ASK_USER_QUESTION as CUSTOM_EVENT_ASK_USER_QUESTION
from app.agent.team.constants import MEMBER_INSTANCE_PREFIX

#: 子树里允许穿透到父对话的提问类事件（白名单，其它子树事件仍默认拒绝）。
SUBTREE_QUESTION_EVENTS = frozenset({CUSTOM_EVENT_ASK_USER_QUESTION})

#: 提问卡 payload 的来源字段：发问的 worker、它的名称（子代理名 / 成员名）与种类。
QUESTION_SOURCE_WORKER_ID = "source_worker_id"
QUESTION_SOURCE_NAME = "source_name"
QUESTION_SOURCE_KIND = "source_kind"
SOURCE_KIND_SUBAGENT = "subagent"
SOURCE_KIND_TEAM_MEMBER = "team_member"

_PAYLOAD_WORKER_ID = "worker_id"


def source_fields(worker_id: str, name: str, kind: str = SOURCE_KIND_SUBAGENT) -> dict[str, str]:
    """来源三元组；后台子代理的转发器在派发前就附上。"""
    return {QUESTION_SOURCE_WORKER_ID: worker_id, QUESTION_SOURCE_NAME: name, QUESTION_SOURCE_KIND: kind}


def _kind_from_label(label: str) -> str:
    return SOURCE_KIND_TEAM_MEMBER if label.startswith(MEMBER_INSTANCE_PREFIX) else SOURCE_KIND_SUBAGENT


def question_source_fields(metadata: Mapping[str, Any], payload: Mapping[str, Any]) -> dict[str, str]:
    """补齐来源字段：payload 已带的优先（后台转发），否则取子图 run 的 metadata（前台 / Team 成员）。"""
    worker_id = str(
        payload.get(QUESTION_SOURCE_WORKER_ID) or metadata.get(META_WORKER_ID) or payload.get(_PAYLOAD_WORKER_ID) or ""
    )
    name = str(payload.get(QUESTION_SOURCE_NAME) or metadata.get(META_SUBAGENT_NAME) or "")
    kind = str(payload.get(QUESTION_SOURCE_KIND) or _kind_from_label(str(metadata.get(META_SUBAGENT_LABEL) or "")))
    return source_fields(worker_id, name, kind)


def subtree_question_payload(
    payload: Mapping[str, Any], worker_fields: Mapping[str, Any], metadata: Mapping[str, Any]
) -> dict[str, Any]:
    """子树提问卡送进父对话时的完整 payload：原字段 + worker 身份 + 来源。"""
    merged = {**payload, **worker_fields}
    return {**merged, **question_source_fields(metadata, merged)}
