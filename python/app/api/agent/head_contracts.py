"""`MessageRequest` 中写进 head / foot 的上报字段 DTO（方案 §4.1、§5.5）。

todos / opennow / recent_edits、主从关系、上一轮中断记录与问题回传引用都只服务提示词的
head / foot 段，与主请求体的模式、模型、缓存字段无关，故单独成模块；
`contracts` 继续导出这些名字，wire shape 不变。
"""

from __future__ import annotations

from typing import Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator

from app.tools.question_constants import QUESTION_ELIGIBLE_KEY

# head 的 todos / opennow / recent_edits 上报上限；值本身只取前几项，超出的截断。
TODOS_MAX = 200
TODO_CONTENT_MAX_CHARS = 2000
OPEN_FILES_MAX = 64
RECENT_EDITS_MAX = 64
PATH_MAX_CHARS = 4096
WORKSPACE_LIST_LIMITS = {"todos": TODOS_MAX, "open_files": OPEN_FILES_MAX, "recent_edits": RECENT_EDITS_MAX}
# 问题回传轮的 system_origin 与引用上限；与宿主 `SystemOrigin::QuestionAnswer`、`QUESTION_PENDING_MAX` 一致。
SYSTEM_ORIGIN_QUESTION_ANSWER = "question_answer"
QUESTION_ANSWERS_MAX = 50
# 主从关系下发的上限：宿主 `THREAD_LINK_MAX_SLAVES`（12）与 `TURN_CONTEXT_TEXT_MAX_CHARS`（80）留余量，
# 超出的截断而不是拒绝，免得整轮请求失败。
THREAD_LINKS_MAX = 32
THREAD_LINK_TEXT_MAX_CHARS = 200
THREAD_LINK_ID_MAX_CHARS = 128


class TodoSnapshotItem(BaseModel):
    """前端上报的当前待办清单中的一项（取自最近一次 `todo_update`）。"""

    content: str = ""
    status: str = "pending"

    @field_validator("content", mode="before")
    @classmethod
    def clip_content(cls, value: object) -> str:
        return str(value or "")[:TODO_CONTENT_MAX_CHARS]


class OpenFileItem(BaseModel):
    """用户在应用里打开的文件；`focused` 为当前焦点文档。"""

    path: str = Field(max_length=PATH_MAX_CHARS)
    focused: bool = False


class QuestionAnswerRef(BaseModel):
    """回传轮引用的一条问题（宿主 `thread_question::types::QuestionAnswerRef`），写进 foot `question_answers`。"""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    id: str = Field(min_length=1)
    no: str = Field(min_length=1)
    from_: str = Field(alias="from", min_length=1)
    source_thread_id: str
    source_turn_id: str
    turn_no: int | None = None
    text: str


class LinkedConversation(BaseModel):
    """主从关系另一端的对话（宿主 `thread_link::turn_context::LinkedConversation`）。

    `workspace_name` 只在两端不在同一项目时给出；标题与项目名宿主已中和，这里书写时再中和一遍。
    """

    thread_id: str = Field(min_length=1, max_length=THREAD_LINK_ID_MAX_CHARS)
    title: str = ""
    workspace_name: str | None = None
    cross_workspace: bool = False

    @field_validator("title", "workspace_name", mode="before")
    @classmethod
    def clip_text(cls, value: object) -> object:
        return value[:THREAD_LINK_TEXT_MAX_CHARS] if isinstance(value, str) else value


class ThreadLinksContext(BaseModel):
    """宿主按 `thread_link` 查出的本对话协作关系，写进 head 的 `co_conversations` / `lead_conversation`。

    整个字段为 ``None`` 表示宿主本轮没取到（两个键保持原样）；空列表 / ``None`` 子项表示没有。
    改名前的字段名 `sub_conversations` / `main_conversation` 仍可解析（宿主与 sidecar 版本错开时不丢关系）。
    """

    model_config = ConfigDict(populate_by_name=True)

    co_conversations: list[LinkedConversation] = Field(
        default_factory=list, validation_alias=AliasChoices("co_conversations", "sub_conversations")
    )
    lead_conversation: LinkedConversation | None = Field(
        default=None, validation_alias=AliasChoices("lead_conversation", "main_conversation")
    )

    @field_validator("co_conversations", mode="before")
    @classmethod
    def clip_subs(cls, value: object) -> object:
        return value[:THREAD_LINKS_MAX] if isinstance(value, list) else value


#: 待确定表适用范围的来由（宿主 `scope::is_linked` 判定）：关联成主对话 / 协作对话，或都不是。
#: 只靠 peer 收发消息的普通对话、子代理一律是 none；旧宿主的其他取值经 `known_reason` 按 none 记。
QUESTION_SCOPE_LINKED = "linked"
QUESTION_SCOPE_NONE = "none"
QuestionScopeReason = Literal["linked", "none"]
_QUESTION_SCOPE_REASONS = frozenset({QUESTION_SCOPE_LINKED, QUESTION_SCOPE_NONE})


class QuestionScope(BaseModel):
    """本轮是否适用待确定表（提问归属方案 §1.1）：宿主判定、每轮下发，sidecar 只消费。

    字段缺失时一律视为不适用；未知的 reason 按 none 记，不让整轮请求失败。
    """

    eligible: bool = False
    reason: QuestionScopeReason = QUESTION_SCOPE_NONE

    @field_validator("reason", mode="before")
    @classmethod
    def known_reason(cls, value: object) -> object:
        return value if value in _QUESTION_SCOPE_REASONS else QUESTION_SCOPE_NONE


def question_state(scope: QuestionScope | None) -> dict[str, bool]:
    """写进 state 的适用标记；字段缺失或 eligible 为假都记为不适用。"""
    return {QUESTION_ELIGIBLE_KEY: bool(scope is not None and scope.eligible)}


class InterruptRecord(BaseModel):
    """上一轮没有正常结束时宿主留下的记录（方案 §5.5），由 `interrupt_head.interrupt_value` 写成 head。"""

    reason: str = Field(max_length=32)
    stage: str = Field(default="", max_length=32)
    tools: list[str] = Field(default_factory=list, max_length=8)
    approval_requested: bool = False
    partial_output: bool = False
    upstream_status: int | None = None
    retries: int = Field(default=0, ge=0)
    detail: str = Field(default="", max_length=400)
    prior_interrupts: int = Field(default=0, ge=0)
    at_ms: int = 0
