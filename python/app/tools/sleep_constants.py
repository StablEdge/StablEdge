"""``sleep`` 工具（定时唤醒）的名字、上下限与错误码（单一来源）。

等待、送达、唤醒全部复用后台子代理设施（``delegate_background``），登记的 kind 是 ``sleep``；
见 ``sleep_background``。
"""

from __future__ import annotations

from app.ipc.generated_constants import WORKER_KIND_SLEEP

SLEEP_TOOL_NAME = "sleep"
#: 后台登记表里的 job 名，也是送达正文的段名（前端 ``questionSource.SLEEP_WAKE_ENTRY_NAME`` 同值）。
SLEEP_JOB_NAME = "sleep"
SLEEP_JOB_KIND = WORKER_KIND_SLEEP

#: 单次时长（秒）：最短 10 秒，最长 60 分钟；每个对话同时最多挂 3 个。
SLEEP_MIN_SECONDS = 10
SLEEP_MAX_SECONDS = 3600
SLEEP_MAX_PER_THREAD = 3
SECONDS_PER_MINUTE = 60
MS_PER_SECOND = 1000

#: 挂起 / 唤醒时刻的显示格式（本地时间）。
SLEEP_CLOCK_FORMAT = "%H:%M"

#: 结构化错误码（``{"error": {"code", "message"}}``，见 docs/error-codes.md §9.11）。
SLEEP_ERR_REASON_REQUIRED = "reason_required"
SLEEP_ERR_TOO_SHORT = "sleep_too_short"
SLEEP_ERR_TOO_LONG = "sleep_too_long"
SLEEP_ERR_BACKGROUND_UNAVAILABLE = "background_unavailable"
SLEEP_ERR_BACKGROUND_LIMIT = "background_limit"
