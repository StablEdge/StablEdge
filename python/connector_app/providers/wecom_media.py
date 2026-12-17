"""WeCom media both ways: inbound refs + in-memory AES decrypt, outbound chunked upload.

Inbound pictures and files arrive as a short-lived (5 min) URL plus a per-resource ``aeskey``;
the downloaded body is AES-256-CBC with ``iv = key[:16]`` and PKCS#7 padding to **32** bytes.
Decryption happens in memory only — the plaintext never touches a temp file — and neither the
URL nor the key is ever printed: both are bearer credentials for that resource.

Outbound is three commands over the long connection (init → chunk × n → finish) that end in a
``media_id``, which is then sent as an ``image`` or ``file`` message. Media ids live three days.
"""

import base64
import binascii
import hashlib

from connector_app.providers.base import AttachmentRef, OutboundAttachment, ProviderPayloadError
from connector_app.providers.wechat_media import image_shape
from connector_app.providers.wecom_constants import (
    AES_IV_BYTES,
    AES_PAD_BLOCK,
    CMD_UPLOAD_CHUNK,
    CMD_UPLOAD_FINISH,
    CMD_UPLOAD_INIT,
    ERR_ATTACHMENT_INVALID,
    ERR_UPLOAD_FAILED,
    FIRST_CHUNK_INDEX,
    IMAGE_SUFFIXES,
    MAX_UPLOAD_BYTES,
    UPLOAD_CHUNK_BYTES,
    UPLOAD_KIND_FILE,
    UPLOAD_KIND_IMAGE,
)
from connector_app.providers.wecom_session import WecomSession

KIND_IMAGE = "image"
KIND_FILE = "file"
KIND_VIDEO = "video"
_AES_KEY_BYTES = 32
_DEFAULT_NAMES = {KIND_IMAGE: "image.jpg", KIND_FILE: "attachment.bin", KIND_VIDEO: "video.mp4"}
_DEFAULT_MIMES = {KIND_IMAGE: "image/jpeg", KIND_FILE: "", KIND_VIDEO: "video/mp4"}


def refs_from_body(message_id: str, msgtype: str, body: dict[str, object]) -> list[AttachmentRef]:
    """Every downloadable resource in one callback body, in message order."""
    if msgtype in (KIND_IMAGE, KIND_FILE, KIND_VIDEO):
        ref = _ref(message_id, 0, msgtype, body.get(msgtype))
        return [ref] if ref is not None else []
    if msgtype != "mixed":
        return []
    mixed = body.get("mixed")
    items = mixed.get("msg_item") if isinstance(mixed, dict) else None
    refs: list[AttachmentRef] = []
    for index, item in enumerate(items if isinstance(items, list) else []):
        if isinstance(item, dict) and item.get("msgtype") == KIND_IMAGE:
            ref = _ref(message_id, index, KIND_IMAGE, item.get(KIND_IMAGE))
            if ref is not None:
                refs.append(ref)
    return refs


def mixed_text(body: dict[str, object]) -> str:
    mixed = body.get("mixed")
    items = mixed.get("msg_item") if isinstance(mixed, dict) else None
    words: list[str] = []
    for item in items if isinstance(items, list) else []:
        text = item.get("text") if isinstance(item, dict) else None
        content = text.get("content") if isinstance(text, dict) else None
        if isinstance(content, str) and content.strip():
            words.append(content.strip())
    return "\n".join(words)


def describe(ref: AttachmentRef, data: bytes) -> tuple[str, str]:
    if ref.handle.get("kind") == KIND_IMAGE:
        return image_shape(data)
    return ref.name or _DEFAULT_NAMES[KIND_FILE], ref.mime_type


def decrypt(ciphertext: bytes, aeskey: str) -> bytes:
    """AES-256-CBC, ``iv = key[:16]``, manual PKCS#7 strip (block 32). In memory only."""
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

    key = _key(aeskey)
    if not ciphertext or len(ciphertext) % AES_IV_BYTES:
        raise ProviderPayloadError(ERR_ATTACHMENT_INVALID)
    decryptor = Cipher(algorithms.AES(key), modes.CBC(key[:AES_IV_BYTES])).decryptor()
    padded = decryptor.update(ciphertext) + decryptor.finalize()
    padding = padded[-1]
    if not 1 <= padding <= AES_PAD_BLOCK or padded[-padding:] != bytes([padding]) * padding:
        # Wrong padding almost always means the wrong key, not corrupted data.
        raise ProviderPayloadError(ERR_ATTACHMENT_INVALID)
    return padded[:-padding]


