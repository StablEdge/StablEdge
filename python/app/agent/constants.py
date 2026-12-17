"""Agent 域常量 — harness(Agent Complex 档)编排参数的单一来源。

契约背景见 ``docs/mode/会话模式与自动化任务边界.md`` §4 与
``docs/mode/Agent-Harness架构设计.md``:UI 三档 Chat / Agent Lite /
Agent Complex 映射到双维度 ``mode × harness``,本文件只承载 harness
编排维度的零魔法值常量(强制性要求 §1.2:字面量必须提取为具名常量,
声明在独立文件)。
"""

from __future__ import annotations

# 自定义事件名的真源已搬到 ``app.agent.eventbus.names``（去 LangGraph 阶段2）；这里只是旧位置转导出，0.4.7 删。
from app.agent.eventbus.names import CUSTOM_EVENT_CACHE_EPOCH as CUSTOM_EVENT_CACHE_EPOCH
from app.agent.eventbus.names import CUSTOM_EVENT_EXECUTOR_TODO_UPDATE as CUSTOM_EVENT_EXECUTOR_TODO_UPDATE
from app.agent.eventbus.names import CUSTOM_EVENT_HARNESS_CHECKPOINT as CUSTOM_EVENT_HARNESS_CHECKPOINT
from app.agent.eventbus.names import CUSTOM_EVENT_HARNESS_PLAN as CUSTOM_EVENT_HARNESS_PLAN
from app.agent.eventbus.names import CUSTOM_EVENT_HARNESS_SUMMARY as CUSTOM_EVENT_HARNESS_SUMMARY
from app.agent.eventbus.names import CUSTOM_EVENT_LLM_RETRY as CUSTOM_EVENT_LLM_RETRY
from app.agent.eventbus.names import CUSTOM_EVENT_RECOVERABLE_MODEL_FAILURE as CUSTOM_EVENT_RECOVERABLE_MODEL_FAILURE
from app.agent.eventbus.names import CUSTOM_EVENT_SKILL_RUNTIME_STATE as CUSTOM_EVENT_SKILL_RUNTIME_STATE
from app.agent.eventbus.names import CUSTOM_EVENT_TASK_GRAPH_OP as CUSTOM_EVENT_TASK_GRAPH_OP
from app.agent.eventbus.names import CUSTOM_EVENT_TODO_STATUS as CUSTOM_EVENT_TODO_STATUS
from app.agent.eventbus.names import CUSTOM_EVENT_TOOL_RESULT_REMINDER as CUSTOM_EVENT_TOOL_RESULT_REMINDER
from app.agent.eventbus.names import CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT as CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT
from app.agent.eventbus.names import CUSTOM_EVENT_WORKER_STATE as CUSTOM_EVENT_WORKER_STATE
from app.agent.eventbus.names import CUSTOM_EVENT_WORKER_THINKING as CUSTOM_EVENT_WORKER_THINKING
from app.agent.eventbus.names import CUSTOM_EVENT_WORKER_TOKEN as CUSTOM_EVENT_WORKER_TOKEN
from app.agent.eventbus.names import CUSTOM_EVENT_WORKER_TOOL_RESULT as CUSTOM_EVENT_WORKER_TOOL_RESULT
from app.agent.eventbus.names import CUSTOM_EVENT_WORKER_TOOL_START as CUSTOM_EVENT_WORKER_TOOL_START
from app.agent.services.project_instruction_delivery import escape_rule_tags
from app.agent.tool_errors import describe_tool_error

# ---- start 节点 ----
# start 自拼规划上下文取最近几条历史(沿 router/generate_plan 的尾窗风格)。
HARNESS_START_HISTORY_TAIL = 5
# Complex 只承接至少三个独立 L1 阶段的任务；更小的任务自动回落 Lite。
HARNESS_MIN_PLAN_TODOS = 3
# planner 输入上下文护栏:harness_start 取最近 HARNESS_START_HISTORY_TAIL 条
# 历史做规划输入。Complex 是 thread sticky 偏好档,第二轮历史里常带上一轮大
# 产物(文件正文 / 工具结果 / 长总结),裸传会把 planner payload 撑大、把
# model-hub 打成 502(根因见 docs/archive/review-logs/2026-06/2026-06-15-...md)。故对每条
# 消息按 MSG 上限截断、整体不超过 CONTEXT 上限,让规划器输入与 thread 体量
# 解耦——规划只需"用户当前要做什么 + 少量近况",不需要历史全文。
HARNESS_PLANNER_MSG_MAX_CHARS = 2000
HARNESS_PLANNER_CONTEXT_MAX_CHARS = 6000
# 截断标记(planner 上下文;保留可见标记便于调试定位被截断位置)。
HARNESS_PLANNER_TRUNCATION_SUFFIX = "…[planner context truncated]"

