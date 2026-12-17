"""多模态图片 payload 处理与对照组（image payload store）。

把"原图 → 压缩 → base64 data URL"的全部逻辑从 `message_builder.py` 抽出，
避免后者继续膨胀；同时新增**数据层对照组**：把每张原图到压缩后 base64 文件
的映射落库（`llm_image_payload`），便于追踪"发送给模型的 base64 对应哪张原图"。

口径（对齐 `docs/工程化强制性要求.md` / `docs/工程化落地标准.md`）：

- **压缩规范**：长边最大 `IMAGE_MAX_LONG_EDGE`（1920），单图 base64 体积必须
  ≤ `IMAGE_MAX_B64_BYTES`（5MB）；命不中则继续降质量 / 缩边，最终仍超限则
  **跳过该图并记录 skip_reason**（不再像旧版兜底输出超限大图）。
- **统一输出** `data:image/jpeg;base64,...`，减少 PNG/WebP 大图不可控问题；
  仅在无 PIL / 解码失败时回退保留原 mime。
- **路径来源**：缓存目录来自 Host 经 `/api/v1/settings/scope` 下发的
  `config.user_root`（回退 `config.cache_dir`）；未下发 scope 时**不写用户
  目录**，仅在内存压缩后返回 data URL（结构化跳过持久化）。
- **持久化边界**：base64 大对象**只落文件**（`{user_root}/image_payloads/
  {thread_id}/{sha}-{profile}.b64`），SQLite（复用 `llm_usage.db`）只存元
  数据与文件路径。该功能新增独立表 + 独立目录，回滚时可停止写入并清理目录，
  不影响 `user.db` 与会话正文。
- **脱敏**：对照表 / 日志不记录 base64 正文，只记 sha256 / 尺寸 / 大小 /
  状态 / skip_reason / thread_id / stream_id。
"""

from __future__ import annotations

import base64
import hashlib
import io
import logging
from typing import TYPE_CHECKING, NamedTuple

from .contracts import ImageAttachment
from .image_path_guard import image_path_in_scope, rejection_reason, resolve_allowed_image_path
from .image_payload_blocks import image_block_from_data_url
from .image_payload_persistence import (
    B64_FILE_SUFFIX,
    IMAGE_CACHE_DIRNAME,  # noqa: F401 - compatibility export
    IMAGE_PAYLOAD_TABLE,
    SKIP_NOT_A_FILE,
    SKIP_OVER_BUDGET,
    SKIP_READ_ERROR,
    STATUS_OK,
    STATUS_SKIPPED,
)
from .image_payload_persistence import first_cached_data_url as _first_cached_data_url
from .image_payload_persistence import image_cache_dir as _image_cache_dir
from .image_payload_persistence import record_payload as _record_payload

if TYPE_CHECKING:
    from PIL.Image import Image as PILImage

logger = logging.getLogger(__name__)

# ── 压缩规范常量（单一来源，业务逻辑只引用常量，禁止散落魔法值）──────────
IMAGE_MAX_LONG_EDGE = 1920
IMAGE_MAX_B64_BYTES = 5 * 1024 * 1024  # 单图 base64 上限：5 MB
TOTAL_IMAGE_BUDGET = 15_000_000  # 多图整批保护上限（base64 字节）
# 整个请求（当前轮 + 全部历史轮）用户附件图片的总额（base64 字节）。与单条消息同值：
# 当前轮先分配，不会比单条规则更紧；上游最紧的整请求上限是 Bedrock 的 20MB（Claude Platform
# on AWS / Foundry 32MB、DAB 请求体 64MiB），15MB 给正文与工具截图回放留出余量。
REQUEST_IMAGE_BUDGET = TOTAL_IMAGE_BUDGET

# 压缩阶梯：先固定尺寸降质量，命不中再按长边阶梯缩小、每档固定质量编码。
_QUALITY_LADDER: tuple[int, ...] = (85, 70, 55, 40)
_EDGE_LADDER: tuple[int, ...] = (1600, 1280, 960, 640)
_DOWNSCALE_QUALITY = 45

# 无 PIL / 解码失败时直接读原始字节的硬上限：原始文件超过该值直接放弃，
# 避免一次读入超大文件导致 sidecar OOM。
_FALLBACK_RAW_MAX_BYTES = 20 * 1024 * 1024

# profile 标签编码进缓存文件名：压缩规范变化时旧缓存自动失效，不被错误复用。
_PROFILE_TAG = f"e{IMAGE_MAX_LONG_EDGE}-b{IMAGE_MAX_B64_BYTES}"

_JPEG_DATA_URL_PREFIX = "data:image/jpeg;base64,"


class _EncodeResult(NamedTuple):
    """一次成功压缩的产物：data URL + base64 正文 + 编码后尺寸/mime。"""

    data_url: str
    b64: str
    encoded_mime: str
    encoded_width: int
    encoded_height: int


