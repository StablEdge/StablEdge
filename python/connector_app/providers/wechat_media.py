"""微信 CDN 的字节两向搬运：入站下载解密，出站加密上传。

微信不像飞书那样"上传换个 key 就完事"——媒体字节是**客户端自己加密**后放进 CDN 的，服务端
只转发密文。因此这一层要做三件别处没有的事：

* **AES-128-ECB + PKCS7**。出站密钥由我们随机生成，入站密钥随消息下发。
* **两种 key 编码并存**。``getuploadurl`` 请求里是 32 字符 hex；消息里的 ``aes_key`` 是
  ``base64(那 32 个 hex 字符)``，而 ``image_item.aeskey`` 又是裸 hex。三种形状都要认，认错
  的表现不是报错而是解出一堆乱码。
* **上传是两段式**：先 ``getuploadurl`` 换预签名参数，再把密文 POST 给 CDN，下载参数在**响应
  头** ``x-encrypted-param`` 里，不在 body。

尺寸字段有个反直觉之处：图片/视频报的是**密文**大小，文件报的是**明文**大小。这不是笔误，
是服务端两处的定义就不同。
"""

import base64
import hashlib
import re
import secrets
import urllib.parse

from connector_app.providers.base import AttachmentRef, ProviderPayloadError
from connector_app.providers.wechat_api import CDN_BASE_URL, ITEM_FILE, ITEM_IMAGE, ITEM_VIDEO
from connector_app.transport import BinaryResponse, ConnectorTransport

#: PKCS7 的块大小，也是 AES 的块大小。
BLOCK_BYTES = 16
#: 入站单个媒体的上限，与官方客户端一致；再大的宿主装配台也收不下。
MAX_MEDIA_BYTES = 32 * 1024 * 1024
#: 密文里带下载参数的响应头。
ENCRYPTED_PARAM_HEADER = "x-encrypted-param"

_HEX_32 = re.compile(r"^[0-9a-fA-F]{32}$")

#: 常见图片的魔数 → (后缀, mime)。微信的图片消息不带文件名，靠内容认。
_IMAGE_SIGNATURES: tuple[tuple[bytes, str, str], ...] = (
    (b"\x89PNG\r\n\x1a\n", ".png", "image/png"),
    (b"\xff\xd8\xff", ".jpg", "image/jpeg"),
    (b"GIF87a", ".gif", "image/gif"),
    (b"GIF89a", ".gif", "image/gif"),
    (b"RIFF", ".webp", "image/webp"),
)


def parse_aes_key(raw: str) -> bytes:
    """把 ``aes_key`` 的三种写法都收敛成 16 字节。

    顺序有讲究：先试 base64，因为 32 个 hex 字符本身也是合法的 base64 输入（会解出 24 字
    节），所以必须按**解出来的长度**再判一次，而不是按输入长度猜。
    """
    text = (raw or "").strip()
    if not text:
        raise ProviderPayloadError("CHANNEL_ATTACHMENT_INVALID")
    if _HEX_32.match(text):
        return bytes.fromhex(text)
    try:
        decoded = base64.b64decode(text, validate=True)
    except (ValueError, TypeError) as error:
        raise ProviderPayloadError("CHANNEL_ATTACHMENT_INVALID") from error
    if len(decoded) == BLOCK_BYTES:
        return decoded
    ascii_form = decoded.decode("ascii", errors="ignore")
    if _HEX_32.match(ascii_form):
        return bytes.fromhex(ascii_form)
    raise ProviderPayloadError("CHANNEL_ATTACHMENT_INVALID")


def outbound_aes_key(key: bytes) -> str:
    """消息体里的 ``aes_key`` 形状：``base64(32 个 hex 字符)``。

    不是 ``base64(原始 16 字节)``——服务端两边都能存，但官方客户端发的是前者，而入站解析
    要按同一套规则回读。
    """
    return base64.b64encode(key.hex().encode("ascii")).decode("ascii")


def new_aes_key() -> bytes:
    return secrets.token_bytes(BLOCK_BYTES)


