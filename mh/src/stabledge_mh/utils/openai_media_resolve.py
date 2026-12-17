"""Resolve OpenAI-style media references (URL, data URL, base64) into Claude Messages source material."""

from __future__ import annotations

import asyncio
import base64
import binascii
import ipaddress
import os
import re
import socket
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlparse

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException

MediaFetchPolicy = Literal["reject_url", "pass_url", "download_to_base64"]

IMAGE_MIME_TYPES: frozenset[str] = frozenset(
    {
        "image/jpeg",
        "image/png",
        "image/gif",
        "image/webp",
    }
)

DOCUMENT_MIME_TYPES: frozenset[str] = frozenset(
    {
        "application/pdf",
    }
)

_EXT_TO_MIME: dict[str, str] = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
}


@dataclass
class ResolvedMedia:
    """
    Normalized media payload after URL/data/base64 resolution.

    :ivar media_type: lowercase MIME type string.
    :ivar data_b64: base64 payload when ``source_type`` is ``base64``.
    :ivar url: HTTPS URL when ``source_type`` is ``url``.
    :ivar filename: optional hint for MIME sniffing of raw base64.
    :ivar source_type: whether downstream should embed base64 or pass URL.
    """

    media_type: str
    data_b64: str | None = None
    url: str | None = None
    filename: str | None = None
    source_type: Literal["base64", "url"] = "base64"


def read_media_fetch_policy() -> MediaFetchPolicy:
    """
    Read ``MEDIA_FETCH_POLICY`` (or legacy ``MEDIA_DOWNLOAD_TO_BASE64``) from env.

    :return: ``reject_url``, ``pass_url``, or ``download_to_base64``.
    """
    explicit = (os.getenv("MEDIA_FETCH_POLICY") or "").strip().lower()
    if explicit in ("reject_url", "pass_url", "download_to_base64"):
        return explicit  # type: ignore[return-value]
    if os.getenv("MEDIA_DOWNLOAD_TO_BASE64", "").lower() in ("1", "true", "yes"):
        return "download_to_base64"
    return "pass_url"


def read_media_max_bytes() -> int:
    """
    Maximum download size for remote media fetches.

    :return: positive byte cap from ``MEDIA_MAX_BYTES`` with safe default.
    """
    raw = os.getenv("MEDIA_MAX_BYTES", str(10 * 1024 * 1024))
    try:
        return max(1, int(raw))
    except ValueError:
        return 10 * 1024 * 1024


def read_media_fetch_timeout_seconds() -> float:
    """
    HTTP timeout for downloading remote media references.

    :return: seconds as float, minimum 1.0.
    """
    raw = os.getenv("MEDIA_FETCH_TIMEOUT_SECONDS", "10")
    try:
        return max(1.0, float(raw))
    except ValueError:
        return 10.0


def read_media_allow_private_ip() -> bool:
    """
    Whether SSRF checks permit RFC1918/loopback targets (dev-only by default).

    :return: true when ``MEDIA_ALLOW_PRIVATE_IP`` is truthy.
    """
    return os.getenv("MEDIA_ALLOW_PRIVATE_IP", "").lower() in ("1", "true", "yes")


def read_image_min_edge_px() -> int:
    """
    Minimum width/height in pixels for decoded raster images.

    :return: pixel edge length from env with default 28.
    """
    raw = os.getenv("MEDIA_IMAGE_MIN_EDGE", "28")
    try:
        return max(1, int(raw))
    except ValueError:
        return 28


def read_image_max_edge_px() -> int:
    """
    Maximum width/height in pixels for decoded raster images.

    :return: pixel edge cap from env with default 8000.
    """
    raw = os.getenv("MEDIA_IMAGE_MAX_EDGE", "8000")
    try:
        return max(1, int(raw))
    except ValueError:
        return 8000


def read_image_max_decoded_bytes() -> int:
    """
    Maximum decoded image bytes (Bedrock-style ~3.75 MB default).

    :return: byte cap from ``MEDIA_IMAGE_MAX_DECODED_BYTES``.
    """
    raw = os.getenv("MEDIA_IMAGE_MAX_DECODED_BYTES", str(3_750_000))
    try:
        return max(1024, int(raw))
    except ValueError:
        return 3_750_000