def encrypt(plaintext: bytes, aeskey: str) -> bytes:
    """Inverse of :func:`decrypt`; WeCom never needs it, the tests do."""
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

    key = _key(aeskey)
    padding = AES_PAD_BLOCK - (len(plaintext) % AES_PAD_BLOCK)
    padded = plaintext + bytes([padding]) * padding
    encryptor = Cipher(algorithms.AES(key), modes.CBC(key[:AES_IV_BYTES])).encryptor()
    return encryptor.update(padded) + encryptor.finalize()


def upload_kind(attachment: OutboundAttachment) -> str:
    suffix = attachment.name.rsplit(".", 1)[-1].lower() if "." in attachment.name else ""
    return UPLOAD_KIND_IMAGE if suffix in IMAGE_SUFFIXES else UPLOAD_KIND_FILE


async def upload(session: WecomSession, attachment: OutboundAttachment) -> str:
    """Chunk the bytes up over the long connection and return the ``media_id``.

    Any refusal on the way collapses to ``CHANNEL_PROVIDER_WECOM_UPLOAD_FAILED``: the Host maps
    that onto ``send_file_failure`` so the person is told the file did not make it. Oversize
    files are refused before the first frame rather than after a hundred chunks.
    """
    data = attachment.data
    if not data or len(data) > MAX_UPLOAD_BYTES:
        raise ProviderPayloadError(ERR_UPLOAD_FAILED)
    chunks = [data[start : start + UPLOAD_CHUNK_BYTES] for start in range(0, len(data), UPLOAD_CHUNK_BYTES)]
    kind = upload_kind(attachment)
    init = await session.request(
        CMD_UPLOAD_INIT,
        {
            "type": kind,
            "filename": attachment.name or _DEFAULT_NAMES[KIND_FILE],
            "total_size": len(data),
            "total_chunks": len(chunks),
            "md5": hashlib.md5(data, usedforsecurity=False).hexdigest(),
        },
    )
    upload_id = _body_field(init, "upload_id")
    for offset, chunk in enumerate(chunks):
        await session.request(
            CMD_UPLOAD_CHUNK,
            {
                "upload_id": upload_id,
                "chunk_index": FIRST_CHUNK_INDEX + offset,
                "base64_data": base64.b64encode(chunk).decode(),
            },
        )
    finish = await session.request(CMD_UPLOAD_FINISH, {"upload_id": upload_id})
    return _body_field(finish, "media_id")


def message_for(attachment: OutboundAttachment, media_id: str) -> dict[str, object]:
    kind = upload_kind(attachment)
    return {"msgtype": kind, kind: {"media_id": media_id}}


def _body_field(receipt: dict[str, object], name: str) -> str:
    body = receipt.get("body")
    value = body.get(name) if isinstance(body, dict) else None
    if not isinstance(value, str) or not value:
        raise ProviderPayloadError(ERR_UPLOAD_FAILED)
    return value


def _key(aeskey: str) -> bytes:
    try:
        key = base64.b64decode(aeskey + "=" * (-len(aeskey) % 4))
    except (binascii.Error, ValueError) as error:
        raise ProviderPayloadError(ERR_ATTACHMENT_INVALID) from error
    if len(key) != _AES_KEY_BYTES:
        raise ProviderPayloadError(ERR_ATTACHMENT_INVALID)
    return key


def _ref(message_id: str, index: int, kind: str, resource: object) -> AttachmentRef | None:
    if not isinstance(resource, dict):
        return None
    url = resource.get("url")
    aeskey = resource.get("aeskey")
    if not isinstance(url, str) or not url or not isinstance(aeskey, str) or not aeskey:
        return None
    name = resource.get("filename") or resource.get("file_name")
    return AttachmentRef(
        # Deterministic, so a redelivered callback does not hand the Host a second copy.
        attachment_id=f"wecom-{kind}-{message_id}-{index}"[:128],
        handle={"kind": kind, "url": url, "aeskey": aeskey},
        name=name if isinstance(name, str) and name else _DEFAULT_NAMES[kind],
        mime_type=_DEFAULT_MIMES[kind],
    )
