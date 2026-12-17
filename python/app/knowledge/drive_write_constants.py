"""写云盘动作（drive_mkdir / drive_upload / drive_replace / drive_favorite）的常量。

接口取自《Storage API 接口文档》§5.3 / §5.4 / §5.9 / §5.12。删除（§5.14）与开放范围（§5.13）
刻意不接：不定义它们的路径与动作名。分片大小、单文件上限与宿主
`src-tauri/src/commands/file_manager/cloud_drive/upload.rs` 的同名常量两端值必须一致。
动作名本身在 ``drive_constants``（A 部分定名），这里不重复。
"""

from __future__ import annotations

# ---- §5.9 收藏 ----
OP_SET_FAVORITE = "set_favorite"
FIELD_FAVORITED = "favorited"

# ---- §5.3 新建目录 ----
FIELD_OBJECT_KIND = "object_kind"
FIELD_PARENT_UUID = "parent_uuid"
FIELD_IS_DIR = "is_dir"
OBJECT_KIND_FILE = "file"

# ---- §5.4 上传：宿主分片，sidecar 只做前置检查 ----
#: 固定分片 8 MiB（只有最后一片可以更小）；宿主 `UPLOAD_CHUNK_BYTES`。
DRIVE_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024
#: 单文件上限 5 GiB；宿主 `MAX_UPLOAD_BYTES`。
DRIVE_UPLOAD_MAX_BYTES = 5 * 1024 * 1024 * 1024

# ---- 宿主 Security Gateway `/secure/cloud-drive/upload` ----
ROUTE_CLOUD_DRIVE_UPLOAD = "/secure/cloud-drive/upload"
#: `mode`：stat 只校验路径并返回大小（确认卡预览用）；upload 新建；replace 替换已有文件内容。
UPLOAD_MODE_STAT = "stat"
UPLOAD_MODE_UPLOAD = "upload"
UPLOAD_MODE_REPLACE = "replace"
#: stat 只做路径校验与取文件大小。
DRIVE_UPLOAD_STAT_TIMEOUT_SECONDS = 15.0
#: 上传最多 5 GiB：只限总时长兜底，单次读写的等待由宿主 HTTP 客户端控制。
DRIVE_UPLOAD_TIMEOUT_SECONDS = 3600.0
#: 网关返回体字段（宿主 `CloudDriveUploadResult` 为 camelCase）。
GATEWAY_FIELD_PATH = "path"
GATEWAY_FIELD_FILE_NAME = "fileName"
GATEWAY_FIELD_SIZE_BYTES = "sizeBytes"
GATEWAY_FIELD_OBJECT = "object"
GATEWAY_FIELD_DEDUPLICATED = "deduplicated"
#: 网关错误体 `error` 里的字段（宿主 `routes/cloud_drive.rs`）：upload 与 download 的失败都带 `code`
#: （宿主 `GATEWAY_ERROR_CODE_FIELD`），`storage_*` 只有 upload 带。
GATEWAY_ERROR_CODE = "code"
GATEWAY_ERROR_STORAGE_STATUS = "storage_status"
GATEWAY_ERROR_STORAGE_CODE = "storage_code"
#: 宿主错误码（`cloud_drive::codes`），两端值必须一致。
HOST_CODE_UPLOAD_TOO_LARGE = "CLOUD_DRIVE_UPLOAD_TOO_LARGE"
HOST_CODE_UPLOAD_REJECTED = "CLOUD_DRIVE_UPLOAD_REJECTED"
HOST_CODE_REDIRECT_BLOCKED = "CLOUD_DRIVE_REDIRECT_BLOCKED"
HOST_CODE_REDIRECT_INSECURE = "CLOUD_DRIVE_REDIRECT_INSECURE"
HOST_CODE_DOWNLOAD_TOO_LARGE = "CLOUD_DRIVE_TOO_LARGE"
#: 网关对路径越界返回 403（`SecurityError::PathTraversal`），文件不存在返回 404。
GATEWAY_STATUS_BAD_REQUEST = 400
GATEWAY_STATUS_PATH_DENIED = 403
GATEWAY_STATUS_PATH_NOT_FOUND = 404

# ---- 给模型 / 确认卡的文案 ----
REPLACE_EXTENSION_HINT = "替换文件必须保持原文件扩展名；原生文档（doc）请改用 update"
PARENT_NOT_FOLDER = "parent_uuid 必须是云盘目录"
REPLACE_NOT_FILE = "drive_replace 只能替换上传的文件；原生文档请用 update，目录不能替换"
SOURCE_NOT_FOUND = "本机文件不存在或不是普通文件"
FAVORITE_FOLDER_REFUSED = "目录不能收藏，只能收藏文件"