def _png_dimensions(data: bytes) -> tuple[int, int] | None:
    """
    Parse width/height from PNG IHDR when magic bytes match.

    :param data: raw file bytes.
    :return: ``(width, height)`` or ``None`` when not a PNG.
    """
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    if data[12:16] != b"IHDR":
        return None
    w = int.from_bytes(data[16:20], "big")
    h = int.from_bytes(data[20:24], "big")
    return (w, h)


def _gif_dimensions(data: bytes) -> tuple[int, int] | None:
    """
    Parse logical screen dimensions from GIF header.

    :param data: raw file bytes.
    :return: ``(width, height)`` or ``None``.
    """
    if len(data) < 10 or data[:6] not in (b"GIF87a", b"GIF89a"):
        return None
    w = int.from_bytes(data[6:8], "little")
    h = int.from_bytes(data[8:10], "little")
    return (w, h)


def _jpeg_dimensions(data: bytes) -> tuple[int, int] | None:
    """
    Scan JPEG markers for SOF frame dimensions.

    :param data: raw JPEG bytes.
    :return: ``(width, height)`` or ``None`` when not parseable.
    """
    if len(data) < 2 or data[0:2] != b"\xff\xd8":
        return None
    i = 2
    while i < len(data):
        if data[i] != 0xFF:
            i += 1
            continue
        while i < len(data) and data[i] == 0xFF:
            i += 1
        if i >= len(data):
            return None
        marker = data[i]
        i += 1
        if marker in (0xD8, 0xD9):
            continue
        if i + 1 >= len(data):
            return None
        seg_len = int.from_bytes(data[i : i + 2], "big")
        if seg_len < 2 or i + seg_len > len(data):
            return None
        if marker in (
            0xC0,
            0xC1,
            0xC2,
            0xC3,
            0xC5,
            0xC6,
            0xC7,
            0xC9,
            0xCA,
            0xCB,
            0xCD,
            0xCE,
            0xCF,
        ):
            if i + 7 > len(data):
                return None
            h = int.from_bytes(data[i + 3 : i + 5], "big")
            w = int.from_bytes(data[i + 5 : i + 7], "big")
            return (w, h)
        i += seg_len
    return None


def _webp_dimensions(data: bytes) -> tuple[int, int] | None:
    """
    Parse VP8/VP8L chunk headers for WebP dimensions.

    :param data: raw WebP bytes.
    :return: ``(width, height)`` or ``None``.
    """
    if len(data) < 30 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        return None
    pos = 12
    while pos + 8 <= len(data):
        tag = data[pos : pos + 4]
        size = int.from_bytes(data[pos + 4 : pos + 8], "little")
        chunk_end = pos + 8 + size
        if chunk_end > len(data):
            return None
        payload = data[pos + 8 : chunk_end]
        if tag == b"VP8 " and len(payload) >= 10 and payload[:3] == b"\x9d\x01\x2a":
            w = int.from_bytes(payload[6:8], "little") & 0x3FFF
            h = int.from_bytes(payload[8:10], "little") & 0x3FFF
            return (w, h)
        if tag == b"VP8L" and len(payload) >= 5 and payload[0] == 0x2F:
            bits = int.from_bytes(payload[1:5], "little")
            w = (bits & 0x3FFF) + 1
            h = ((bits >> 14) & 0x3FFF) + 1
            return (w, h)
        pos = chunk_end + (size % 2)
    return None


def read_raster_image_dimensions(data: bytes, media_type: str) -> tuple[int, int] | None:
    """
    Dispatch to format-specific dimension parsers based on MIME type.

    :param data: decoded image bytes.
    :param media_type: MIME type string (may include parameters).
    :return: dimensions or ``None`` for unsupported types.
    """
    mt = media_type.split(";")[0].strip().lower()
    if mt == "image/png":
        return _png_dimensions(data)
    if mt == "image/jpeg":
        return _jpeg_dimensions(data)
    if mt == "image/gif":
        return _gif_dimensions(data)
    if mt == "image/webp":
        return _webp_dimensions(data)
    return None


