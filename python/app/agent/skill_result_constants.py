"""Skill 工具结果的透传与「没通过 DAB 校验」后的替换重发（Q279）常量。"""

from __future__ import annotations

from typing import Final

#: Skill 工具名与「哪些结果要原样透传」统一定义在 ``skill_identity``，这里只转导出。
#: 被替换的结果写回前端持久历史的自定义事件（同名 SSE 帧）；真源在 ``eventbus.names``，旧位置转导出，0.4.7 删。
from app.agent.eventbus.names import CUSTOM_EVENT_SKILL_RESULT_WITHHELD as CUSTOM_EVENT_SKILL_RESULT_WITHHELD
from app.agent.skill_identity import SKILL_TOOL_NAME as SKILL_TOOL_NAME

#: DAB 拒收的 Skill 结果被换成的占位文本（给模型看，英文，普通文本，不以任何特殊标记开头）。
SKILL_RESULT_WITHHELD_PLACEHOLDER: Final = (
    "[skill result withheld: it failed backend validation and was removed from this request]"
)

#: 替换后自动重发的次数上限；再失败就结束这一轮。
SKILL_RESULT_RETRY_LIMIT: Final = 1

#: ``skill_result_withheld`` 事件的字段。
EVENT_FIELD_CALL_IDS: Final = "call_ids"
EVENT_FIELD_MODEL_CONTENT: Final = "model_content"

#: sidecar 本地错误码（前端 `LOCAL_ERROR_CODE` 同值登记，见 docs/error-codes.md §8.1）。
#: 替换并重发一次之后 DAB 仍拒收。
CODE_SKILL_RESULT_RETRY_FAILED: Final = "SKILL_RESULT_RETRY_FAILED"
#: DAB 拒收了某个 Skill 结果，但没给出能定位的 tool_use_id（旧版 DAB），无法替换、不重发。
CODE_SKILL_RESULT_UNLOCATABLE: Final = "SKILL_RESULT_UNLOCATABLE"

#: 结束这一轮时错误详情里给模型 / 日志看的说明（用户可见文案走前端 i18n）。
DETAIL_SKILL_RESULT_RETRY_FAILED: Final = (
    "A skill result failed backend validation; it was removed and the request was resent once, "
    "but the backend rejected it again. This turn has ended."
)
DETAIL_SKILL_RESULT_UNLOCATABLE: Final = (
    "A skill result failed backend validation, but the backend did not say which one, "
    "so it could not be removed. This turn has ended."
)
