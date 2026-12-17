"""按对话查询本进程运行态（`thread_runtime_state`）的字段名与归属键（单一来源）。"""

from __future__ import annotations

#: 快照对外字段名：宿主路由与 ``conversation(action="status")`` 按这些键读取。
FIELD_TURN_RUNNING = "turn_running"
FIELD_SUBAGENTS = "subagents"
FIELD_TERMINALS = "terminals"
FIELD_CI_WAITS = "ci_waits"
FIELD_WAITING_USER = "waiting_user"
FIELD_ASK_USER = "ask_user"
FIELD_APPROVAL = "approval"
#: ``conversation(action="status")`` 的「正在等谁」明细（``thread_waiting_on``）与其中的分组键。
FIELD_WAITING_ON = "waiting_on"
FIELD_BACKGROUND = "background"
FIELD_PEER_REPLIES = "peer_replies"

#: 子代理（含 Team 成员）子图 config.metadata 里指向父对话的键，见 ``delegate_run_config.graph_config``
#: 与 ``team.member_run``。审批卡显示在父对话里，按它归属。
META_PARENT_THREAD_ID = "parent_thread_id"
#: 子代理子图 config.metadata 里的 worker 标记（``delegate_run_config`` / ``context_fork`` / ``team.member_run``
#: 写入）。子代理里 ``current_thread_id`` 是父对话 id，靠它区分是不是对话自己的调用。
META_SUBAGENT_WORKER_ID = "subagent_worker_id"
