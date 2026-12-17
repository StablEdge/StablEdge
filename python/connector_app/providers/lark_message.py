"""飞书消息体的两个方向：入站 ``message`` → 宿主认的形状，出站回复 → ``post`` 内容。"""

import json

from connector_app.providers import lark_media
from connector_app.providers.base import ProviderPayloadError

#: Message types we can turn into something the agent can actually work with.
CARRIES_ATTACHMENTS = frozenset({"image", "file", "post"})


def message_body(message: dict[str, object]) -> dict[str, object]:
    """飞书消息 → 宿主认的四种形状（text / image / file / unsupported）。

    `refs` 是给连接器自己看的（下载用），宿主只读 `attachments` 里的 id：入站事件带着资源
    句柄跨进程没有意义，且 file_key 属于 provider 侧标识，不该进宿主的库。

    不认识的类型也照样上送。静默丢弃的代价是对面永远在等一个不会来的回复；交给 agent 说明
    情况还有一个好处——对面说什么语言，模型自己会跟上，宿主不必内置一句提示文案。
    """
    message_type = message.get("message_type")
    parsed = _parsed_content(message.get("content"))
    if message_type == "text":
        text = parsed.get("text")
        text = text.strip() if isinstance(text, str) else ""
        if not text:
            raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
        return {"type": "text", "text": text}
    if message_type in CARRIES_ATTACHMENTS:
        refs = lark_media.refs_from_message(message, parsed)
        if not refs:
            return _unsupported(message_type)
        # 富文本（截图 + 一句话）里的文字要保住：这是最常见的一种带图提问。
        text = lark_media.post_text(parsed) if message_type == "post" else ""
        kind = "file" if message_type == "file" else "image"
        return {
            "type": kind,
            "text": text,
            "attachments": [
                {"attachment_id": ref.attachment_id, "name": ref.name, "mime_type": ref.mime_type} for ref in refs
            ],
            "refs": refs,
        }
    return _unsupported(message_type)


def _unsupported(message_type: object) -> dict[str, object]:
    label = message_type if isinstance(message_type, str) and message_type else "unknown"
    return {
        "type": "unsupported",
        "text": f"[对方发来一条 {label} 消息，当前无法读取其内容]",
    }


def _parsed_content(content: object) -> dict[str, object]:
    """飞书的 ``content`` 是一个 **JSON 字符串**；解不开就当空对象。"""
    if not isinstance(content, str):
        return {}
    try:
        parsed = json.loads(content)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def post_content(text: str) -> str:
    """Wrap the agent's reply as a rich-text ``post`` message body.

    ``msg_type: "text"`` shows Markdown as source: headings, lists, tables and code fences
    all arrive as literal ``#``/``|``/``` ``` ``` characters, which is what the agent writes
    almost every time. The rich-text ``md`` tag is Feishu's own recommendation for Markdown
    and covers CommonMark 0.31 + GFM (tables, task lists, strikethrough, autolinks).

    The locale key is required by the ``post`` schema, not a translation of anything: with a
    single entry every client renders that entry regardless of its own language. ``content``
    is a *string* holding JSON — the outer body is JSON too, so it gets encoded twice.
    """
    return json.dumps(
        {"zh_cn": {"content": [[{"tag": "md", "text": text}]]}},
        ensure_ascii=False,
    )
