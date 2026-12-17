"""对话历史项与图片附件元数据的请求 DTO（`MessageRequest.history` / `image_attachments`）。

自 `contracts` 原样拆出；调用方仍可从 `contracts` 导入，wire shape 不变。
"""

from __future__ import annotations

from pydantic import BaseModel


class ImageAttachment(BaseModel):
    """图片附件元数据；实际字节由 sidecar 读取本地路径并按预算压缩。"""

    path: str
    name: str
    mime_type: str = "image/png"


class HistoryItem(BaseModel):
    """对话历史项；按 `type` 识别 human / ai / tool，缺省时退回 `role`。

    `tool_calls` 与 `tool_call_id` 是
    LangChain 串通工具调用所需，`additional_kwargs` 透传 reasoning 等扩展字段。
    """

    type: str | None = None
    role: str
    content: str
    # human 历史项可携带当轮图片描述；缺省即纯文本。
    # 这里只保存路径元数据，base64 payload 始终由 image_payload_store 管理。
    image_attachments: list[ImageAttachment] | None = None
    tool_calls: list[dict] | None = None
    tool_call_id: str | None = None
    additional_kwargs: dict | None = None
    # human 历史项发出时记下的 definitionState（见 agent.prompts.definition）；
    # tool 历史项则是它的 reminder 发出的键。
    definition_state: dict | None = None
    # tool 历史项末尾由系统追加的 `<definition-reminder>` 全文；回放时接在结果正文后。
    definition_reminder: str | None = None
    # tool 历史项在运行时被截断或预算裁剪过时，模型实际看到的正文（转义前）；回放优先用它。
    model_content: str | None = None
    # 旧版前端在这条用户消息正文里写过进出工作树的说明（metadata.worktreeNote）：模型看到的
    # 访问范围与 definitionState 不符，下一条消息要重发 scope。
    legacy_worktree_note: bool = False
    # 组成该条目的首个 segment 的 seqNo；message_builder 写成消息 id ``seg:<seq>``，后台压缩据此回报切点。
    anchor_seq: int | None = None
    # 摘要历史项上：压缩时路径激活的技能。激活它们的工具调用已压进摘要，下一轮据此并回 active_skills。
    active_skills: list[str] | None = None
