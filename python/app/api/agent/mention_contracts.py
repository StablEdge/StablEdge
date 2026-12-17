"""输入框 @同事 的请求字段（`MessageRequest.mention_colleagues`，同事整体方案接口 §4）。

只来自输入框里带 uuid 的结构化 @ chip：没有 uuid 的旧 chip、正文里手打的 @ 都不进这里。
宿主已去重、去空并限到 20 个，这里只做兜底校验。名字是同事自己设的显示名，属不可信文本，
写进 foot 时由 `mentioned_colleagues` 中和。字段与宿主 `request/mention_colleague.rs`、
前端 `colleague-share/send/mentionShare.ts` 一致；改动时三端同步。
旧字段 `mention_users` 仍在 `MessageRequest` 上、不再消费，与本字段无关。
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.agent.colleague_limits import COLLEAGUE_NAME_MAX_CHARS, COLLEAGUE_NAMES_MAX

#: 每条消息最多带几位同事：与 share_with_colleague 的收件人上限相同。
MENTION_COLLEAGUES_MAX = COLLEAGUE_NAMES_MAX
#: user_uuid 上限：UB 的 uuid 远短于它，只为挡住异常长串进 foot。
MENTION_UUID_MAX_CHARS = 64
#: 显示名截到 share_with_colleague 单个收件人的上限，模型照抄进 recipients 也不会超。
MENTION_NAME_MAX_CHARS = COLLEAGUE_NAME_MAX_CHARS


class MentionColleague(BaseModel):
    """一位被 @ 的同事：`user_uuid` 定位人，`display_name` 只用于让模型称呼和填收件人。"""

    model_config = ConfigDict(extra="forbid")

    user_uuid: str = Field(min_length=1, max_length=MENTION_UUID_MAX_CHARS)
    display_name: str = ""

    @field_validator("user_uuid")
    @classmethod
    def _strip_uuid(cls, value: str) -> str:
        return value.strip()

    @field_validator("display_name")
    @classmethod
    def _clip_name(cls, value: str) -> str:
        return value.strip()[:MENTION_NAME_MAX_CHARS]


class MentionRequestFields(BaseModel):
    """`MessageRequest` 继承的 @同事 字段；字段名与宿主 `SendMessageRequest` 同名。

    None / 空列表 = 本条消息没有 @ 带 uuid 的同事，foot 不写 `mentioned_colleagues`。
    """

    mention_colleagues: list[MentionColleague] | None = Field(default=None, max_length=MENTION_COLLEAGUES_MAX)
