"""text_file 批量读：一次调用读多个文件，或同一文件的多段。

模型本来也能并行发多个 read，但每个调用都要各自带一份参数与回执外壳，前端也是一张张卡片。
批量读把它们合成一次：各段并发读取、按请求顺序拼接，每段前面加路径标题。
总预算与单文件读取相同、按份数均分，所以批量读不会比一次普通读带回更多内容；
某一段失败只影响那一段，全部失败时回执以 ``Error`` 开头，执行层与前端照常判为失败。
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

from pydantic import BaseModel, ConfigDict, Field

from app.tools.file_constants import (
    FILE_READ_BATCH_ALL_FAILED,
    FILE_READ_BATCH_HEADER,
    FILE_READ_BATCH_MAX_CHARS,
)

#: ``(path, offset, limit, encoding, max_chars) -> 渲染好的单段结果``，失败时以 ``Error`` 开头。
ReadOne = Callable[[str, int, int, str, int], Awaitable[str]]

_ERROR_PREFIX = "Error"
_BLOCK_SEPARATOR = "\n\n"


class TextFileReadItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: str = Field(description="File path.")
    offset: int = Field(default=0, ge=0, description="Starting line offset (0-based).")
    limit: int = Field(default=0, ge=0, description="Max lines to read; 0 reads up to this segment's budget.")


def batch_share(count: int) -> int:
    """每段分到的字符预算。"""
    return FILE_READ_BATCH_MAX_CHARS // max(count, 1)


async def read_batch(items: list[TextFileReadItem], encoding: str, read_one: ReadOne) -> str:
    share = batch_share(len(items))
    bodies = await asyncio.gather(*(read_one(item.path, item.offset, item.limit, encoding, share) for item in items))
    blocks = [
        f"{FILE_READ_BATCH_HEADER.format(path=item.path)}\n{body}" for item, body in zip(items, bodies, strict=True)
    ]
    text = _BLOCK_SEPARATOR.join(blocks)
    if all(body.startswith(_ERROR_PREFIX) for body in bodies):
        return f"{FILE_READ_BATCH_ALL_FAILED.format(count=len(items))}{_BLOCK_SEPARATOR}{text}"
    return text
