"""text_file 的入参模型：按 action 区分的顶层联合，生成发给模型的 schema。"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator

from app.tools.file_constants import (
    FILE_READ_BATCH_MAX_FILES,
    GREP_DEFAULT_CONTEXT,
    GREP_DEFAULT_LIMIT,
    GREP_DEFAULT_PATH,
    GREP_MODE_CONTENT,
)
from app.tools.text_file_batch import TextFileReadItem


class _TextFileAction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: str


class TextFileRead(_TextFileAction):
    action: Literal["read"]
    path: str | None = None
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=0, ge=0)
    encoding: str = ""
    files: list[TextFileReadItem] | None = Field(
        default=None,
        min_length=1,
        max_length=FILE_READ_BATCH_MAX_FILES,
        description=(
            f"Batch read: read several files or several segments of one file at once (at most {FILE_READ_BATCH_MAX_FILES} segments), "
            "each with its own path/offset/limit; use either this or top-level path/offset/limit. The total budget equals a single-file read, split evenly across segments."
        ),
    )

    @model_validator(mode="after")
    def _one_form(self) -> TextFileRead:
        if (self.path is None) == (self.files is None):
            raise ValueError("read 需要 path（单个文件）或 files（批量）二选一")
        if self.files is not None and (self.offset or self.limit):
            raise ValueError("批量读的 offset/limit 写在 files 的每一项里，不要写在顶层")
        return self


class TextFileSearch(_TextFileAction):
    action: Literal["search"]
    query: str
    path: str = GREP_DEFAULT_PATH
    glob: str | None = None
    regex: bool = False
    case_sensitive: bool = False
    context: int = Field(default=GREP_DEFAULT_CONTEXT, ge=0)
    limit: int = Field(default=GREP_DEFAULT_LIMIT, ge=1)
    mode: Literal["content", "files"] = GREP_MODE_CONTENT


DELETED_TEXT_REPLACEMENT = ""
_WRITE_PATH_DESCRIPTION = (
    "Target file path. Write it first, right after action, before body parameters such as content / edits."
)


class TextFileCreate(_TextFileAction):
    action: Literal["create"]
    path: str = Field(description=_WRITE_PATH_DESCRIPTION)
    content: str


class TextFileEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    old_text: str = Field(description="Original text to replace; must occur exactly once in the file.")
    new_text: str = Field(description="Replacement text.")


class TextFileModify(_TextFileAction):
    action: Literal["modify"]
    path: str = Field(description=_WRITE_PATH_DESCRIPTION)
    old_text: str | None = Field(
        default=None,
        description="Single change: the unique original text to replace; use either this or edits. Keep this field so a pre-write diff can be generated.",
    )
    new_text: str | None = Field(
        default=None, description="Single change: the replacement text; always paired with old_text."
    )
    # 删除不再依赖空字符串：最外层的空字符串参数会在上游丢失（2026-10-26 死循环现场）。
    # 校验后换算成 old_text + 空 new_text，本字段不序列化给执行函数。
    delete_text: str | None = Field(
        default=None,
        exclude=True,
        description="Single deletion: the unique original text to delete; mutually exclusive with old_text/new_text and edits. Use it to delete content; do not set new_text to an empty string.",
    )
    edits: list[TextFileEdit] | None = Field(
        default=None,
        min_length=1,
        description=(
            "Several non-adjacent changes in one file, written at once as an array; each old_text is located in the original file "
            "and must be unique and non-overlapping. Use either this or old_text/new_text."
        ),
    )

    @model_validator(mode="after")
    def _one_form(self) -> TextFileModify:
        if self.delete_text is not None:
            if self.old_text is not None or self.new_text is not None or self.edits:
                raise ValueError("delete_text 不能与 old_text/new_text 或 edits 同时使用")
            if not self.delete_text:
                raise ValueError("delete_text 不能为空，请给出要删掉的原文")
            self.old_text, self.new_text, self.delete_text = self.delete_text, DELETED_TEXT_REPLACEMENT, None
            return self
        single = self.old_text is not None or self.new_text is not None
        if single == bool(self.edits):
            raise ValueError("modify 需要 old_text+new_text（单处）或 edits（多处）二选一")
        if single and (self.old_text is None or self.new_text is None):
            raise ValueError("单处修改需要同时提供 old_text 和 new_text")
        return self


TextFileRequest = Annotated[
    TextFileRead | TextFileSearch | TextFileCreate | TextFileModify,
    Field(discriminator="action"),
]
TEXT_FILE_REQUEST = TypeAdapter(TextFileRequest)
