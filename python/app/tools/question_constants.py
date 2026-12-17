"""待确定表工具（Q56）的常量：工具名、状态、上限与 sidecar 侧错误码。

工具、执行层守门与 ask_user 镜像都要用这些值，单独成叶子模块免得互相 import。
"""

from __future__ import annotations

QUESTION_ASK_TOOL_NAME = "question_ask"
QUESTION_LIST_TOOL_NAME = "question_list"
QUESTION_RESOLVE_TOOL_NAME = "question_resolve"
QUESTION_TOOL_NAMES: frozenset[str] = frozenset(
    {QUESTION_ASK_TOOL_NAME, QUESTION_LIST_TOOL_NAME, QUESTION_RESOLVE_TOOL_NAME}
)

#: `question_list` 的状态筛选；与宿主 `/secure/question/list` 一致。
STATUS_OPEN = "open"
STATUS_ANSWERED = "answered"
STATUS_DELIVERED = "delivered"
STATUS_ALL = "all"

#: 标题 / 正文 / 选项 / 作废原因的字符上限与选项数上限；与宿主 `thread_question::constants` 一致，
#: 宿主仍会再校验，这里先拦下明显越界的参数，免得白走一趟网关。
QUESTION_TEXT_MAX_CHARS = 4000
QUESTION_OPTIONS_MAX = 8

#: 本轮 `MessageRequest.question_scope.eligible` 写进 state / 工具 metadata 的键。
QUESTION_ELIGIBLE_KEY = "question_eligible"

#: 宿主路由对应的 `RustSecurityProxy` 方法名（宿主那一路实现）。
PROXY_ASK = "question_ask"
PROXY_LIST = "question_list"
PROXY_RESOLVE = "question_resolve"
PROXY_CARD_ANSWERED = "question_card_answered"

#: sidecar 侧产生的错误码；其余错误码由宿主产生、原样透传。
#: 参数不合规沿用宿主同名码，模型看到的是同一个语义。
QUESTION_BODY_INVALID = "QUESTION_BODY_INVALID"
QUESTION_NOT_PERMITTED = "QUESTION_NOT_PERMITTED"
QUESTION_SUBAGENT_FORBIDDEN = "QUESTION_SUBAGENT_FORBIDDEN"
QUESTION_GATEWAY_FAILED = "QUESTION_GATEWAY_FAILED"

#: ask_user 镜像写表的等待上限：写表慢不能拖住提问卡。
QUESTION_MIRROR_TIMEOUT_SECONDS = 5.0

#: 卡上作答回写（`question_card_answered`）网关失败后在后台补写的次数与间隔；前端
#: `thread_question_card_settled` 也会回写，宿主只认第一次，这里只是兜底。
QUESTION_CARD_ANSWERED_RETRY_MAX = 2
QUESTION_CARD_ANSWERED_RETRY_DELAY_SECONDS = 2.0

#: 提问卡随本轮中止（等待被取消）时，作废已写记录用的原因（`question_resolve`）。
QUESTION_VOID_REASON_CARD_INTERRUPTED = "card_interrupted"
