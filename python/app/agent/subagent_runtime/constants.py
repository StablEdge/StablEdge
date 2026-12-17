"""子代理交付方式与调研报告的常量（方案 §2.1、§3）。"""

from __future__ import annotations

#: 交付方式：结论直接作为工具结果回到主 Agent（受 12k 上限）。
DELIVER_INLINE = "inline"
#: 交付方式：子代理写一份 Markdown 报告，工具结果只带位置、摘要和目录。
DELIVER_DOCUMENT = "document"

#: 模型档位（方案 §2.6，5d）：预设默认档位写在 ``SubAgentSpec.tier``，主 Agent 用 ``tier`` 入参单次覆盖。
TIER_FAST = "fast"
TIER_STANDARD = "standard"
TIER_DEEP = "deep"
TIERS = (TIER_FAST, TIER_STANDARD, TIER_DEEP)

WRITE_REPORT_TOOL_NAME = "write_report"
REPORT_MODE_APPEND = "append"
REPORT_MODE_REPLACE = "replace"

#: 写报告的宿主路由；路径由宿主按对话与 worker 计算。
SUBAGENT_REPORT_WRITE_ROUTE = "/secure/subagent-report/write"
SUBAGENT_REPORT_WRITE_TIMEOUT_SECONDS = 30.0
#: 续跑失败、上一轮本来没有报告时删掉这一轮写出的残留。
SUBAGENT_REPORT_DELETE_ROUTE = "/secure/subagent-report/delete"
#: 主 Agent 把本对话的报告存入项目（``subagent_tool action=save_report``）。
SUBAGENT_REPORT_SAVE_ROUTE = "/secure/subagent-report/save"

#: 产物卡片来源，与宿主 ``agent_output::constants::SOURCE_SUBAGENT_REPORT`` 一致。
ARTIFACT_SOURCE_SUBAGENT_REPORT = "subagent_report"
#: 报告卡片幂等键前缀：同一 run 重复登记只留一条。
REPORT_ARTIFACT_IDEMPOTENCY_PREFIX = "subagent-report"
REPORT_ARTIFACT_DESCRIPTION_CHARS = 200

#: 回给主 Agent 的文档结果：摘要、目录与整体长度上限（字符）。
DOCUMENT_SUMMARY_MAX_CHARS = 1000
DOCUMENT_TITLE_MAX_CHARS = 80
DOCUMENT_OUTLINE_MAX_ITEMS = 20
DOCUMENT_OUTLINE_HEADING_MAX_CHARS = 60
#: 目录只收这几级标题；超过条数上限时先丢最深一级。
DOCUMENT_OUTLINE_MAX_LEVEL = 3
DOCUMENT_RESULT_MAX_CHARS = 2500

#: 子代理没写报告就结束时，结果里的标记字段。
REPORT_MISSING_FLAG = "report_missing"
#: 主 Agent 按目录读报告的提示，随文档结果一起返回。
DOCUMENT_READ_HINT = (
    "For details, read section by section from the outline with "
    'text_file(action="read", path=report_path, offset=line_start-1, limit=...)'
)

# ---- 插话、主子对话与用户对话（方案 §2.2、§2.3、§2.5、§4） ----

#: ``worker_state.phase`` 取值（跨进程契约，前端 ``streamWorkers.ts`` 同名常量）。
#: queued 由沙箱排队外发（``delegate_worktree``）；共享的 ``status`` 字段不扩。
PHASE_RUNNING = "running"
PHASE_WAITING = "waiting"
PHASE_IDLE = "idle"
#: 非 git 项目建分支前拍影子仓库快照（5e）：卡片先出现、显示「正在拍快照」，完成后转 running。
PHASE_SNAPSHOTTING = "snapshotting"

#: 插话与续聊正文的长度上限（字符）；超出直接拒绝，不静默截断。
SUBAGENT_MESSAGE_MAX_CHARS = 8000

ASK_MAIN_TOOL_NAME = "ask_main"
#: 等主 Agent 回答的时限，与 ``ask_user`` 的 120 秒一致。
ASK_MAIN_TIMEOUT_SECONDS = 120
#: 每个子代理每次任务最多提问次数（方案 §2.5「防止来回打转」）。
ASK_MAIN_MAX_PER_RUN = 5
ASK_MAIN_MAX_OPTIONS = 6
#: 主 Agent 把提问转给用户前用 ``reply(hold=true)`` 延长等待（5e，可选）：从延长时起最多再等这么久。
ASK_MAIN_HOLD_SECONDS = 10 * 60

#: 空闲实例在 sidecar 里保留多久（与宿主实例租约 ``DEFAULT_LEASE_MS`` 一致，2 小时）。
IDLE_INSTANCE_TTL_SECONDS = 2 * 60 * 60
#: 空闲实例的定时清扫间隔（有空闲实例时才在跑）。
IDLE_INSTANCE_SWEEP_SECONDS = 10 * 60
#: 空闲实例落库（5e）：宿主路由、超时与单个实例压缩后的 payload 上限（与宿主 ``MAX_IDLE_PAYLOAD_BYTES`` 一致）。
#: 报告全文不进 payload（宿主 get 时从报告文件读回），对话记忆 zlib 压缩后 base64 存。
SUBAGENT_IDLE_ROUTE = "/secure/subagent-idle"
SUBAGENT_IDLE_TIMEOUT_SECONDS = 15.0
SUBAGENT_IDLE_PAYLOAD_MAX_BYTES = 8 * 1024 * 1024
SUBAGENT_IDLE_CODEC = "zlib+base64"

#: 用户直接对话同步给主 Agent 时，每个子代理最新结论的截断长度。
USER_DIALOG_ANSWER_CHARS = 600

# 结果与错误码（docs/error-codes.md §9 子代理对话）。
OUTCOME_DELIVERED = "delivered"
OUTCOME_ANSWERED = "answered"
#: 回答到达时子代理已不在等（超时后按假设继续了），改作插话送进收件箱。
OUTCOME_ANSWER_AS_STEER = "answer_as_steer"
#: 在空闲实例上续跑了一轮（主 Agent 的 message / 用户在标签页里续聊）。
OUTCOME_RESUMED = "resumed"
#: 主 Agent 用 ``reply(hold=true)`` 延长了等待（准备先问用户）。
OUTCOME_HELD = "held"
ERR_NOT_RUNNING = "not_running"
ERR_NOT_STEERABLE = "not_steerable"
ERR_NOT_IDLE = "not_idle"
ERR_NOT_WAITING = "not_waiting"
ERR_DIALOG_DISABLED = "dialog_disabled"
ERR_NOT_INTERACTIVE = "not_interactive"
ERR_INSTANCE_UNAVAILABLE = "instance_unavailable"
ERR_MESSAGE_REQUIRED = "message_required"
ERR_MESSAGE_TOO_LONG = "message_too_long"
ERR_WORKER_REQUIRED = "worker_id_required"
#: operator 续跑时宿主实例锁拿不到（被占用或存储异常）。
ERR_INSTANCE_BUSY = "instance_busy_or_unavailable"

# 单项覆盖与档位的组合约束（方案 §3.1）。
ERR_TIER_INHERIT_CONTEXT = "tier_inherit_context"
ERR_DELIVER_INHERIT_CONTEXT = "deliver_inherit_context"
ERR_INTERACTIVE_UNATTENDED = "interactive_unattended"
ERR_OVERRIDE_RUN_ONLY = "override_run_only"
