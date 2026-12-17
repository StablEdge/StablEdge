"""输入框「/」能力引用的请求 DTO（`MessageRequest.explicit_capabilities` 的条目）。

只来自前端结构化 chip：手打 / 粘贴进正文的 marker 不进这里。宿主原样透传，可用性由
`requested_capabilities` 在 foot 里写明。种类取值与宿主 `request/capability_ref.rs`、
前端 `capability-mention/ref/constants.ts` 一致；改动时三端同步。
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from .mention_contracts import MentionRequestFields
from .pack_contracts import PackRequestFields

CAPABILITY_KIND_PLUGIN = "plugin"
CAPABILITY_KIND_MCP_SERVER = "mcp_server"
CAPABILITY_KIND_MCP_TOOL = "mcp_tool"
CAPABILITY_KIND_CLI = "cli"
#: 名字上限：插件 id、MCP 服务器 / 工具名、CLI 名都远短于它；只为挡住异常长串进 foot。
CAPABILITY_TARGET_MAX_CHARS = 256

CapabilityKind = Literal["plugin", "mcp_server", "mcp_tool", "cli"]


class CapabilityRef(BaseModel):
    """用户点名的一项能力：种类 + 指向（plugin_id / 服务器名 / 完整工具名 / CLI 名）。"""

    model_config = ConfigDict(extra="forbid")

    kind: CapabilityKind
    target: str = Field(min_length=1, max_length=CAPABILITY_TARGET_MAX_CHARS)


class CapabilityRequestFields(PackRequestFields, MentionRequestFields):
    """`MessageRequest` 继承的「/」能力引用字段；字段名与宿主 `SendMessageRequest` 同名。

    None / 空列表 = 本轮没有点名任何能力，foot 不写 `requested_capabilities`。
    能力合集字段 `explicit_packs` 在基类 `PackRequestFields`，@同事 字段 `mention_colleagues`
    在基类 `MentionRequestFields`。
    """

    explicit_capabilities: list[CapabilityRef] | None = None
