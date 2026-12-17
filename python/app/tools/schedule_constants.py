"""对话定时工具（S1）的常量：工具名、注册开关、宿主镜像值、词表、错误码与 proxy 方法名。

宿主真相源在 `src-tauri/src/task_sched/thread/{constants,vocab,codes}.rs`，这里的镜像值必须与之一致
（锁值测试 `test_schedule_constants_parity.py` 逐项读 Rust 源码对拍）。叶子模块：只放常量，
确认门、工具、提示词与无人值守策略都从这里取，免得互相 import。
"""

from __future__ import annotations

from typing import Literal

# ---- 工具名 ----
SCHEDULE_CREATE_TOOL_NAME = "schedule_create"
SCHEDULE_LIST_TOOL_NAME = "schedule_list"
SCHEDULE_DELETE_TOOL_NAME = "schedule_delete"
SCHEDULE_TOOL_NAMES: frozenset[str] = frozenset(
    {SCHEDULE_CREATE_TOOL_NAME, SCHEDULE_LIST_TOOL_NAME, SCHEDULE_DELETE_TOOL_NAME}
)

#: 注册开关（方案 §11）：宿主投递器、sidecar 与前端确认卡都已合入，0.4.5 起默认开启。
#: 开启时三个工具只挂在主图上（子代理不挂），Chat 模式不提供；系统提示里同步出现 sleep / schedule
#: 分工说明。关闭时三个工具不进主图，分工说明也不出现。
SCHEDULE_TOOLS_ENABLED = True


def schedule_tools_enabled() -> bool:
    """调用时读开关（测试 monkeypatch 模块属性即可生效）。"""
    return SCHEDULE_TOOLS_ENABLED


# ---- 宿主 `task_sched/thread/constants.rs` 镜像 ----
THREAD_SCHEDULE_MAX_PER_THREAD = 10
THREAD_SCHEDULE_MAX_PER_USER = 50
THREAD_SCHEDULE_ONCE_MAX_AHEAD_YEARS = 15
THREAD_SCHEDULE_MIN_INTERVAL_MINUTES = 1
THREAD_SCHEDULE_HIGH_FREQUENCY_WARN_MINUTES = 15
THREAD_SCHEDULE_MISSED_MAX_AGE_DAYS = 7
THREAD_SCHEDULE_PROMPT_MAX_CHARS = 2000
THREAD_SCHEDULE_TITLE_MAX_CHARS = 40
THREAD_SCHEDULE_NEXT_RUNS_COUNT = 3
THREAD_SCHEDULE_YEARS_HINT_MIN_YEARS = 1

# ---- 宿主 `task_sched/thread/vocab.rs` 镜像 ----
TARGET_ORIGIN_THREAD = "origin_thread"
TARGET_NEW_THREAD = "new_thread"
TARGETS: tuple[str, ...] = (TARGET_ORIGIN_THREAD, TARGET_NEW_THREAD)
TargetName = Literal["origin_thread", "new_thread"]

#: 与 `unattended_policy.UNATTENDED_PROFILE_*` 同值（宿主落库的就是这三档原值）。
PROFILE_READ_ONLY = "read-only"
PROFILE_WORKSPACE_WRITE = "workspace-write"
PROFILE_FULL = "full"
PROFILES: tuple[str, ...] = (PROFILE_READ_ONLY, PROFILE_WORKSPACE_WRITE, PROFILE_FULL)
ProfileName = Literal["read-only", "workspace-write", "full"]
#: 模型没建议权限档时确认卡的默认档（用户 11-11 定：只读档）。
PROFILE_DEFAULT = PROFILE_READ_ONLY

LIST_SCOPE_THREAD = "thread"
LIST_SCOPE_ALL = "all"
ListScope = Literal["thread", "all"]

RULE_KIND_ONCE = "once"

#: `when` 的八种形态（宿主 `ScheduleWhen` 的 serde 外部标签，snake_case）。
WHEN_IN_MINUTES = "in_minutes"
WHEN_AT = "at"
WHEN_EVERY_MINUTES = "every_minutes"
WHEN_HOURLY = "hourly"
WHEN_DAILY = "daily"
WHEN_WEEKLY = "weekly"
WHEN_MONTHLY = "monthly"
WHEN_YEARLY = "yearly"
WHEN_KINDS: tuple[str, ...] = (
    WHEN_IN_MINUTES,
    WHEN_AT,
    WHEN_EVERY_MINUTES,
    WHEN_HOURLY,
    WHEN_DAILY,
    WHEN_WEEKLY,
    WHEN_MONTHLY,
    WHEN_YEARLY,
)