# ── 纯压缩函数（无 IO 副作用，便于单测）──────────────────────────────────
def _normalize_to_rgb(img: PILImage) -> PILImage:
    """把任意 PIL 图像统一转成 RGB；含透明通道时铺白底，避免 JPEG 编码报错。"""
    from PIL import Image

    if img.mode in ("RGBA", "P", "LA"):
        background = Image.new("RGB", img.size, (255, 255, 255))
        background.paste(img, mask=img.split()[-1] if img.mode != "P" else None)
        return background
    if img.mode != "RGB":
        return img.convert("RGB")
    return img


def _resize_to_long_edge(img: PILImage, max_edge: int) -> PILImage:
    """长边超过 `max_edge` 时按比例缩小；否则原图直接返回。"""
    from PIL import Image

    width, height = img.size
    long_edge = max(width, height)
    if long_edge <= max_edge:
        return img
    ratio = max_edge / long_edge
    return img.resize((int(width * ratio), int(height * ratio)), Image.LANCZOS)


def _encode_jpeg_b64(img: PILImage, quality: int) -> str:
    """JPEG 编码 + `optimize=True` + base64，返回 ASCII 串。"""
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=quality, optimize=True)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _compress_to_jpeg_b64(img: PILImage) -> _EncodeResult | None:
    """resize → 质量阶梯 → 长边阶梯，命中 5MB 预算返回结果；全部失败返回 None。

    与旧实现的关键差异：**不再兜底输出超限大图**。命不中 `IMAGE_MAX_B64_BYTES`
    就返回 None，由调用方记 `SKIP_OVER_BUDGET` 并跳过该图，保证发送的 base64
    严格 ≤ `IMAGE_MAX_B64_BYTES`（工程化要求）。
    """
    img = _normalize_to_rgb(img)
    img = _resize_to_long_edge(img, IMAGE_MAX_LONG_EDGE)

    for quality in _QUALITY_LADDER:
        b64 = _encode_jpeg_b64(img, quality)
        if len(b64) <= IMAGE_MAX_B64_BYTES:
            w, h = img.size
            return _EncodeResult(_JPEG_DATA_URL_PREFIX + b64, b64, "image/jpeg", w, h)

    for max_edge in _EDGE_LADDER:
        scaled = _resize_to_long_edge(img, max_edge)
        b64 = _encode_jpeg_b64(scaled, _DOWNSCALE_QUALITY)
        if len(b64) <= IMAGE_MAX_B64_BYTES:
            w, h = scaled.size
            return _EncodeResult(_JPEG_DATA_URL_PREFIX + b64, b64, "image/jpeg", w, h)

    return None


def _fallback_encode(raw: bytes, mime_type: str) -> _EncodeResult | None:
    """无 PIL / 解码失败时的兜底：直接 base64 原始字节并校验 ≤ `IMAGE_MAX_B64_BYTES`。

    两道硬上限：原始字节 > `_FALLBACK_RAW_MAX_BYTES` 直接放弃；base64 >
    `IMAGE_MAX_B64_BYTES` 也放弃（保持单图 base64 上限不变量）。尺寸未知记 0。
    """
    if len(raw) > _FALLBACK_RAW_MAX_BYTES:
        return None
    b64 = base64.b64encode(raw).decode("ascii")
    if len(b64) > IMAGE_MAX_B64_BYTES:
        return None
    return _EncodeResult(f"data:{mime_type};base64,{b64}", b64, mime_type, 0, 0)


def _encode_image_bytes(raw: bytes, mime_type: str) -> tuple[_EncodeResult | None, tuple[int, int]]:
    """把原始图像字节压缩为 ≤ `IMAGE_MAX_B64_BYTES`（5MB）的 data URL。

    返回 `(encode_result_or_None, (original_width, original_height))`。任何 PIL
    异常都退回 `_fallback_encode`，保证单张坏图不会让整批失败；原始尺寸取不到
    时返回 (0, 0)。
    """
    try:
        from PIL import Image
    except ImportError:
        # 无 PIL 时只能原样 base64,raw 超过 base64 上限(约 3.75MB 原始字节对应
        # 5MB base64)的图必被跳过——这是打包配置错误(sidecar 未携带 pillow),
        # 必须可观测,不能静默。
        logger.warning(
            "PIL unavailable: image compression disabled; raw images over %d base64 bytes will be skipped",
            IMAGE_MAX_B64_BYTES,
        )
        return _fallback_encode(raw, mime_type), (0, 0)

    try:
        probe = Image.open(io.BytesIO(raw))
        probe.verify()  # PIL 推荐：verify 后必须重新 open。
        img = Image.open(io.BytesIO(raw))
        original_size = img.size
        return _compress_to_jpeg_b64(img), (original_size[0], original_size[1])
    except Exception:
        return _fallback_encode(raw, mime_type), (0, 0)


