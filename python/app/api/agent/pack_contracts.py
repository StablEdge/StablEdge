"""输入框「/」召唤的能力合集（代码标识 power_pack，旧称功力包）摘要：`MessageRequest.explicit_packs` 的条目。

前端发送时已把包里的成员展开进 `explicit_skills` / `explicit_capabilities`（插件另进本轮的
`activated_plugin_ids`，不写入对话点亮集合）；这里只带包的身份、是否放行 Skill 的 allowed-tools、
本包新增的 Skill 名与云端知识库文件夹，供 foot `requested_pack` 和免确认判断使用。
字段与宿主 `request/power_pack_ref.rs`、前端 `power-pack/send/packWire.ts` 一致；改动时三端同步。
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

#: 每条消息最多召唤几个包；超出的由宿主拒绝（输入框正常不会出现这么多）。
PACKS_PER_MESSAGE_MAX = 4
PACK_ID_MAX_CHARS = 64
PACK_NAME_MAX_CHARS = 40
#: 单包展开出的 Skill 名上限（合集展开后可能多于 12 个成员）。
PACK_SKILLS_MAX = 64
#: 单包云端知识库文件夹上限：一个包最多 12 个成员，全是文件夹也不过 12 个。
PACK_KB_FOLDERS_MAX = 12
PACK_TEXT_MAX_CHARS = 256


class PackKbFolder(BaseModel):
    """包里的一个云端知识库文件夹：`id` 是文件夹（library）UUID，`title` 只用于展示。"""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=PACK_TEXT_MAX_CHARS)
    title: str = Field(default="", max_length=PACK_TEXT_MAX_CHARS)


class PackRef(BaseModel):
    """一个被召唤的包。

    `auto_approve` 为假（导入的包）时，`skills` 里的 Skill 不预先放行 allowed-tools，照常走审批；
    `skills` 只列本包新增进 `explicit_skills` 的名字（用户另外直接点名的不在其中）。
    """

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=PACK_ID_MAX_CHARS)
    name: str = Field(min_length=1, max_length=PACK_NAME_MAX_CHARS)
    version: int = Field(default=1, ge=1)
    auto_approve: bool = False
    skills: list[str] = Field(default_factory=list, max_length=PACK_SKILLS_MAX)
    kb_folders: list[PackKbFolder] = Field(default_factory=list, max_length=PACK_KB_FOLDERS_MAX)


class PackRequestFields(BaseModel):
    """`MessageRequest` 继承的能力合集字段；字段名与宿主 `SendMessageRequest` 同名。

    None / 空列表 = 本轮没有召唤包，foot 不写 `requested_pack`。
    """

    explicit_packs: list[PackRef] | None = Field(default=None, max_length=PACKS_PER_MESSAGE_MAX)


def unapproved_pack_skills(packs: list[PackRef] | None) -> set[str]:
    """不放行 allowed-tools 的 Skill：只出现在不放行的包里、没被任何放行的包带上的那些。"""
    blocked: set[str] = set()
    allowed: set[str] = set()
    for pack in packs or ():
        (allowed if pack.auto_approve else blocked).update(pack.skills)
    return blocked - allowed