def encrypted_size(raw_size: int) -> int:
    """PKCS7 之后的长度。明文正好是 16 的倍数时也会多出整整一块，这是标准行为。"""
    return ((raw_size + 1 + BLOCK_BYTES - 1) // BLOCK_BYTES) * BLOCK_BYTES


def encrypt(plaintext: bytes, key: bytes) -> bytes:
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

    padding = BLOCK_BYTES - (len(plaintext) % BLOCK_BYTES)
    padded = plaintext + bytes([padding]) * padding
    encryptor = Cipher(algorithms.AES(key), modes.ECB()).encryptor()
    return encryptor.update(padded) + encryptor.finalize()


def decrypt(ciphertext: bytes, key: bytes) -> bytes:
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

    if not ciphertext or len(ciphertext) % BLOCK_BYTES:
        raise ProviderPayloadError("CHANNEL_ATTACHMENT_INVALID")
    decryptor = Cipher(algorithms.AES(key), modes.ECB()).decryptor()
    padded = decryptor.update(ciphertext) + decryptor.finalize()
    padding = padded[-1]
    if not 1 <= padding <= BLOCK_BYTES or padded[-padding:] != bytes([padding]) * padding:
        # 填充不对通常意味着密钥选错了（三种编码认错一种就长这样），而不是数据损坏。
        raise ProviderPayloadError("CHANNEL_ATTACHMENT_INVALID")
    return padded[:-padding]


def upload_body(
    *,
    filekey: str,
    media_type: int,
    to_user_id: str,
    plaintext: bytes,
    aes_key: bytes,
) -> dict[str, object]:
    """``getuploadurl`` 的请求体。

    ``rawfilemd5`` 是**明文**的 md5：服务端用它做去重与完整性，算成密文的会被拒。
    ``no_need_thumb`` 恒为真——缩略图通路在协议里存在，但官方客户端从不走，我们也不猜它的
    映射规则（猜错的表现是对方收到一张打不开的图）。
    """
    return {
        "filekey": filekey,
        "media_type": media_type,
        "to_user_id": to_user_id,
        "rawsize": len(plaintext),
        "rawfilemd5": hashlib.md5(plaintext, usedforsecurity=False).hexdigest(),
        "filesize": encrypted_size(len(plaintext)),
        "no_need_thumb": True,
        "aeskey": aes_key.hex(),
    }


def new_filekey() -> str:
    return secrets.token_bytes(BLOCK_BYTES).hex()


async def cdn_upload(
    transport: ConnectorTransport,
    *,
    upload_full_url: str,
    upload_param: str,
    filekey: str,
    ciphertext: bytes,
) -> str:
    """把密文 POST 给 CDN，返回后续下载要用的 ``encrypt_query_param``。

    ``upload_full_url`` 优先：服务端给的那条 URL 已经包含全部参数，本地拼接只是它给不出时
    的兜底。上传成功的标志在响应头里，body 是空的。
    """
    endpoint = upload_full_url or (
        f"{CDN_BASE_URL}/upload"
        f"?encrypted_query_param={urllib.parse.quote(upload_param, safe='')}"
        f"&filekey={urllib.parse.quote(filekey, safe='')}"
    )
    response = await transport.post_bytes(
        endpoint=endpoint,
        headers={"content-type": "application/octet-stream"},
        data=ciphertext,
    )
    if not (200 <= response.status < 300):
        raise ProviderPayloadError(f"CHANNEL_PROVIDER_WECHAT_CDN_UPLOAD_{response.status}")
    param = response.headers.get(ENCRYPTED_PARAM_HEADER, "")
    if not param:
        raise ProviderPayloadError("CHANNEL_PROVIDER_WECHAT_CDN_UPLOAD_NO_PARAM")
    return param


def download_endpoint(handle: dict[str, str]) -> str:
    full_url = handle.get("full_url", "")
    if full_url:
        return full_url
    param = handle.get("encrypt_query_param", "")
    return f"{CDN_BASE_URL}/download?encrypted_query_param={urllib.parse.quote(param, safe='')}"


def decode_download(response: BinaryResponse, handle: dict[str, str]) -> bytes:
    """CDN 响应 → 明文字节。

    没有 key 的图片按明文处理：官方客户端就是这样，且那种消息确实存在（服务端侧转码过的
    图）。其它类型没有 key 就没法读，与其交出一堆乱码不如说不支持。
    """
    if not (200 <= response.status < 300) or not response.data:
        raise ProviderPayloadError("CHANNEL_PROVIDER_WECHAT_CDN_DOWNLOAD_FAILED")
    if len(response.data) > MAX_MEDIA_BYTES:
        raise ProviderPayloadError("CHANNEL_ATTACHMENT_TOO_LARGE")
    raw_key = handle.get("aes_key", "")
    if not raw_key:
        if handle.get("kind") != "image":
            raise ProviderPayloadError("CHANNEL_ATTACHMENT_UNSUPPORTED")
        return response.data
    return decrypt(response.data, parse_aes_key(raw_key))


def outbound_item(*, media_type: int, encrypt_query_param: str, aes_key: bytes, **sizes: object) -> dict[str, object]:
    """出站消息里的那一个 ``item``。

    ``encrypt_type`` 恒为 1，三种媒体都一样。尺寸字段的口径见模块开头：图片/视频是密文大
    小，文件是明文大小的**字符串**。
    """
    media = {
        "encrypt_query_param": encrypt_query_param,
        "aes_key": outbound_aes_key(aes_key),
        "encrypt_type": 1,
    }
    if media_type == ITEM_IMAGE:
        return {"type": ITEM_IMAGE, "image_item": {"media": media, "mid_size": sizes["cipher_size"]}}
    if media_type == ITEM_VIDEO:
        return {"type": ITEM_VIDEO, "video_item": {"media": media, "video_size": sizes["cipher_size"]}}
    return {
        "type": ITEM_FILE,
        "file_item": {
            "media": media,
            "file_name": sizes["name"],
            "len": str(sizes["raw_size"]),
        },
    }


def image_shape(data: bytes) -> tuple[str, str]:
    """图片字节 → ``(文件名, mime)``。

    微信的图片消息不带文件名，而宿主是**按后缀**判断"这是不是该交给视觉模型的图"。猜错后缀
    的代价不是显示难看，是模型根本看不到这张图，所以按魔数认而不是一律叫 ``.jpg``。
    """
    for signature, suffix, mime in _IMAGE_SIGNATURES:
        if data.startswith(signature):
            return f"image{suffix}", mime
    return "image.jpg", "image/jpeg"


def refs_from_items(message_id: str, items: list[dict[str, object]]) -> list[AttachmentRef]:
    """一条入站消息指向的 CDN 资源。

    ``attachment_id`` 由 message id 与序号确定性拼出：provider 重投同一条消息时算出同一个
    id，宿主的去重与装配台都不会被灌两份。
    """
    refs: list[AttachmentRef] = []
    for index, item in enumerate(items):
        ref = _ref_from_item(message_id, index, item)
        if ref is not None:
            refs.append(ref)
    return refs


def _ref_from_item(message_id: str, index: int, item: dict[str, object]) -> AttachmentRef | None:
    kind_by_type = {ITEM_IMAGE: "image", ITEM_FILE: "file", ITEM_VIDEO: "video"}
    kind = kind_by_type.get(_int(item.get("type")))
    if kind is None:
        return None
    body = item.get(f"{kind}_item")
    if not isinstance(body, dict):
        return None
    media = body.get("media")
    media = media if isinstance(media, dict) else {}
    param = _text(media.get("encrypt_query_param"))
    full_url = _text(media.get("full_url"))
    if not param and not full_url:
        return None
    # 图片的密钥优先取顶层裸 hex 的 `aeskey`，那是官方客户端的取值顺序。
    aes_key = _text(body.get("aeskey")) or _text(media.get("aes_key"))
    name = _text(body.get("file_name")) if kind == "file" else ""
    return AttachmentRef(
        attachment_id=f"wechat-{kind}-{message_id}-{index}"[:128],
        handle={
            "kind": kind,
            "encrypt_query_param": param,
            "full_url": full_url,
            "aes_key": aes_key,
        },
        name=name,
    )


def _int(value: object) -> int:
    return value if isinstance(value, int) else -1


def _text(value: object) -> str:
    return value if isinstance(value, str) else ""
