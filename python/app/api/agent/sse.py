"""Sidecar SSE 事件类型常量与帧序列化 helper。

`agent_stream` 通道（宿主转发 sidecar SSE → 前端，登记见
`docs/events.md §2.1`）目前透传宽 payload，但 `type` 字段是稳定契约。本模块
把所有 sidecar 端 emit 的 `type` 字符串收敛到一处真源，避免 stream_routes /
cancel_state / 测试用例各自手写字面量，导致字段名漂移或拼写错误。

新增事件类型时**必须**：

1. 在本模块 `class SSE` 内追加 `Final` 常量；
2. 在 `docs/events.md §2.1`（或后续登记的 SSE event 列表）补一条；
3. 让 stream_routes 通过 `sse_frame(SSE.NEW_EVENT, ...)` 调用，**禁止**重新出现裸字面量。

SSE wire 形状契约：

```
data: {"type": "<event>", ...}\\n\\n
```

`sse_frame` 强制 `ensure_ascii=False` 与字段顺序"type 在最前"，与 P7-6 拆分前
`agent_routes.py` 行为字节级一致。
"""

from __future__ import annotations

import json
from typing import Any, Final


class SSE:
    """所有 sidecar → 宿主 → 前端 SSE 事件 `type` 值。

    分组（与 `stream_routes` 实际发出顺序对齐）：

    - **plan 流转**：plan_start / plan_done / todo_delta / await_user_confirm
      / plan_execute_started
    - **图执行节点**：status / node_start / node_end
    - **模型 token / 思考 / 工具增量**：thinking / token / tool_delta
    - **工具调用**：tool_start / tool_result / file_output
    - **子 worker**：worker_spawned / worker_done
    - **HITL（人类参与）**：tool_permission_request / todo_update /
      ask_user_question
    - **终结**：done（含 reason="aborted" 取消变体）/ error
    """

    # plan 流
    PLAN_START: Final = "plan_start"
    PLAN_DONE: Final = "plan_done"
    TODO_DELTA: Final = "todo_delta"
    AWAIT_USER_CONFIRM: Final = "await_user_confirm"
    PLAN_EXECUTE_STARTED: Final = "plan_execute_started"

    # 图执行节点
    STATUS: Final = "status"
    NODE_START: Final = "node_start"
    NODE_END: Final = "node_end"

    # 模型流
    THINKING: Final = "thinking"
    TOKEN: Final = "token"
    TOOL_DELTA: Final = "tool_delta"
    # 模型回传的完整思考块（结构化，非展示用）。前端按 model_iteration_id 落库，
    # 下一轮重建历史时原样回挂进 additional_kwargs——不存就会让历史前缀漂移。
    THINKING_BLOCKS: Final = "thinking_blocks"
    # 插件绑定轮次里已外发、随后被 plugin_guard 驳回的那次迭代：前端按
    # model_iteration_id 删掉该迭代的 token / thinking 正文。仅请求声明
    # `retractable_text` 时发出；不声明的消费方（渠道 headless）仍走缓冲。
    TOKEN_RETRACT: Final = "token_retract"

    # 工具调用
    TOOL_START: Final = "tool_start"
    TOOL_RESULT: Final = "tool_result"
    FILE_OUTPUT: Final = "file_output"

    # 本轮实际使用到的技能名（#chip 显式技能 ∪ skill(load) 加载的技能）：
    # 在 done 之前 emit 一次，携带 names 列表。前端据此对每个技能调用
    # skill_db_record_usage 累加使用次数。旧前端查表 miss 可安全忽略。
    SKILLS_USED: Final = "skills_used"
    SKILL_RUNTIME_STATE: Final = "skill_runtime_state"

    # 子 worker
    WORKER_SPAWNED: Final = "worker_spawned"
    WORKER_DONE: Final = "worker_done"
    # 子代理阶段变化（phase=queued 带排队位置；phase=running 表示开始执行）。
    WORKER_STATE: Final = "worker_state"

    # 子代理过程实时外发（subagent 独立窗口）：spawned→done 之间,子图的
    # 思考/正文/工具事件经 delegate_stream 翻译为下列四类帧,每帧必带
    # worker_id,前端 streamSubagent.ts 据此写入对应隐藏子线程并驱动右侧
    # 标签页实时渲染。旧前端查表 miss 可安全忽略（向后兼容）。
    WORKER_THINKING: Final = "worker_thinking"
    WORKER_TOKEN: Final = "worker_token"
    WORKER_TOOL_START: Final = "worker_tool_start"
    WORKER_TOOL_RESULT: Final = "worker_tool_result"
    WORKER_COMPACT_STARTED: Final = "worker_compact_started"
    WORKER_COMPACT_DONE: Final = "worker_compact_done"
    WORKER_COMPACT_FAILED: Final = "worker_compact_failed"
    WORKER_CACHE_EPOCH: Final = "worker_cache_epoch"
    WORKER_USAGE: Final = "worker_usage"
    WORKER_TODO_UPDATE: Final = "worker_todo_update"
    WORKER_LLM_RETRY: Final = "worker_llm_retry"
    WORKER_RECOVERABLE_MODEL_FAILURE: Final = "worker_recoverable_model_failure"
    WORKER_MODEL_FAILOVER: Final = "worker_model_failover"
    WORKER_NETWORK_WAIT: Final = "worker_network_wait"
    WORKER_NETWORK_RESTORED: Final = "worker_network_restored"

    # 上下文用量（用量环）：每轮 LLM 调用后 emit 一次，携带 provider 真实 usage
    # 归一出的 context_tokens（优先 DAB 权威总量；否则按口径标记决定是否补缓存 /
    # reasoning，见 app.agent.context.tokens）与当前模型 context_window。
    # 另带 call_tokens（本次调用真实消耗，前端按窗口累加成「累计消耗」）；工具
    # 内部 vision 调用只带 call_tokens 不带 context_tokens（不占主对话窗口）。
    # 前端据此画 post 按钮旁的用量环。非流式增量，前端查表 miss 可安全忽略。
    USAGE: Final = "usage"
    CACHE_EPOCH: Final = "cache_epoch"

    # 历史压缩完成：sidecar 在 autocompact 成功后 emit 一次，携带
    # tokens_before / tokens_after / messages_compacted / summary_text /
    # attachments_text。前端据此 (a) 在聊天流插入「历史已压缩」标记，
    # (b) 把摘要写成 summary segment 持久化，使压缩跨轮生效（下轮以摘要
    # 为切点重建 history，不再全量重发被压缩的轮次）。旧前端查表 miss
    # 可安全忽略。
    COMPACT: Final = "compact"

    # HITL
    TOOL_PERMISSION_REQUEST: Final = "tool_permission_request"
    # 长期记忆合卡（Q-286）：组人数 / 领头变化、组内成员结算（payload 见 docs/events.md）。旧前端查表 miss 可忽略。
    TOOL_PERMISSION_GROUP: Final = "tool_permission_group"
    TOOL_PERMISSION_SETTLED: Final = "tool_permission_settled"
    TODO_UPDATE: Final = "todo_update"
    ASK_USER_QUESTION: Final = "ask_user_question"
    TASK_GRAPH_OP: Final = "task_graph_op"

    # Harness（Agent Complex 档）编排：start 产出任务说明书与 todos /
    # review 逐 todo 验收状态 / end 最终总结。Lite 路径从不发出这三类帧；
    # 旧前端查表 miss 可安全忽略（向后兼容）。
    HARNESS_PLAN: Final = "harness_plan"
    HARNESS_CHECKPOINT: Final = "harness_checkpoint"
    EXECUTOR_TODO_UPDATE: Final = "executor_todo_update"
    TODO_STATUS: Final = "todo_status"
    HARNESS_SUMMARY: Final = "harness_summary"

    # LLM 调用守护（问题 1B）：瞬时错误自动重试时每次重试 emit 一帧，携带
    # source / attempt / max_attempts / delay_seconds / error_type / message。
    # 前端渲染为「调用超时，自动重试中 (n/N)」轻量状态条目。旧前端查表 miss
    # 可安全忽略（向后兼容）。
    LLM_RETRY: Final = "llm_retry"
    RECOVERABLE_MODEL_FAILURE: Final = "recoverable_model_failure"
    # 主模型失败后静默切到兜底模型：每次切换一帧，携带 from_model / to_model /
    # reason / source / attempt / max_attempts。前端渲染为提示条并持久化。
    MODEL_FAILOVER: Final = "model_failover"
    # 本机断网进入轮询（started_at / poll_interval / max_wait_seconds）与恢复
    # （restored_at / waited_seconds）；断网期间不重试、不切模型。
    NETWORK_WAIT: Final = "network_wait"
    NETWORK_RESTORED: Final = "network_restored"
    # 写到输出上限、自动续写用满仍没写完（P-040c）：本轮回答照常收尾，前端在回答末尾加一行灰字
    # 提示段（回复「继续」接着写），不算错误。只在主对话发，无字段。旧前端查表 miss 可安全忽略。
    OUTPUT_LIMIT_REACHED: Final = "output_limit_reached"

    # 本地 MCP 工具调用（payload 见 docs/events.md）；progress 预留，P1 不发。旧前端查表 miss 可忽略。
    MCP_TOOL_STARTED: Final = "mcp_tool_started"
    MCP_TOOL_FINISHED: Final = "mcp_tool_finished"
    MCP_TOOL_PROGRESS: Final = "mcp_tool_progress"
    # 等待中的 MCP 确认卡因同服务器另一张卡的放行生效而自动放行（带 approval_id）。旧前端查表 miss 可忽略。
    MCP_APPROVAL_RELEASED: Final = "mcp_approval_released"

    # 工作区规则（AGENTS.md 链）本轮读取失败、已按未配置继续：每条失败一帧，
    # 携带 reason（file_too_large / chain_too_large / target_invalid / unsafe_path /
    # host_rejected / invalid_snapshot / unavailable）与 detail。旧前端查表 miss 可忽略。
    PROJECT_INSTRUCTIONS_SKIPPED: Final = "project_instructions_skipped"

    # 本轮用户消息实际发给模型的全文（model_content）与 definition_state：在流的
    # 最前面发一帧，前端写进该用户段的 metadata，下一轮按原样回放。续跑请求没有
    # 用户消息，不发。旧前端查表 miss 可忽略。
    USER_MESSAGE_DEFINITION: Final = "user_message_definition"
    # 工具结果末尾追加了 `<definition-reminder>`（轮内激活的技能等）：携带
    # call_id / reminder / definition_state，前端存进该工具段 metadata，不显示，
    # 下一轮随历史交回并拼回结果末尾。旧前端查表 miss 可忽略（下一轮 head 补发）。
    TOOL_RESULT_REMINDER: Final = "tool_result_reminder"
    # DAB 拒收某个技能结果、sidecar 已换成占位文本重发（call_ids / model_content）：前端把这些
    # 工具段的 metadata.modelContent 改成占位文本，下一轮回放不再带被拒的原文。旧前端查表 miss 可忽略。
    SKILL_RESULT_WITHHELD: Final = "skill_result_withheld"
    # 主对话运行中插话已注入（steer_id / content / model_content / definition_state）：前端把对应排队项
    # 写成独立用户段、后续回答换新 turn；done 帧的 unconsumed_steer_ids 是没被看到的插话。
    USER_STEER_APPLIED: Final = "user_steer_applied"
    # 后台子代理结论 / 提问在轮中注入（结构见 protocol/agent-v1/midround-delivery.schema.json）：
    # 前端写成系统轮用户段、后续回答换新 turn。值须与生成的 MidRoundDeliveryEvent 一致（test_sse 锁定）。
    MIDROUND_DELIVERY_APPLIED: Final = "midround_delivery_applied"

    # 上下文压缩生命周期（问题 2 可观测化）：COMPACT（成功完成，见上）之外，
    # 压缩开始 / 失败也各 emit 一帧，前端把压缩渲染成与思考/工具同级的任务
    # 卡片（进行中 → 完成/失败三态）。旧前端查表 miss 可安全忽略。
    COMPACT_STARTED: Final = "compact_started"
    COMPACT_FAILED: Final = "compact_failed"
    # 后台（非阻断）压缩：任务启动 / 轮内换入 / 丢弃（非阻断式上下文压缩设计 §5.3）。
    COMPACT_BACKGROUND_STARTED: Final = "compact_background_started"
    COMPACT_APPLIED: Final = "compact_applied"
    COMPACT_DISCARDED: Final = "compact_discarded"

    # 保活心跳（长任务贯通 P0-B）：图静默期（模型长思考 / 工具长执行，无任何
    # 事件）每隔心跳间隔补发一帧，刷新宿主 / 前端的空闲计时并维持 loading。非
    # 业务事件，前端 streamHandlers 查表 miss 即安全忽略。
    PING: Final = "ping"

    # AgentBackend 权威配额结果；Sidecar 只经 schema 校验后中继，Host 消费并
    # 从前端事件流剥离。
    QUOTA_SETTLEMENT: Final = "quota_settlement"
    # 企业元额度快照（DAB done.quota / response.quota）；Host 原样转发给前端。
    ENTERPRISE_QUOTA: Final = "enterprise_quota"
    # 计费未落账（DAB USAGE_ACCOUNTING_UNAVAILABLE 代替 done 收尾）：回答完整、用量待
    # 后台补投。字段：code / settlement_event_uuid / attempt_id / request_id。前端标记
    # "结算确认中"并异步确认，不阻塞下一轮；Host 原样转发。
    USAGE_ACCOUNTING_PENDING: Final = "usage_accounting_pending"
    # 企业 Skill 不可用、本轮已跳过（DAB `skill_skipped` / `skills_skipped`）。字段：
    # skill_uuid / version_uuid / tool_use_id / code / reason / availability_revision。
    # 每条被跳过的结果一帧，前端刷新目录并按 skill_uuid 去重提示；旧前端查表 miss 忽略。
    SKILL_SKIPPED: Final = "skill_skipped"

    # 终结
    DONE: Final = "done"
    ERROR: Final = "error"


