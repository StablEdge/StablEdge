"""``issue create assignee=colleague`` 的派待办确认卡常量（同事三线接口 §2.1、§3.2，① 维护）。

取值与前端 ``src/entities/chat/taskDispatchConfirmKind.ts`` 一致。
"""

from __future__ import annotations

# —— 确认卡（接口 §3.2） ——
INPUT_KIND_TASK_DISPATCH_CONFIRM = "task_dispatch_confirm"
CARD_TASK_DISPATCH_KEY = "task_dispatch"
TASK_DISPATCHED = "task_dispatched"
TASK_DISPATCH_CANCELLED = "task_dispatch_cancelled"
TASK_DISPATCH_MARKERS: frozenset[str] = frozenset({TASK_DISPATCHED, TASK_DISPATCH_CANCELLED})

# 题面字段。
CARD_COLLEAGUES = "colleagues"
CARD_TITLE = "title"
CARD_DESCRIPTION = "description"
CARD_ACCEPTANCE = "acceptance"
CARD_DUE_AT = "due_at"
CARD_PRIORITY = "priority"
CARD_THREAD_ID = "thread_id"
COLLEAGUE_USER_UUID = "user_uuid"
COLLEAGUE_NAME = "name"

#: 一次最多派给几位同事（每人各一份）。
COLLEAGUES_MIN = 1
COLLEAGUES_MAX = 10
#: 同事名字的长度上限（字符），与宿主 ``MENTION_NAME_MAX_CHARS`` 一致。
COLLEAGUE_NAME_MAX_CHARS = 64
#: 同事 uuid 的长度上限（字符），超长视为无效。
COLLEAGUE_UUID_MAX_CHARS = 64

# —— 回执（卡片 free_text 里的 JSON 数组，逐人一项） ——
RECEIPT_NAME = "name"
RECEIPT_ISSUE_ID = "issue_id"
RECEIPT_RESULT = "result"
RECEIPT_CODE = "code"
RESULT_DISPATCHED = "dispatched"
RESULT_FAILED = "failed"

# —— 回给模型 ——
STATUS_DISPATCHED = "dispatched"
STATUS_PARTIAL = "partial"
#: 本人确认了，但一个都没派出去（接口 v1.5 增补）。
STATUS_FAILED = "failed"
STATUS_CANCELLED = "cancelled"
STATUS_TIMEOUT = "timeout"
