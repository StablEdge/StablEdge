"""Feishu 的图片 / 文件两向搬运：入站下载资源，出站先上传再发 key。

飞书这两件事都**不是一步**：

* 出站要先把字节 POST 到 ``im/v1/images``（≤10 MB）或 ``im/v1/files``（≤30 MB）换一个
  ``image_key`` / ``file_key``，再用 ``msg_type: image`` / ``file`` 发那个 key。上传需要
  ``im:resource`` 权限，而且机器人只能发**自己上传过**的资源——别人的 key 发不出去。
* 入站要用 ``GET im/v1/messages/{message_id}/resources/{file_key}?type=image|file`` 取二进制，
  权限沿用已有的 ``im:message``。表情包（sticker）不可下载，>100 MB 也不行。

因为 ``msg_type`` 是互斥的，文字和文件永远是两条消息，这一点决定了出站附件为什么必须是独立
的一次投递而不是回复的一部分。
"""

import json

from connector_app.providers.base import AttachmentRef, OutboundAttachment, ProviderPayloadError

#: 上传图片时的用途；``avatar`` 是设头像，这里恒为发消息。
IMAGE_TYPE_MESSAGE = "message"
#: 飞书 ``file_type`` 的兜底值：不属于枚举里的格式一律按流式文件传。
FILE_TYPE_STREAM = "stream"

RESOURCE_IMAGE = "image"
RESOURCE_FILE = "file"


def resource_endpoint(api_root: str, message_id: str, file_key: str, kind: str) -> str:
    """入站资源的下载地址。``file_key`` 与 ``message_id`` 必须配对，否则飞书回 234003。"""
    return f"{api_root}/im/v1/messages/{message_id}/resources/{file_key}?type={kind}"


def file_type_for(name: str) -> str:
    """文件名 → 飞书 ``file_type``：一律 ``stream``。

    枚举里另有 opus/mp4/pdf/doc/xls/ppt 六类，但**按后缀去猜反而更容易坏**：猜错的表现不是
    上传失败，而是文件发出去了、对方点开预览是空的——一个只有对面才看得见的故障。飞书自己的
    排查建议也是 ``stream`` 最稳，且它对所有格式都能正常下载。

    参数保留是为了让调用点读起来仍是"按这个文件名决定类型"，也给将来真需要区分时留个落点。
    """
    _ = name
    return FILE_TYPE_STREAM


async def upload(
    transport: object,
    *,
    api_root: str,
    token: str,
    attachment: OutboundAttachment,
    as_image: bool,
) -> tuple[str, str]:
    """上传一个附件，返回 ``(msg_type, content)``——可直接塞进发消息请求体。

    ``as_image`` 由宿主那边判定（它看的是落盘文件的后缀），这里不再猜一次：两处各判一次就
    会出现"桌面端当图片、飞书当文件"的分裂。
    """
    if not attachment.data:
        raise ProviderPayloadError("CHANNEL_ATTACHMENT_INVALID")
    headers = {"authorization": f"Bearer {token}"}
    if as_image:
        response = await transport.upload(  # type: ignore[attr-defined]
            endpoint=f"{api_root}/im/v1/images",
            headers=headers,
            fields={"image_type": IMAGE_TYPE_MESSAGE},
            file_field="image",
            file_name=attachment.name or "image.png",
            file_bytes=attachment.data,
            file_mime=attachment.mime_type or "image/png",
        )
        key = _key(response, "image_key")
        return "image", json.dumps({"image_key": key}, ensure_ascii=False)
    name = attachment.name or "attachment.bin"
    response = await transport.upload(  # type: ignore[attr-defined]
        endpoint=f"{api_root}/im/v1/files",
        headers=headers,
        fields={"file_type": file_type_for(name), "file_name": name},
        file_field="file",
        file_name=name,
        file_bytes=attachment.data,
        file_mime=attachment.mime_type or "application/octet-stream",
    )
    key = _key(response, "file_key")
    return "file", json.dumps({"file_key": key}, ensure_ascii=False)


def _key(response: object, field: str) -> str:
    status = getattr(response, "status", 0)
    body = getattr(response, "body", {})
    if not (200 <= status < 300) or body.get("code") != 0:
        raise ProviderPayloadError("CHANNEL_PROVIDER_LARK_UPLOAD_FAILED")
    data = body.get("data")
    key = data.get(field) if isinstance(data, dict) else None
    if not isinstance(key, str) or not key:
        raise ProviderPayloadError("CHANNEL_PROVIDER_LARK_UPLOAD_FAILED")
    return key


def refs_from_message(message: dict[str, object], parsed: dict[str, object]) -> list[AttachmentRef]:
    """一条入站消息指向的资源。

    ``attachment_id`` 里编进 message id 与资源 key：宿主拿它当装配台的键，而下载又必须
    message_id + file_key 配对，把两者放在一处就不需要额外的映射表。
    """
    message_id = message.get("message_id")
    if not isinstance(message_id, str):
        return []
    message_type = message.get("message_type")
    if message_type == RESOURCE_IMAGE:
        key = parsed.get("image_key")
        return _image_refs(message_id, [key] if isinstance(key, str) else [])
    if message_type == RESOURCE_FILE:
        key = parsed.get("file_key")
        if not isinstance(key, str):
            return []
        name = parsed.get("file_name")
        return [
            AttachmentRef(
                attachment_id=_attachment_id(message_id, key, RESOURCE_FILE),
                handle={"message_id": message_id, "file_key": key, "type": RESOURCE_FILE},
                name=name if isinstance(name, str) else "",
            )
        ]
    if message_type == "post":
        return _image_refs(message_id, post_image_keys(parsed))
    return []


def _image_refs(message_id: str, keys: list[str]) -> list[AttachmentRef]:
    return [
        AttachmentRef(
            attachment_id=_attachment_id(message_id, key, RESOURCE_IMAGE),
            handle={"message_id": message_id, "file_key": key, "type": RESOURCE_IMAGE},
            # 飞书的图片消息不带文件名，给一个带后缀的占位名，宿主据此判定它是图片。
            name="image.png",
            mime_type="image/png",
        )
        for key in keys
    ]


def _attachment_id(message_id: str, file_key: str, kind: str) -> str:
    # 确定性：provider 重投同一条消息时算出同一个 id，宿主的去重与装配台都不会被灌两份。
    return f"lark-{kind}-{message_id}-{file_key}"[:128]


def post_text(parsed: dict[str, object]) -> str:
    """富文本消息里的文字。

    图文混发（截图 + 一句话）在飞书里就是 ``post``。只当它"不支持"会把最常见的一种带图提问
    整条丢掉，所以这里把文字段落抽出来，图片交给 [`post_image_keys`]。
    """
    lines: list[str] = []
    for paragraph in _paragraphs(parsed):
        parts = [
            element.get("text", "")
            for element in paragraph
            if isinstance(element, dict) and element.get("tag") in {"text", "a", "md"}
        ]
        line = "".join(part for part in parts if isinstance(part, str)).strip()
        if line:
            lines.append(line)
    return "\n".join(lines)


def post_image_keys(parsed: dict[str, object]) -> list[str]:
    keys: list[str] = []
    for paragraph in _paragraphs(parsed):
        for element in paragraph:
            if not isinstance(element, dict) or element.get("tag") != "img":
                continue
            key = element.get("image_key")
            if isinstance(key, str) and key:
                keys.append(key)
    return keys


def _paragraphs(parsed: dict[str, object]) -> list[list[object]]:
    content = parsed.get("content")
    if not isinstance(content, list):
        return []
    return [paragraph for paragraph in content if isinstance(paragraph, list)]
