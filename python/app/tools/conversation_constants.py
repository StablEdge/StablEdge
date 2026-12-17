"""`conversation` 工具的跨模块常量：动作名、新建对话的确认卡与错误码。

单独成一个叶子模块的原因：工具本体（`app/tools/`）、审批判定（`app/agent/services/`）
与运行时策略（`unattended_policy`）都要用这些值，放进任何一侧都会形成 import 环。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

CONVERSATION_TOOL_NAME = "conversation"

ACTION_SEARCH = "search"
ACTION_GET = "get"
ACTION_SEND = "send"
ACTION_REPLY = "reply"
#: 新建一条普通对话，把任务作为第一封来信投进去。
ACTION_CREATE = "create"

#: `get` 不传 `segment_ids` 时一页的段数；与 Host `recall/conversation_page.rs::DEFAULT_PAGE_LIMIT` 一致。
GET_PAGE_DEFAULT_LIMIT = 20
#: `get` 一页段数上限，超过按上限截断；与 Host `recall/conversation_page.rs::MAX_PAGE_LIMIT` 一致。
GET_PAGE_MAX_LIMIT = 50
#: `search` 不传 `limit` 时的命中数；Host `conversation_search.rs::MAX_RESULTS` 同时是上限。
SEARCH_DEFAULT_LIMIT = 20

#: 查对话此刻的状态（active / idle / interrupted），只读，可见性同 `get`。
ACTION_STATUS = "status"
#: `status` 一次最多查几个对话；与 Host `recall/conversation_status.rs::STATUS_MAX_THREADS` 一致。
CONVERSATION_STATUS_MAX_THREADS = 20
#: `status` 的 `last_reply.summary` 取最后多少个字符（只用于工具说明）；与 Host
#: `recall/conversation_status_extra.rs::LAST_REPLY_SUMMARY_CHARS` 一致。
LAST_REPLY_SUMMARY_CHARS = 200
#: `status` 的三种结论；优先级 active > interrupted > idle。
STATE_ACTIVE = "active"
STATE_INTERRUPTED = "interrupted"
STATE_IDLE = "idle"
#: Host 中断记录仍是 running、sidecar 却没有在途流时的原因；与 Host `REASON_APP_EXIT` 一致。
INTERRUPT_REASON_APP_EXIT = "app_exit"

#: search / get / status 等网关的秒数；Host 自己在 `recall/query_deadline.rs::RECALL_QUERY_DEADLINE`
#: （更短）中断查询并回 `RECALL_QUERY_TIMEOUT`，所以正常情况下先收到带码的 504。
RECALL_GATEWAY_TIMEOUT_SECONDS = 15.0
#: sidecar 等网关超时（Host 没在期限内回话）。httpx 的超时异常文本是空串，不能直接拼进结果。
RECALL_GATEWAY_TIMEOUT = "RECALL_GATEWAY_TIMEOUT"
#: sidecar 连不上网关（连接被拒、连接中断等传输层错误）。
RECALL_GATEWAY_UNAVAILABLE = "RECALL_GATEWAY_UNAVAILABLE"
#: Host 回了错误但错误体不是 `{code, message}`（例如网关前置层的纯文本错误）。
RECALL_GATEWAY_FAILED = "RECALL_GATEWAY_FAILED"
#: sidecar 内部异常且异常文本为空，只能报异常类型。
RECALL_UNEXPECTED_ERROR = "RECALL_UNEXPECTED_ERROR"
#: 错误体文本拼进结果时的最大字符数。
RECALL_ERROR_TEXT_MAX_CHARS = 600

#: 短 thread id 在 `thread-` 之后至少要有的字符数；与 Host `recall/thread_ref.rs::SHORT_ID_MIN_CHARS`
#: 一致（解析在 Host，这里只写进工具描述）。
SHORT_THREAD_ID_MIN_CHARS = 8
#: 短码命中多条可见对话；Host `recall/thread_ref.rs::THREAD_ID_AMBIGUOUS` 产生。
THREAD_ID_AMBIGUOUS = "THREAD_ID_AMBIGUOUS"
#: 写进提示词的对话 id 形状：桌面 `thread-<毫秒>` / `thread-<uuid>`（Host `peer::create::THREAD_ID_PREFIX`）、
#: 渠道 `channel-<provider>-<digest>` 都落在其中；上限 128 与 Host `thread_safety::valid_thread_id` 一致。
#: 只收字母数字与 `._:-`，空白、引号、尖括号一律不合规，id 就造不出伪键或伪标签。
THREAD_ID_PATTERN = r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}"

#: 需要发件对话身份的跨对话动作（发件方一律取当前轮 `current_thread_id`）。
PEER_ACTIONS: frozenset[str] = frozenset({ACTION_SEND, ACTION_REPLY, ACTION_CREATE})

#: sidecar 调网关失败（网关不可用、超时）。
PEER_GATEWAY_FAILED = "PEER_GATEWAY_FAILED"
#: Host 写 `user.db` 失败；与 Host `peer::types::codes::STORE_FAILED` 一致。
PEER_STORE_FAILED = "PEER_STORE_FAILED"
#: 只有这类存储失败是瞬时的（库被别的写占着）；与 SQLite 的错误文本一致，按小写比对。
PEER_STORE_LOCKED_TEXT = "database is locked"
#: send / reply 撞上库锁时的**重试次数**（不含首次调用，最多共调用 ``PEER_LOCKED_RETRIES + 1`` 次）
#: 与首次退避（之后每次翻倍）。需求是「遇到锁冲突重试 3 次」。
PEER_LOCKED_RETRIES = 3
PEER_LOCKED_RETRY_BACKOFF_SECONDS = 0.5

#: `create` 的 `workspace` 参数取这个值表示建成全局对话；与 Host `peer::target::GLOBAL_WORKSPACE` 一致。
#: 带 `@` 前缀是为了不和用户起的项目名撞上。
CREATE_WORKSPACE_GLOBAL = "@global"
#: 指定了 `workspace` 时 sidecar 在确认卡前解析目标项目，补进卡片参数的字段；
#: 与前端 `conversationCreateApproval.ts` 读的键一致。项目名为空串表示全局。
APPROVAL_TARGET_NAME = "target_workspace_name"
APPROVAL_TARGET_GLOBAL = "target_is_global"
APPROVAL_SOURCE_NAME = "source_workspace_name"
APPROVAL_CROSS_PROJECT = "cross_project"

#: `create` 指定新对话模型的参数名（模型 key 或显示名）；也是审批 `edits` 白名单里的键。
CREATE_MODEL_ARG = "model"
#: 指定的模型在当前账号可用模型里找不到；回执附 `candidates` [{id, name}]。
PEER_MODEL_NOT_FOUND = "PEER_MODEL_NOT_FOUND"
#: 显示名命中多个模型；回执附同名候选，改传模型 key。
PEER_MODEL_AMBIGUOUS = "PEER_MODEL_AMBIGUOUS"
#: 确认卡上的模型字段；与前端 `conversationCreateApproval.ts` 读的键一致。
APPROVAL_MODEL_KEY = "model_key"
APPROVAL_MODEL_NAME = "model_name"
#: 模型目录暂时取不到、只按 key 形状放行时为真；卡上加一行弱提示。
APPROVAL_MODEL_UNVERIFIED = "model_unverified"
#: 用户在卡上改过模型时，确认门注入工具 metadata 的键：`{"from": key, "to": key}`。
CREATE_MODEL_EDIT_METADATA_KEY = "conversation_create_model_edit"
#: 目录不可用时，只有长得像模型 key 的值才原样放行（显示名一般带空格）。
MODEL_KEY_PATTERN = r"^[A-Za-z0-9._:/-]+$"
#: 确认卡上选的思考强度（档位 id）在审批 `edits` 里的键；Agent 参数不收这个键。
#: 与前端 `conversationCreateApproval.ts::CONVERSATION_CREATE_EFFORT_EDIT` 一致。
CREATE_EFFORT_EDIT = "reasoning_effort"
#: 卡上选过强度时，确认门注入工具 metadata 的键：值为档位 id。
CREATE_EFFORT_EDIT_METADATA_KEY = "conversation_create_effort_edit"
#: 卡上的强度不在所选模型的 `thinking_efforts` 菜单里；回执附 `candidates` [{id, name}]。
PEER_EFFORT_INVALID = "PEER_EFFORT_INVALID"
#: 目录不可用时，只有长得像档位 id 的值才原样放行（最终由后端裁决）。
EFFORT_ID_PATTERN = r"^[A-Za-z0-9._-]{1,64}$"

#: 新建对话确认卡的类别标记；前端按它选标题并展示标题 / 任务正文。
CONVERSATION_CREATE_APPROVAL_KIND = "conversation_create"
#: 确认卡展示名。与 `integration_commit` 等同类调用一致，由 sidecar 生成，不走 i18n。
CONVERSATION_CREATE_ACTION_NAME = "新建对话并转交任务"

#: 无人值守轮次不新建对话：没有在场用户能确认，「每次都弹卡」无从满足。
CONVERSATION_CREATE_UNATTENDED = "conversation_create_unattended"
#: 用户在确认卡上拒绝。
CONVERSATION_CREATE_DECLINED = "conversation_create_declined"
#: 确认卡超时未被处理（等同拒绝，但模型要知道是超时）。
CONVERSATION_CREATE_TIMEOUT = "conversation_create_timeout"


def is_conversation_create(tool_name: str, tool_input: Mapping[str, Any] | None = None) -> bool:
    """是否是 `conversation(action="create")`。

    延迟调用（`call_deferred_tool`）在执行前已解包成真实工具名与参数，这里只看规范名与动作；
    新建对话没有历史工具名，不需要走 `canonical_tool_identity`。
    """
    if tool_name != CONVERSATION_TOOL_NAME or not tool_input:
        return False
    return str(tool_input.get("action") or "") == ACTION_CREATE