# ---- 宿主 `task_sched/thread/codes.rs` 镜像（`UNATTENDED_HARD_EXCEPTION_BLOCKED` 由 S2 定义在
# `unattended_policy`，不在这里重复） ----
SCHEDULE_RULE_INVALID = "SCHEDULE_RULE_INVALID"
SCHEDULE_IN_PAST = "SCHEDULE_IN_PAST"
SCHEDULE_TOO_FAR = "SCHEDULE_TOO_FAR"
SCHEDULE_INTERVAL_TOO_SHORT = "SCHEDULE_INTERVAL_TOO_SHORT"
SCHEDULE_LIMIT_THREAD = "SCHEDULE_LIMIT_THREAD"
SCHEDULE_LIMIT_USER = "SCHEDULE_LIMIT_USER"
SCHEDULE_NOT_FOUND = "SCHEDULE_NOT_FOUND"
SCHEDULE_DECLINED = "SCHEDULE_DECLINED"
SCHEDULE_UNATTENDED_FORBIDDEN = "SCHEDULE_UNATTENDED_FORBIDDEN"
SCHEDULE_ARGUMENT_INVALID = "SCHEDULE_ARGUMENT_INVALID"
SCHEDULE_STORE_FAILED = "SCHEDULE_STORE_FAILED"
SCHEDULE_SCOPE_DENIED = "SCHEDULE_SCOPE_DENIED"
THREAD_SCHEDULE_RUN_TIMEOUT = "THREAD_SCHEDULE_RUN_TIMEOUT"
THREAD_SCHEDULE_RUN_INTERRUPTED = "THREAD_SCHEDULE_RUN_INTERRUPTED"
THREAD_SCHEDULE_TARGET_MISSING = "THREAD_SCHEDULE_TARGET_MISSING"
THREAD_SCHEDULE_RUN_NOT_CLAIMED = "THREAD_SCHEDULE_RUN_NOT_CLAIMED"
THREAD_SCHEDULE_RUN_TRANSITION_INVALID = "THREAD_SCHEDULE_RUN_TRANSITION_INVALID"
HOST_SCHEDULE_ERROR_CODES: tuple[str, ...] = (
    SCHEDULE_RULE_INVALID,
    SCHEDULE_IN_PAST,
    SCHEDULE_TOO_FAR,
    SCHEDULE_INTERVAL_TOO_SHORT,
    SCHEDULE_LIMIT_THREAD,
    SCHEDULE_LIMIT_USER,
    SCHEDULE_NOT_FOUND,
    SCHEDULE_DECLINED,
    SCHEDULE_UNATTENDED_FORBIDDEN,
    SCHEDULE_ARGUMENT_INVALID,
    SCHEDULE_STORE_FAILED,
    SCHEDULE_SCOPE_DENIED,
    THREAD_SCHEDULE_RUN_TIMEOUT,
    THREAD_SCHEDULE_RUN_INTERRUPTED,
    THREAD_SCHEDULE_TARGET_MISSING,
    THREAD_SCHEDULE_RUN_NOT_CLAIMED,
    THREAD_SCHEDULE_RUN_TRANSITION_INVALID,
)

#: sidecar 自己产生的码（宿主没有）：网关不可达 / proxy 缺方法 / 宿主回了看不懂的响应。
SCHEDULE_GATEWAY_FAILED = "SCHEDULE_GATEWAY_FAILED"

# ---- `RustSecurityProxy` 方法名（`security_proxy/schedule.py`） ----
PROXY_PREVIEW = "schedule_preview"
PROXY_CREATE = "schedule_create"
PROXY_LIST = "schedule_list"
PROXY_DELETE = "schedule_delete"

# ---- 确认卡 ----
#: 确认事件的 `kind`：前端据此渲染定时确认卡（F1），否则退回通用确认卡。
SCHEDULE_APPROVAL_KIND = "schedule_create"
#: 卡片元数据结构版本；字段有不兼容变化时加一。
SCHEDULE_CARD_VERSION = 1
#: 确认门批准后写进工具 metadata 的键：用户批准的参数指纹与卡上最终选定的去处 / 权限档。
SCHEDULE_CONFIRMATION_METADATA_KEY = "schedule_create_confirmation"
#: 卡上允许用户改的参数（审批 `edits` 白名单，见 `approval_edits`）。
SCHEDULE_EDIT_PROFILE = "permission_profile"
SCHEDULE_EDIT_TARGET = "target"
SCHEDULE_EDITABLE_FIELDS: tuple[str, ...] = (SCHEDULE_EDIT_PROFILE, SCHEDULE_EDIT_TARGET)
