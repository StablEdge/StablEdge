"""Anthropic ``image`` / ``document`` block → Responses ``input_image`` / ``input_file``。

从 ``messages_to_responses_converter.py`` 拆出，专注媒体附件转换：
  * 仅做结构转换，不做 HTTP / payload 外壳组装
  * 不抛错则返回单个 Responses content dict；不可识别的 source 类型抛
    ``ValidationException``（语义与 ``messages_to_responses_converter`` 之前的实现一致）
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException

from .constants import INPUT_CONTENT_TYPE_FILE, INPUT_CONTENT_TYPE_IMAGE


def image_block_to_input(block: dict[str, Any]) -> dict[str, Any]:
    """Anthropic image block → Responses ``input_image``。

    支持 ``source.type == "base64"`` 与 ``"url"``，其他类型抛 ``ValidationException``。
    """
    src = block.get("source")
    if not isinstance(src, dict):
        raise ValidationException(
            "image block requires source",
            code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
            status_code=422,
        )
    st = str(src.get("type") or "")
    if st == "base64":
        b64 = str(src.get("data") or "")
        mt = str(src.get("media_type") or "image/png")
        return {"type": INPUT_CONTENT_TYPE_IMAGE, "image_url": f"data:{mt};base64,{b64}"}
    if st == "url":
        return {"type": INPUT_CONTENT_TYPE_IMAGE, "image_url": str(src.get("url") or "")}
    raise ValidationException(
        f"unsupported image source for Responses input mapping: {st}",
        code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
        status_code=422,
    )


def document_block_to_input(block: dict[str, Any]) -> dict[str, Any]:
    """Anthropic document block → Responses ``input_file``。

    base64 仅支持 ``application/pdf``；非 PDF 拒绝。url 形式直接透传。
    """
    src = block.get("source")
    if not isinstance(src, dict):
        raise ValidationException(
            "document block requires source",
            code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
            status_code=422,
        )
    st = str(src.get("type") or "")
    if st == "base64":
        mt = str(src.get("media_type") or "application/pdf")
        if mt != "application/pdf":
            raise ValidationException(
                f"document base64 must be application/pdf (got {mt})",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            )
        return {
            "type": INPUT_CONTENT_TYPE_FILE,
            "filename": str(block.get("filename") or "document.pdf"),
            "file_data": str(src.get("data") or ""),
        }
    if st == "url":
        return {"type": INPUT_CONTENT_TYPE_FILE, "file_url": str(src.get("url") or "")}
    raise ValidationException(
        f"unsupported document source for Responses input mapping: {st}",
        code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
        status_code=422,
    )
