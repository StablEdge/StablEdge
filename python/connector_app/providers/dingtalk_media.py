"""DingTalk inbound media: which resources a bot callback points at, and how to fetch one.

A callback never carries bytes or a URL, only a ``downloadCode``. Turning it into bytes is two
calls: ``robot/messageFiles/download`` (with the app access token and the robot code) answers
with a short-lived ``downloadUrl``, and a plain GET on that URL returns the file.

The downloaded file's extension is not trustworthy (DingTalk's own docs tell you to rename
it), so images are named by their bytes and files keep the ``fileName`` from the callback.
In groups DingTalk only forwards pictures and rich text to a bot; voice, files and video
arrive in 1:1 chats only.

Outbound is the reverse trip: ``media/upload`` on the legacy ``oapi`` host turns bytes into a
``media_id``, and the robot OpenAPI sends that id as ``sampleImageMsg`` or ``sampleFile``. The
upload endpoint is documented against the legacy ``gettoken`` token, not the v1.0 one, so it
gets a token of its own. The session webhook has no message type that carries a local file.
"""

from connector_app.providers.base import AttachmentRef, OutboundAttachment, ProviderPayloadError
from connector_app.providers.wechat_media import image_shape
from connector_app.transport import ConnectorTransport

DOWNLOAD_ENDPOINT = "https://api.dingtalk.com/v1.0/robot/messageFiles/download"
LEGACY_TOKEN_ENDPOINT = "https://oapi.dingtalk.com/gettoken"
UPLOAD_ENDPOINT = "https://oapi.dingtalk.com/media/upload"
#: What ``media/upload`` takes as ``type=image``; any other picture (webp, svg) goes up as a file.
IMAGE_SUFFIXES = frozenset({"jpg", "jpeg", "png", "gif", "bmp"})
#: ``errcode`` values meaning the legacy token is no longer accepted.
STALE_TOKEN_ERRCODES = frozenset({40001, 40014, 42001})

KIND_IMAGE = "image"
KIND_FILE = "file"
KIND_VIDEO = "video"


def refs_from_payload(
    message_id: str,
    msgtype: object,
    content: dict[str, object],
    robot_code: str,
) -> list[AttachmentRef]:
    """Every downloadable resource in one callback, in message order."""
    if msgtype == "picture":
        return _single(message_id, KIND_IMAGE, content.get("downloadCode"), robot_code, "image.jpg", "image/jpeg")
    if msgtype == "file":
        name = content.get("fileName")
        return _single(
            message_id, KIND_FILE, content.get("downloadCode"), robot_code, name if isinstance(name, str) else "", ""
        )
    if msgtype == "video":
        return _single(message_id, KIND_VIDEO, content.get("downloadCode"), robot_code, "video.mp4", "video/mp4")
    if msgtype != "richText":
        return []
    parts = content.get("richText")
    refs: list[AttachmentRef] = []
    for index, part in enumerate(parts if isinstance(parts, list) else []):
        if not isinstance(part, dict):
            continue
        code = part.get("downloadCode")
        if isinstance(code, str) and code:
            refs.append(_ref(message_id, index, KIND_IMAGE, code, robot_code, "image.jpg", "image/jpeg"))
    return refs


def describe(ref: AttachmentRef, data: bytes) -> tuple[str, str]:
    """Final ``(name, mime)``: images by their magic bytes, everything else as named."""
    if ref.handle.get("kind") == KIND_IMAGE:
        return image_shape(data)
    return ref.name or "attachment.bin", ref.mime_type


async def legacy_token(transport: ConnectorTransport, app_key: str, app_secret: str) -> tuple[str, int] | None:
    """``(access_token, lifetime_s)`` from ``gettoken``, or ``None`` when DingTalk refuses."""
    response = await transport.request(
        method="GET",
        endpoint=f"{LEGACY_TOKEN_ENDPOINT}?appkey={app_key}&appsecret={app_secret}",
        headers={},
        body={},
    )
    token = response.body.get("access_token")
    if not (200 <= response.status < 300) or response.body.get("errcode") not in (None, 0):
        return None
    if not isinstance(token, str) or not token:
        return None
    expires_in = response.body.get("expires_in")
    return token, expires_in if isinstance(expires_in, int) and expires_in > 0 else 7200


def upload_kind(attachment: OutboundAttachment) -> str:
    suffix = attachment.name.rsplit(".", 1)[-1].lower() if "." in attachment.name else ""
    return KIND_IMAGE if suffix in IMAGE_SUFFIXES else KIND_FILE


async def upload(transport: ConnectorTransport, token: str, attachment: OutboundAttachment) -> str:
    """Upload the bytes and return the ``media_id``.

    Raises ``CHANNEL_PROVIDER_DINGTALK_AUTH`` for a stale token (the caller drops its cache)
    and ``CHANNEL_PROVIDER_DINGTALK_UPLOAD_FAILED`` for anything else DingTalk refuses — most
    often a file type ``media/upload`` does not accept.
    """
    kind = upload_kind(attachment)
    response = await transport.upload(
        endpoint=f"{UPLOAD_ENDPOINT}?access_token={token}&type={kind}",
        headers={},
        fields={"type": kind},
        file_field="media",
        file_name=attachment.name or "attachment.bin",
        file_bytes=attachment.data,
        file_mime=attachment.mime_type or "application/octet-stream",
    )
    errcode = response.body.get("errcode")
    if response.status == 401 or errcode in STALE_TOKEN_ERRCODES:
        raise ProviderPayloadError("CHANNEL_PROVIDER_DINGTALK_AUTH")
    media_id = response.body.get("media_id")
    if not (200 <= response.status < 300) or errcode not in (None, 0) or not isinstance(media_id, str) or not media_id:
        raise ProviderPayloadError("CHANNEL_PROVIDER_DINGTALK_UPLOAD_FAILED")
    return media_id


def message_for(attachment: OutboundAttachment, media_id: str) -> tuple[str, dict[str, object]]:
    """``(msgKey, msgParam)`` for the robot OpenAPI."""
    if upload_kind(attachment) == KIND_IMAGE:
        return "sampleImageMsg", {"photoURL": media_id}
    name = attachment.name or "attachment.bin"
    suffix = name.rsplit(".", 1)[-1].lower() if "." in name else "bin"
    return "sampleFile", {"mediaId": media_id, "fileName": name, "fileType": suffix}


def _single(
    message_id: str,
    kind: str,
    code: object,
    robot_code: str,
    name: str,
    mime_type: str,
) -> list[AttachmentRef]:
    if not isinstance(code, str) or not code:
        return []
    return [_ref(message_id, 0, kind, code, robot_code, name, mime_type)]


def _ref(
    message_id: str,
    index: int,
    kind: str,
    code: str,
    robot_code: str,
    name: str,
    mime_type: str,
) -> AttachmentRef:
    return AttachmentRef(
        # Deterministic, so a redelivered callback does not hand the Host a second copy.
        attachment_id=f"dingtalk-{kind}-{message_id}-{index}"[:128],
        handle={"kind": kind, "download_code": code, "robot_code": robot_code},
        name=name,
        mime_type=mime_type,
    )
