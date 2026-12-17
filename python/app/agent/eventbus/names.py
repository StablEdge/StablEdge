"""自定义事件名（``BusEvent.kind == "custom"`` 的 ``name``）的单一真源（阶段2 对齐稿 §3.3、F8）。

- 与 SSE ``type`` 是两个命名空间：SSE 真源在 ``app/api/agent/sse.py::SSE``，消费端负责翻译；
  不少事件名与 SSE type 同值（原样透传的那些），但改一边不等于改另一边。
- 旧位置（``agent/constants.py``、``compact_constants`` 等）改为从这里 re-export，0.4.7 删；新代码只从这里取。
- 门禁（2-7）：生产代码 ``dispatch`` / ``emit`` 的事件名不得是裸字面量。
- 本模块只依赖生成的常量文件，任何层都能 import。
"""

from __future__ import annotations

from typing import Final

from app.agent.generated_midround_delivery import MidRoundDeliveryEvent
from app.ipc.generated_constants import (
    AGENT_SSE_EVENT_COMPACT_APPLIED,
    AGENT_SSE_EVENT_COMPACT_BACKGROUND_STARTED,
    AGENT_SSE_EVENT_COMPACT_DISCARDED,
    AGENT_SSE_EVENT_TASK_GRAPH_OP,
)

# ---- harness（Agent Complex）----
CUSTOM_EVENT_HARNESS_PLAN: Final = "harness_plan"
CUSTOM_EVENT_HARNESS_CHECKPOINT: Final = "harness_checkpoint"
CUSTOM_EVENT_HARNESS_SUMMARY: Final = "harness_summary"
CUSTOM_EVENT_EXECUTOR_TODO_UPDATE: Final = "executor_todo_update"
CUSTOM_EVENT_TODO_STATUS: Final = "todo_status"
CUSTOM_EVENT_TASK_GRAPH_OP: Final = AGENT_SSE_EVENT_TASK_GRAPH_OP

# ---- 进度、用量、缓存 ----
CUSTOM_EVENT_TODO_UPDATE: Final = "todo_update"
CUSTOM_EVENT_USAGE_UPDATE: Final = "usage_update"
CUSTOM_EVENT_CACHE_EPOCH: Final = "cache_epoch"
CUSTOM_EVENT_SKILL_RUNTIME_STATE: Final = "skill_runtime_state"
CUSTOM_EVENT_SKILL_RESULT_WITHHELD: Final = "skill_result_withheld"
CUSTOM_EVENT_SKILL_SCRIPT_SANDBOX_PREPARING: Final = "skill_script_sandbox_preparing"

# ---- 工具回执 ----
#: 被拦下、没有真正执行的工具调用（预检、门禁、用户拒绝等）没有 tool_end，由 tool_node 补发，
#: 流层照常发 tool_result，前端才能落库并原样回放。
CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT: Final = "unexecuted_tool_result"
#: 工具结果末尾追加了 definition-reminder：流层转成同名帧，前端存进该工具段的 metadata，回放时拼回。
CUSTOM_EVENT_TOOL_RESULT_REMINDER: Final = "tool_result_reminder"

# ---- 人类参与（审批、提问、插件门控、插话、轮中投递）----
CUSTOM_EVENT_TOOL_PERMISSION_REQUEST: Final = "tool_permission_request"
#: 长期记忆合卡（Q-286，``memory_proposal_groups``）：组人数 / 领头变化、组内成员结算。
CUSTOM_EVENT_TOOL_PERMISSION_GROUP: Final = "tool_permission_group"
CUSTOM_EVENT_TOOL_PERMISSION_SETTLED: Final = "tool_permission_settled"
CUSTOM_EVENT_ASK_USER_QUESTION: Final = "ask_user_question"
CUSTOM_EVENT_PLUGIN_GUARD_FINAL: Final = "plugin_guard_final"
CUSTOM_EVENT_USER_STEER_APPLIED: Final = "user_steer_applied"
CUSTOM_EVENT_MIDROUND_DELIVERY_APPLIED: Final = MidRoundDeliveryEvent.MIDROUND_DELIVERY_APPLIED.value

# ---- 模型调用：重试、撤回、降级、断网 ----
CUSTOM_EVENT_LLM_RETRY: Final = "llm_retry"
CUSTOM_EVENT_LLM_ATTEMPT_RETRACT: Final = "llm_attempt_retract"
CUSTOM_EVENT_RECOVERABLE_MODEL_FAILURE: Final = "recoverable_model_failure"
CUSTOM_EVENT_MODEL_FAILOVER: Final = "model_failover"
CUSTOM_EVENT_NETWORK_WAIT: Final = "network_wait"
CUSTOM_EVENT_NETWORK_RESTORED: Final = "network_restored"
#: 写到输出上限后续写 / 降档重发的状态条（P-040c）：主对话透传为 `status` 帧。
CUSTOM_EVENT_OUTPUT_LIMIT_STATUS: Final = "output_limit_status"
#: 续写用满仍未写完：主对话透传为 `output_limit_reached` 帧，前端在回答末尾加一行灰字提示段。
CUSTOM_EVENT_OUTPUT_LIMIT_REACHED: Final = "output_limit_reached"

# ---- 上下文压缩 ----
CUSTOM_EVENT_COMPACT_STARTED: Final = "compact_started"
CUSTOM_EVENT_COMPACT_DONE: Final = "compact_done"
CUSTOM_EVENT_COMPACT_FAILED: Final = "compact_failed"
CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED: Final = AGENT_SSE_EVENT_COMPACT_BACKGROUND_STARTED
CUSTOM_EVENT_COMPACT_APPLIED: Final = AGENT_SSE_EVENT_COMPACT_APPLIED
CUSTOM_EVENT_COMPACT_DISCARDED: Final = AGENT_SSE_EVENT_COMPACT_DISCARDED

# ---- MCP ----
CUSTOM_EVENT_MCP_TOOL_STARTED: Final = "mcp_tool_started"
CUSTOM_EVENT_MCP_TOOL_FINISHED: Final = "mcp_tool_finished"
CUSTOM_EVENT_MCP_TOOL_PROGRESS: Final = "mcp_tool_progress"
CUSTOM_EVENT_MCP_APPROVAL_RELEASED: Final = "mcp_approval_released"

# ---- 子代理 / 团队成员（worker 级）----
# 每帧必带 worker_id，前端按它写入对应的隐藏子线程（docs/events.md 登记）。
CUSTOM_EVENT_WORKER_SPAWNED: Final = "worker_spawned"
CUSTOM_EVENT_WORKER_DONE: Final = "worker_done"
CUSTOM_EVENT_WORKER_STATE: Final = "worker_state"
CUSTOM_EVENT_WORKER_THINKING: Final = "worker_thinking"
CUSTOM_EVENT_WORKER_TOKEN: Final = "worker_token"
CUSTOM_EVENT_WORKER_TOOL_START: Final = "worker_tool_start"
CUSTOM_EVENT_WORKER_TOOL_RESULT: Final = "worker_tool_result"