def enforce_decoded_image_constraints(raw_bytes: bytes, media_type: str) -> None:
    """
    Reject oversized or trivially small images that upstream vision APIs reject.

    :param raw_bytes: decoded raster bytes.
    :param media_type: MIME type for dimension parsing.
    :raises ValidationException: when limits are violated.
    """
    mt = media_type.split(";")[0].strip().lower()
    if mt not in IMAGE_MIME_TYPES:
        return
    max_b = read_image_max_decoded_bytes()
    if len(raw_bytes) > max_b:
        raise ValidationException(
            f"image exceeds max decoded size ({max_b} bytes); "
            "Bedrock limits images to about 3.75 MB",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    dims = read_raster_image_dimensions(raw_bytes, media_type)
    if dims is None:
        return
    w, h = dims
    lo = read_image_min_edge_px()
    hi = read_image_max_edge_px()
    if w < lo or h < lo or w > hi or h > hi:
        raise ValidationException(
            f"image dimensions {w}x{h}px are outside allowed range "
            f"(each edge must be between {lo} and {hi}px). "
            "Tiny placeholder images (e.g. 1x1) are rejected because "
            "Amazon Bedrock often returns ValidationException: Could not process image.",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )


def classify_media_type(media_type: str) -> Literal["image", "document"]:
    """
    Map a MIME type to Claude block family ``image`` or ``document``.

    :param media_type: MIME string (parameters stripped).
    :return: high-level media kind.
    :raises ValidationException: for unsupported MIME types.
    """
    mt = media_type.split(";")[0].strip().lower()
    if mt in IMAGE_MIME_TYPES:
        return "image"
    if mt in DOCUMENT_MIME_TYPES:
        return "document"
    raise ValidationException(
        f"unsupported media type for Messages API media: {media_type}",
        code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
        status_code=422,
    )


def to_claude_source(media: ResolvedMedia) -> dict[str, str]:
    """
    Build a Claude ``source`` object from resolved media.

    :param media: :class:`ResolvedMedia` after policy-aware resolution.
    :return: ``{"type": "url", "url": ...}`` or base64 source dict.
    :raises ValidationException: when required fields are missing.
    """
    if media.source_type == "url":
        if not media.url:
            raise ValidationException(
                "resolved media URL is empty",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            )
        return {"type": "url", "url": media.url}
    if not media.data_b64 or not media.media_type:
        raise ValidationException(
            "resolved media is missing base64 payload or media_type",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    return {
        "type": "base64",
        "media_type": media.media_type,
        "data": media.data_b64,
    }


def build_claude_media_block(
    kind: Literal["image", "document"], media: ResolvedMedia
) -> dict[str, object]:
    """
    Wrap :func:`to_claude_source` in a Claude ``image`` or ``document`` block.

    :param kind: block type to emit.
    :param media: resolved payload for the ``source`` field.
    :return: content block dict for ``messages[].content``.
    """
    return {"type": kind, "source": to_claude_source(media)}


def parse_data_url(data_url: str) -> tuple[str, str]:
    """
    Split a ``data:mime;base64,...`` URL into MIME type and validated base64 payload.

    :param data_url: full data URL string.
    :return: ``(media_type, base64_payload_without_whitespace)``.
    :raises ValidationException: for malformed data URLs.
    """
    s = data_url.strip()
    if not s.lower().startswith("data:"):
        raise ValidationException(
            "invalid data URL",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    try:
        header, b64 = s.split(",", 1)
    except ValueError as exc:
        raise ValidationException(
            "invalid data URL: missing comma separator",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        ) from exc
    meta = header[5:]
    if ";base64" not in meta.lower():
        raise ValidationException(
            "data URL must be base64-encoded",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    mime_part = meta.split(";")[0].strip()
    if not mime_part:
        raise ValidationException(
            "data URL is missing media type",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    media_type = mime_part.lower()
    clean_b64 = normalize_base64_payload(b64)
    return media_type, clean_b64


def normalize_base64_payload(raw: str) -> str:
    """
    Strip whitespace, validate, and return **canonical** RFC 4648 base64 (ASCII).

    Decodes then re-encodes so downstream gateways with stricter parsers receive
    a single deterministic representation (consistent padding / alphabet).

    :param raw: user-supplied base64 (may include newlines).
    :return: canonical base64 string with no whitespace.
    :raises ValidationException: when empty or invalid.
    """
    cleaned = re.sub(r"\s+", "", raw.strip())
    if not cleaned:
        raise ValidationException(
            "empty base64 payload",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    try:
        raw_bytes = base64.b64decode(cleaned, validate=True)
    except binascii.Error as exc:
        raise ValidationException(
            "invalid base64 data",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        ) from exc
    return base64.b64encode(raw_bytes).decode("ascii")


def infer_media_type_from_filename(filename: str | None) -> str | None:
    """
    Guess MIME type from a filename extension when present.

    :param filename: original filename or ``None``.
    :return: MIME string or ``None`` when extension unknown.
    """
    if not filename:
        return None
    lower = filename.lower()
    for ext, mime in _EXT_TO_MIME.items():
        if lower.endswith(ext):
            return mime
    return None


def infer_media_type_from_url_path(url: str) -> str | None:
    """
    Guess MIME type from URL path extension (``pass_url`` policy helper).

    :param url: HTTPS URL string.
    :return: MIME string or ``None``.
    """
    path = urlparse(url).path.lower()
    for ext, mime in _EXT_TO_MIME.items():
        if path.endswith(ext):
            return mime
    return None


def sniff_media_type_from_bytes(data: bytes) -> str | None:
    """
    Detect common image/PDF formats from magic bytes.

    :param data: first bytes of a downloaded or decoded file.
    :return: MIME type or ``None`` when unrecognized.
    """
    if len(data) >= 4 and data[:4] == b"%PDF":
        return "application/pdf"
    if len(data) >= 8 and data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if len(data) >= 3 and data[:3] == b"GIF":
        return "image/gif"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if len(data) >= 3 and data[0:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    return None


def _ip_blocked(ip: ipaddress.IPv4Address | ipaddress.IPv6Address, allow_private: bool) -> bool:
    """
    Return true when ``ip`` should be blocked for SSRF mitigation.

    :param ip: resolved IP address object.
    :param allow_private: when true, never block private ranges.
    :return: whether the address is disallowed.
    """
    if allow_private:
        return False
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def _host_blocked(host: str, allow_private: bool) -> bool:
    """
    Determine if a hostname literal should be blocked before DNS resolution.

    :param host: hostname from parsed URL.
    :param allow_private: permit localhost/private literals when true.
    :return: true when the host is not acceptable.
    """
    host = host.strip().lower()
    if host == "localhost":
        return not allow_private
    try:
        ip = ipaddress.ip_address(host)
        return _ip_blocked(ip, allow_private)
    except ValueError:
        return False


async def assert_url_host_safe(url: str, allow_private: bool) -> None:
    """
    Validate that ``url`` does not point to disallowed addresses (SSRF guard).

    :param url: absolute HTTP(S) URL.
    :param allow_private: relax checks for RFC1918/loopback when true.
    :raises ValidationException: for missing host, blocked literals, or blocked DNS results.
    """
    parsed = urlparse(url)
    host = parsed.hostname
    if not host:
        raise ValidationException(
            "URL is missing host",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    if _host_blocked(host, allow_private):
        raise ValidationException(
            "URL host is not allowed",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    try:
        ipaddress.ip_address(host)
        return
    except ValueError:
        pass

    loop = asyncio.get_running_loop()

    def _resolve() -> list[str]:
        """
        Resolve hostname to IPv4/IPv6 strings via ``getaddrinfo`` (sync).

        :return: list of IP address strings from successful lookups.
        """
        infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
        ips: list[str] = []
        for fam, *_rest, sockaddr in infos:
            if fam not in (socket.AF_INET, socket.AF_INET6):
                continue
            addr = sockaddr[0]
            if isinstance(addr, str):
                ips.append(addr)
        return ips

    try:
        ip_strings = await loop.run_in_executor(None, _resolve)
    except OSError as exc:
        raise ValidationException(
            f"could not resolve URL host: {exc}",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        ) from exc

    for ip_s in ip_strings:
        try:
            ip = ipaddress.ip_address(ip_s)
        except ValueError:
            continue
        if _ip_blocked(ip, allow_private):
            raise ValidationException(
                "URL resolves to a disallowed address",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            )


def _require_https(url: str) -> None:
    """
    Ensure remote media URLs use HTTPS only.

    :param url: candidate URL.
    :raises ValidationException: when scheme is not ``https``.
    """
    parsed = urlparse(url)
    if parsed.scheme.lower() != "https":
        raise ValidationException(
            "only https URLs are supported for remote media",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )


async def fetch_url_as_base64(
    url: str,
    *,
    max_bytes: int,
    timeout_seconds: float,
    allow_private_ip: bool,
) -> tuple[str, str]:
    """
    Download ``url`` with size limits and return ``(content_type, base64)``.

    :param url: HTTPS media URL.
    :param max_bytes: abort when response exceeds this many bytes.
    :param timeout_seconds: per-request timeout.
    :param allow_private_ip: forwarded to :func:`assert_url_host_safe`.
    :return: detected or header-provided MIME plus base64 body.
    :raises ValidationException: on HTTP errors, timeouts, or oversize payloads.
    """
    _require_https(url)
    await assert_url_host_safe(url, allow_private_ip)
    try:
        import httpx
    except ModuleNotFoundError as exc:
        raise RuntimeError(
            "httpx is required for URL media fetch. Install with pip install httpx."
        ) from exc

    async with httpx.AsyncClient(
        timeout=httpx.Timeout(timeout_seconds),
        follow_redirects=False,
    ) as client:
        try:
            async with client.stream("GET", url) as resp:
                if resp.status_code >= 400:
                    raise ValidationException(
                        f"failed to download URL: HTTP {resp.status_code}",
                        code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                        status_code=422,
                    )
                ctype = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
                total = 0
                chunks: list[bytes] = []
                async for chunk in resp.aiter_bytes():
                    total += len(chunk)
                    if total > max_bytes:
                        raise ValidationException(
                            "downloaded content exceeds size limit",
                            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                            status_code=422,
                        )
                    chunks.append(chunk)
        except httpx.TimeoutException as exc:
            raise ValidationException(
                "URL fetch timed out",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            ) from exc
        except httpx.RequestError as exc:
            raise ValidationException(
                f"URL fetch failed: {exc}",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            ) from exc

    data = b"".join(chunks)
    if not data:
        raise ValidationException(
            "empty response from URL",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    media_type = ctype if ctype else ""
    if not media_type:
        media_type = sniff_media_type_from_bytes(data) or ""
    if not media_type:
        raise ValidationException(
            "could not determine media type from downloaded content",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    if classify_media_type(media_type) == "image":
        enforce_decoded_image_constraints(data, media_type)
    b64 = base64.b64encode(data).decode("ascii")
    return media_type, b64


async def resolve_openai_media_string(
    raw: str,
    *,
    filename: str | None = None,
    policy: MediaFetchPolicy | None = None,
    max_bytes: int | None = None,
    timeout_seconds: float | None = None,
    allow_private_ip: bool | None = None,
) -> ResolvedMedia:
    """
    Resolve OpenAI-style media references to :class:`ResolvedMedia`.

    Supports data URLs, HTTPS URLs (per policy), and raw base64 with optional filename.

    :param raw: user/media reference string.
    :param filename: optional filename hint for MIME inference.
    :param policy: override fetch policy; defaults to env configuration.
    :param max_bytes: override download cap.
    :param timeout_seconds: override HTTP timeout for downloads.
    :param allow_private_ip: override SSRF relaxation flag.
    :return: normalized media descriptor for Claude block construction.
    """
    pol = policy if policy is not None else read_media_fetch_policy()
    lim = max_bytes if max_bytes is not None else read_media_max_bytes()
    timeout = timeout_seconds if timeout_seconds is not None else read_media_fetch_timeout_seconds()
    allow_priv = allow_private_ip if allow_private_ip is not None else read_media_allow_private_ip()

    s = raw.strip()
    if not s:
        raise ValidationException(
            "empty media reference",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )

    if s.lower().startswith("data:"):
        media_type, clean_b64 = parse_data_url(s)
        kind = classify_media_type(media_type)
        raw_bytes = base64.b64decode(clean_b64, validate=True)
        if kind == "image":
            enforce_decoded_image_constraints(raw_bytes, media_type)
        return ResolvedMedia(
            media_type=media_type,
            data_b64=clean_b64,
            filename=filename,
            source_type="base64",
        )

    parsed = urlparse(s)
    if parsed.scheme.lower() in ("http", "https"):
        _require_https(s)
        await assert_url_host_safe(s, allow_priv)
        if pol == "reject_url":
            raise ValidationException(
                "remote media URLs are not accepted (MEDIA_FETCH_POLICY=reject_url)",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            )
        if pol == "pass_url":
            inferred = infer_media_type_from_url_path(s) or infer_media_type_from_filename(filename)
            if not inferred:
                raise ValidationException(
                    "cannot classify remote URL; use a file extension in the path, "
                    "base64/data URL, or set MEDIA_FETCH_POLICY=download_to_base64",
                    code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                    status_code=422,
                )
            classify_media_type(inferred)
            return ResolvedMedia(
                media_type=inferred,
                url=s,
                filename=filename,
                source_type="url",
            )
        media_type, clean_b64 = await fetch_url_as_base64(
            s,
            max_bytes=lim,
            timeout_seconds=timeout,
            allow_private_ip=allow_priv,
        )
        classify_media_type(media_type)
        return ResolvedMedia(
            media_type=media_type,
            data_b64=clean_b64,
            filename=filename,
            source_type="base64",
        )

    clean_b64 = normalize_base64_payload(s)
    raw_bytes = base64.b64decode(clean_b64, validate=True)
    media_type = infer_media_type_from_filename(filename) or sniff_media_type_from_bytes(raw_bytes)
    if not media_type:
        raise ValidationException(
            "could not infer media type for base64 payload; provide a filename or data URL",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    kind = classify_media_type(media_type)
    if kind == "image":
        enforce_decoded_image_constraints(raw_bytes, media_type)
    return ResolvedMedia(
        media_type=media_type,
        data_b64=clean_b64,
        filename=filename,
        source_type="base64",
    )


def validate_claude_source_for_block(block_type: str, source: dict[str, object]) -> None:
    """
    Validate ``source`` objects embedded in Claude ``image`` / ``document`` blocks.

    :param block_type: ``image`` or ``document`` for MIME allowlist checks.
    :param source: ``{"type": "base64"|"url", ...}`` dict.
    :raises ValidationException: on malformed sources or disallowed schemes/types.
    """
    st = str(source.get("type") or "")
    if st == "base64":
        mt = str(source.get("media_type") or "")
        data = source.get("data")
        if not mt or not isinstance(data, str) or not data:
            raise ValidationException(
                "invalid Claude base64 source",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            )
        if block_type == "image" and mt not in IMAGE_MIME_TYPES:
            raise ValidationException(
                f"unsupported image media_type: {mt}",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            )
        if block_type == "document" and mt not in DOCUMENT_MIME_TYPES:
            raise ValidationException(
                f"unsupported document media_type: {mt}",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            )
        clean = normalize_base64_payload(str(data))
        if block_type == "image":
            raw_bytes = base64.b64decode(clean, validate=True)
            enforce_decoded_image_constraints(raw_bytes, mt)
        return
    if st == "url":
        url = source.get("url")
        if not isinstance(url, str) or not url.strip():
            raise ValidationException(
                "invalid Claude URL source",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            )
        _require_https(url.strip())
        return
    raise ValidationException(
        "unsupported Claude source type",
        code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
        status_code=422,
    )