def resolve_image_data_url(
    att: ImageAttachment,
    *,
    thread_id: str = "",
    stream_id: str = "",
    model_key: str = "",
) -> str | None:
    """把一张图片附件解析为可直接发送的 base64 data URL。

    流程：
    1. 读取原始字节，计算 sha256；
    2. 若 scope 已下发，命中 `{sha}-{profile}.b64` 缓存则直接复用（不重复压缩）；
    3. 否则压缩到 ≤ `IMAGE_MAX_B64_BYTES`；命中则写缓存 + 落对照组，未命中记 skip 并返回 None；
    4. 路径须落在宿主下发根内（Q161⑧，见 image_path_guard），根外连缓存映射也不查；
       scope 未下发时 fail-closed 拒读。

    返回 data URL 字符串；图片不可读或压不进单图预算时返回 None（调用方跳过）。
    """
    in_scope = image_path_in_scope(att.path)
    cached_first = _first_cached_data_url(att, thread_id=thread_id, log=logger) if in_scope else None
    if cached_first:
        return cached_first

    source = resolve_allowed_image_path(att.path) if in_scope else None
    if source is None:
        _record_payload(
            thread_id=thread_id,
            stream_id=stream_id,
            model_key=model_key,
            att=att,
            source_size_bytes=0,
            source_sha256="",
            original_width=0,
            original_height=0,
            encoded=None,
            base64_path="",
            status=STATUS_SKIPPED,
            skip_reason=rejection_reason(att.path, not_a_file=SKIP_NOT_A_FILE),
        )
        return None

    try:
        raw = source.read_bytes()
    except OSError:
        _record_payload(
            thread_id=thread_id,
            stream_id=stream_id,
            model_key=model_key,
            att=att,
            source_size_bytes=0,
            source_sha256="",
            original_width=0,
            original_height=0,
            encoded=None,
            base64_path="",
            status=STATUS_SKIPPED,
            skip_reason=SKIP_READ_ERROR,
        )
        return None

    source_size = len(raw)
    source_sha = hashlib.sha256(raw).hexdigest()

    cache_dir = _image_cache_dir(thread_id)
    cache_file = cache_dir / f"{source_sha}-{_PROFILE_TAG}{B64_FILE_SUFFIX}" if cache_dir else None

    # 缓存命中：直接复用已压缩的 data URL，不重复压缩、不重复落库。
    if cache_file is not None and cache_file.is_file():
        try:
            cached = cache_file.read_text(encoding="ascii").strip()
            if cached:
                return cached
        except OSError:
            logger.debug("Failed to read image payload cache")

    encoded, (orig_w, orig_h) = _encode_image_bytes(raw, att.mime_type)
    if encoded is None:
        logger.warning(
            "Image attachment skipped (over budget): name=%s size=%d bytes; the model will NOT receive this image",
            att.name or att.path,
            source_size,
        )
        _record_payload(
            thread_id=thread_id,
            stream_id=stream_id,
            model_key=model_key,
            att=att,
            source_size_bytes=source_size,
            source_sha256=source_sha,
            original_width=orig_w,
            original_height=orig_h,
            encoded=None,
            base64_path="",
            status=STATUS_SKIPPED,
            skip_reason=SKIP_OVER_BUDGET,
        )
        return None

    base64_path = ""
    if cache_file is not None:
        try:
            # 缓存文件直接落 ready-to-send 的 data URL（含前缀），命中时零拼接复用。
            cache_file.write_text(encoded.data_url, encoding="ascii")
            base64_path = str(cache_file)
        except OSError:
            logger.debug("Failed to write image payload cache")

    _record_payload(
        thread_id=thread_id,
        stream_id=stream_id,
        model_key=model_key,
        att=att,
        source_size_bytes=source_size,
        source_sha256=source_sha,
        original_width=orig_w,
        original_height=orig_h,
        encoded=encoded,
        base64_path=base64_path,
        status=STATUS_OK,
    )
    return encoded.data_url


__all__ = [
    "IMAGE_MAX_LONG_EDGE",
    "IMAGE_MAX_B64_BYTES",
    "TOTAL_IMAGE_BUDGET",
    "REQUEST_IMAGE_BUDGET",
    "IMAGE_PAYLOAD_TABLE",
    "IMAGE_CACHE_DIRNAME",
    "STATUS_OK",
    "STATUS_SKIPPED",
    "SKIP_NOT_A_FILE",
    "SKIP_READ_ERROR",
    "SKIP_OVER_BUDGET",
    "resolve_image_data_url",
    "image_block_from_data_url",
]