# `done` 帧的可选 reason 字段值。
REASON_ABORTED: Final = "aborted"

# `status` 帧的 text 只下发 i18n 引用（`@i18n:<key>[:<arg>...]`），由前端按当前语言
# 翻译；sidecar 不知道 UI 语言，直接发中文会让非中文界面显示中文。前端解析见
# `src/components/Chat/chatCards/StatusIndicator.tsx`，两端前缀必须一致。
STATUS_I18N_PREFIX: Final = "@i18n:"
# key 与位置参数之间的分隔符，与前端 `streamStatus.ts` 的 STATUS_I18N_ARG_SEPARATOR 一致。
STATUS_I18N_ARG_SEPARATOR: Final = ":"
STATUS_TEXT_THINKING: Final = f"{STATUS_I18N_PREFIX}status.thinking"
STATUS_TEXT_RUNNING_TOOLS: Final = f"{STATUS_I18N_PREFIX}status.runningTools"
STATUS_TEXT_PLANNING_TASK: Final = f"{STATUS_I18N_PREFIX}status.planningTask"
STATUS_TEXT_REVIEWING_TASK: Final = f"{STATUS_I18N_PREFIX}status.reviewingTask"
STATUS_TEXT_SUMMARIZING: Final = f"{STATUS_I18N_PREFIX}status.summarizing"


def sse_frame(event: str, **fields: Any) -> str:
    """序列化为单条 SSE 数据帧。

    - 字段顺序保证 `type` 在最前（旧 stream_routes 依赖的字节序），其它字段按
      调用方传参顺序追加。
    - `ensure_ascii=False`：中文 / emoji 等非 ASCII 字符以原文输出，与桌面端
      解析期望一致（与 P7-6 拆分前一致）。
    - 调用方**不**需要再手拼 `data: ` / `\\n\\n`，避免出现转义不一致或漏 `\\n\\n`
      把多帧粘成一帧的事故。
    """
    payload = {"type": event, **fields}
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