# ---- review 节点 ----
# 同一 todo 连续 fail 的重试上限;超限强制 pass(forced_pass)防死循环。
MAX_REVIEW_RETRIES = 2
# review 判定取值(JSON verdict 字段)。
REVIEW_VERDICT_PASS = "pass"
REVIEW_VERDICT_FAIL = "fail"
# 辅助节点(start/review/end)单次 LLM 调用超时秒数(落地标准 §9.3:
# 外部交互必须带超时与取消;辅助节点故障不得阻塞主任务)。900s 对齐
# model-hub→上游的 15 分钟 silent-think 预算,避免长思考被外层先杀。
HARNESS_AUX_LLM_TIMEOUT_SECONDS = 900


# ---- todo_status 事件的 status 取值(plan todos 状态机子集) ----
HARNESS_STATE_SCHEMA_VERSION = 2
TODO_STATUS_PENDING = "pending"
TODO_STATUS_IN_PROGRESS = "in_progress"
TODO_STATUS_AWAITING_REVIEW = "awaiting_review"
TODO_STATUS_REVISION_REQUIRED = "revision_required"
TODO_STATUS_COMPLETED = "completed"
TODO_STATUS_COMPLETED_UNVERIFIED = "completed_unverified"
TODO_ACTIVE_STATUSES = frozenset(
    {
        TODO_STATUS_IN_PROGRESS,
        TODO_STATUS_REVISION_REQUIRED,
    }
)
REVIEW_DEGRADED_REVIEWER_ERROR = "reviewer_error"
REVIEW_DEGRADED_UNPARSEABLE = "unparseable_verdict"
REVIEW_DEGRADED_RETRY_EXHAUSTED = "retry_exhausted"

# ---- LLM 调用守护(瞬时错误自动重试,问题1B) ----
# 退避序列即重试预算:首次调用失败后最多重试 len(...) 次,间隔逐级放大,
# 给上游网关/Provider 留恢复窗口。总等待 40s,远小于单次 15 分钟超时预算。
# 注:退避值是"失败后到下一次重试之间的等待秒数",**不是**单次尝试超时
# (单次预算见 HARNESS_AUX_LLM_TIMEOUT_SECONDS / 主回答各自的 timeout)。
LLM_RETRY_BACKOFF_SECONDS: tuple[float, ...] = (2.0, 8.0, 30.0)
# harness 辅助节点(start/review/end)的**独立**重试预算,与主回答解耦。
# 空元组 = 0 次重试,瞬时失败立即快失败降级。依据(2026-06-15 复盘):规划器
# 502 实测是 0.8s 复现的**确定性失败**(超大 payload 被 model-hub 拒),用主
# 回答的 (2,8,30) 退避重发只是白等约 40s 后照样降级,还把辅助失败渲染成主
# 回答式"重试 3 次"。辅助节点失败本就有"降级 Lite / 跳过总结"兜底,不需要、
# 也不应为确定性失败走可见退避;真正治本是入口裁决 + planner 上下文收敛。
HARNESS_AUX_RETRY_BACKOFF_SECONDS: tuple[float, ...] = ()
# 瞬时错误特征(小写子串匹配,对 type(exc).__name__ + str(exc) 生效)。
# 依据 dev 实测错误形态:httpx 传输层异常、DAB SSE error 帧文本
# ("Backend LLM error: ...timeout...")、model-hub 502/504 网关错误
# (PROVIDER_CALL_FAILED / timeout_error / upstream_disconnect)。
# 4xx/鉴权/上下文超限等非瞬时错误不在列,不重试。
RETRYABLE_ERROR_MARKERS: tuple[str, ...] = (
    "timeout",
    "timed out",
    "provider_call_failed",
    "upstream_disconnect",
    # 网关级通用失败文案（dev 实测：DAB error 帧只给了 "upstream request failed"
    # 这一句人话、没带 §2.1.2 约定的稳定标记）。它与 upstream_disconnect /
    # provider_call_failed 同族，且实测是流已 200 开始、41s 后才失败——确定性
    # 拒绝（鉴权 / payload / 上下文超限）会立刻失败而不是答到一半，故按瞬时处理:
    # 白等一轮退避的代价远小于丢掉整轮已完成的工作。
    "upstream request failed",
    # 流式 tool_call args 在 done 前被截断（Claude 巨型 file_create 实测）：
    # sidecar proxy/stream.py 在 done 边界校验后抛出，属链路截断、可重试。
    "incomplete_tool_call",
    "remoteprotocolerror",
    "peer closed connection",
    "connection reset",
    "connecterror",
    "bad gateway",
    "http 502",
    "http 503",
    "http 504",
    "service unavailable",
)

