"""drive_* 动作的输入模型，由 ``knowledge_tool`` 并入判别联合。

B 部分的写动作模型（mkdir / upload / replace / favorite）也加在本文件，并在
``DRIVE_WRITE_INPUTS`` 里登记；``knowledge_tool`` 只拼联合，不感知具体字段。
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.knowledge.constants import NAME_MAX_CHARS, PAGE_SIZE_MAX
from app.knowledge.drive_constants import (
    DRIVE_NAME_QUERY_MAX_CHARS,
    DRIVE_PAGE_SIZE_DEFAULT,
    DRIVE_READ_MAX_CHARS,
    DRIVE_SEARCH_PAGE_SIZE_DEFAULT,
)
from app.knowledge.drive_write_constants import DRIVE_UPLOAD_MAX_BYTES

_DRIVE_UUID = "32-character hex cloud drive object UUID (from drive_list / drive_search, or a stabledge-cloud:// link)."
_PAGE = "1-based page number."


class _DriveAction(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DriveListInput(_DriveAction):
    action: Literal["drive_list"]
    parent_uuid: str | None = Field(default=None, description="Folder UUID; omit to list the drive's top level.")
    page: int = Field(default=1, ge=1, description=_PAGE)
    page_size: int = Field(default=DRIVE_PAGE_SIZE_DEFAULT, ge=1, le=PAGE_SIZE_MAX)


class DriveSearchInput(_DriveAction):
    action: Literal["drive_search"]
    name: str = Field(description=f"File name keyword, 1-{DRIVE_NAME_QUERY_MAX_CHARS} characters. Files only.")
    parent_uuid: str | None = Field(default=None, description="Optionally search only inside this folder subtree.")
    page: int = Field(default=1, ge=1, description=_PAGE)
    page_size: int = Field(default=DRIVE_SEARCH_PAGE_SIZE_DEFAULT, ge=1, le=PAGE_SIZE_MAX)


class DriveInfoInput(_DriveAction):
    action: Literal["drive_info"]
    object_uuid: str = Field(description=_DRIVE_UUID)


class DriveReadInput(_DriveAction):
    action: Literal["drive_read"]
    object_uuid: str = Field(description=_DRIVE_UUID)
    offset: int = Field(
        default=0,
        ge=0,
        description=f"Character offset for continued reading; each call returns ≤{DRIVE_READ_MAX_CHARS}.",
    )


class DriveQuotaInput(_DriveAction):
    action: Literal["drive_quota"]


class DriveFavoritesInput(_DriveAction):
    action: Literal["drive_favorites"]
    name: str | None = Field(default=None, description="Optional name filter.")
    file_kind: str | None = Field(default=None, description="Optional extension filter such as 'xlsx'.")
    page: int = Field(default=1, ge=1, description=_PAGE)
    page_size: int = Field(default=DRIVE_SEARCH_PAGE_SIZE_DEFAULT, ge=1, le=PAGE_SIZE_MAX)


class DriveDownloadInput(_DriveAction):
    action: Literal["drive_download"]
    object_uuid: str = Field(description=_DRIVE_UUID)
    path: str | None = Field(
        default=None,
        description=(
            "Destination inside the workspace: a folder (file name kept) or a file path. "
            "Omit to save into the workspace root."
        ),
    )


DRIVE_READ_INPUTS: tuple[type[BaseModel], ...] = (
    DriveListInput,
    DriveSearchInput,
    DriveInfoInput,
    DriveReadInput,
    DriveQuotaInput,
    DriveFavoritesInput,
)
DRIVE_LOCAL_INPUTS: tuple[type[BaseModel], ...] = (DriveDownloadInput,)

# ---- 写云盘动作（B 部分）：有人在场每次确认；无人值守只在可写工作区 / 完全档自动执行（11-23） ----
_DRIVE_FOLDER = "Cloud drive folder UUID (from drive_list)."
_LOCAL_PATH = (
    "Local file inside the current workspace (relative to the workspace or absolute). "
    f"At most {DRIVE_UPLOAD_MAX_BYTES // (1024**3)} GiB; the host reads and uploads it, the bytes never pass through you."
)


class DriveMkdirInput(_DriveAction):
    action: Literal["drive_mkdir"]
    parent_uuid: str = Field(description=_DRIVE_FOLDER)
    name: str = Field(description=f"New folder name, 1-{NAME_MAX_CHARS} characters, no '/' or '\\'.")


class DriveUploadInput(_DriveAction):
    action: Literal["drive_upload"]
    path: str = Field(description=_LOCAL_PATH)
    parent_uuid: str = Field(description=_DRIVE_FOLDER + " The file keeps its local name.")


class DriveReplaceInput(_DriveAction):
    action: Literal["drive_replace"]
    object_uuid: str = Field(description="Uploaded cloud file to overwrite (not a folder or native doc).")
    path: str = Field(description=_LOCAL_PATH + " Must keep the cloud file's extension.")


class DriveFavoriteInput(_DriveAction):
    action: Literal["drive_favorite"]
    object_uuid: str = Field(description="Cloud file UUID (folders cannot be favorited).")
    favorited: bool = Field(description="true to add to favorites, false to remove.")


#: B 部分登记写云盘动作的输入模型。删除（§5.14）与开放范围（§5.13）刻意不进 schema。
DRIVE_WRITE_INPUTS: tuple[type[BaseModel], ...] = (
    DriveMkdirInput,
    DriveUploadInput,
    DriveReplaceInput,
    DriveFavoriteInput,
)