# ---- 输出截断自动纠偏（Claude tool_use 静默中断修复 P1） ----
# 两类截断标记触发"分块纠偏"而非普通重试：
# - max_tokens_truncated：DAB 对 stop_reason=max_tokens 发出的结构化错误。
#   输出上限截断**非瞬时**——原样重发大概率再次截断，故不在
#   RETRYABLE_ERROR_MARKERS 中；唯一有效手段是改变行为（骨架 + 分块补全）。
# - incomplete_tool_call：sidecar done 边界校验抛出的可重试错误；普通重试
#   耗尽仍残缺时（每次都在同一位置截断），同样升级到分块纠偏。
TRUNCATION_REPAIR_MARKERS: tuple[str, ...] = (
    "max_tokens_truncated",
    "incomplete_tool_call",
)
# 同一轮 agent 调用内注入纠偏消息后的重试上限；超限原样抛出（stream_routes
# error 帧兜底可见），防止"截断→纠偏→再截断"死循环。
MAX_TOOL_CALL_REPAIR_ATTEMPTS = 2
# 连续这么多次截断在同一工具、同一 args 长度时，判定为可复现截断：停止原样重发；
# 纠偏后仍断在同一处则不再继续纠偏（2026-10-26 实测同一处断 27 次、空转近 9 分钟）。
IDENTICAL_TRUNCATION_STOP_AFTER = 2
# 连续这么多次工具调用参数为空或缺必需字段（不论哪个工具）：模型在反复吐空参数，原样重发没有意义
# （2026-11-13 兜底模型重试后 text_file({}) 换成 terminal({})，签名不同、没被上一条拦住）。
MISSING_ARGS_STOP_AFTER = 2
# 工具参数短于这个长度的截断不可能是"输出过长"，注入分块纠偏只会把模型带去写骨架文件
# （2026-10-26 实测 366 字符的删除调用被纠偏成骨架 + 分块），直接按失败抛出。
CHUNKED_WRITE_REPAIR_MIN_ARGS_CHARS = 4096
# 注入的内部纠偏消息（HumanMessage，仅存在于本轮 LLM 请求，不落入会话历史）。
# 与 prompts/file_rules.py 的「超大文件分段写入规则」同口径。
CHUNKED_WRITE_REPAIR_PROMPT = (
    "[System correction] Your last reply was truncated because the output was too long "
    "(the tool call arguments were incomplete) and has been discarded. Redo it in chunks:\n"
    "1. Do not write the whole content in one text_file(action='create'); write only the file skeleton first "
    "(overall structure plus placeholder comments for each block).\n"
    "2. Then fill in the blocks with several text_file(action='modify') calls, replacing one placeholder block per call; "
    "keep each output to a size you can reliably finish.\n"
    "3. Split any other overlong output into multiple steps the same way. Start over now "
    "and do not explain this message to the user."
)

# ---- 写到输出上限时自动续写（P-040c，维护者 12-15 定；事件名见 eventbus/names.py） ----
# 只在请求带 `max_tokens_stop=done`、done 帧回 `stop_reason=max_tokens` 时生效；老后端仍走上面的截断纠偏。
# ① 正文写到一半：把已写的正文作为 assistant 消息、追加续写提示后再发，结果合成同一条回复。
#    首发之外最多续写这么多次；用满不判失败，按正常完成收尾并在回答末尾提示用户回复「继续」。
MAX_OUTPUT_CONTINUATIONS = 4
# ③ 还在思考就撞上限（没有正文也没有工具调用）：降一档思考强度重发这一步，最多降这么多次。
MAX_THINKING_DOWNGRADES = 2
# 续写提示（HumanMessage，只在本轮续写请求里，不进会话历史）。中性写法，不依赖协议预填。
CONTINUE_OUTPUT_PROMPT = (
    "[System notice] Your previous reply was cut off by the output length limit. "
    "Continue exactly from where it stopped: do not repeat any text already written, "
    "do not add a preamble or summary, and do not mention this notice."
)
# 续写 / 降档重发时的状态条文案（`output_limit_status` 帧 payload 为 `{"text": "@i18n:..."}`）。
OUTPUT_LIMIT_CONTINUING_STATUS_KEY = "status.llmContinuation"
# 降档重发的状态文案（`status.llmThinkingDowngrade:<第几次>:<上限>`）。
OUTPUT_LIMIT_DOWNGRADE_STATUS_KEY = "status.llmThinkingDowngrade"

# ---- 子代理过程实时外发(delegate_stream → stream_routes → 前端；事件名见 eventbus/names.py) ----
# 子代理所处阶段（``worker_state.phase``）：目前只有 `queued`（等沙箱槽位）与 `running`（拿到槽位开始干活）。
WORKER_PHASE_QUEUED = "queued"
WORKER_PHASE_RUNNING = "running"
# 工具结果 dict 里标记"确实调用了工具"的键；缺省视为未执行。
TOOL_RESULT_INVOKED_KEY = "invoked"
# llm_retry 事件 source 取值:标记哪类 LLM 调用在重试(前端文案分流用)。
RETRY_SOURCE_AGENT = "agent"
RETRY_SOURCE_COMPACT = "compact"
RETRY_SOURCE_HARNESS = "harness"


def tool_error_message(tool_name: str, error: object) -> str:
    """工具抛异常时的回执文案——``tool_node`` 与两条事件流的唯一产出口。

    工具抛异常时只发 ``tool_error``、**不**发 ``tool_end``;漏接它,失败回执就不外发、不落库,
    下一轮重建历史时变成 ``[无结果]``,还会让历史前缀与运行态不一致、触发 prompt cache 重建。
    """
    return tool_error_text(tool_name, describe_tool_error(error))


def tool_error_text(tool_name: str, description: str) -> str:
    """同上，入参是已经 ``describe_tool_error`` 过的说明（总线 ``tool_error`` 事件的 ``data.message``）。"""
    return escape_rule_tags(f"Error running {tool_name}: {description}")
