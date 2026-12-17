"""日志子系统的单一来源常量(§1.2 零魔法值 / §5.2 单一来源)。

``uvicorn.access`` 这类 logger 名既要在 ``logging_redaction`` 的 skip 判定里
出现,又要在 ``logging_config`` 的 uvicorn dictConfig 装配里出现——属于"分支
判断键 + 跨模块散落",故集中到本文件,避免两处字面量漂移。
"""

from __future__ import annotations

# --- logger 名 ---
# 空串即 root logger;redaction 需要覆盖 root 才能兜住所有业务/三方日志。
ROOT_LOGGER_NAME = ""
UVICORN_LOGGER_NAME = "uvicorn"
UVICORN_ERROR_LOGGER_NAME = "uvicorn.error"
# access 记录的消息由 uvicorn AccessFormatter 从 record.args 5 元组重建,
# 因此 redaction 必须**跳过**它(清 args 会让 formatter 解包崩溃)。
UVICORN_ACCESS_LOGGER_NAME = "uvicorn.access"
SIDECAR_LEGACY_API_LOGGER_NAME = "sidecar.legacy_api"

# --- 平台令牌前缀(GitHub / GitLab):按值的形状脱敏,不依赖字段名 ---
# 跨进程常量:值必须与 Rust 侧 `src-tauri/src/security/redaction.rs` 的
# `PLATFORM_TOKEN_PREFIXES`、前端 `src/platform/redact.ts` 的同名常量逐项一致
# (test_platform_token_prefixes.py 校验)。
PLATFORM_TOKEN_PREFIXES = (
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "glpat-",
    "gloas-",
    "glrt-",
)
# 前缀之后至少 20 位,与 Rust `PLATFORM_TOKEN_BODY_PATTERN` 一致。
PLATFORM_TOKEN_BODY_PATTERN = r"[A-Za-z0-9_\-]{20,}"

# --- 文件日志(RotatingFileHandler)体积 ---
LOG_FILE_NAME = "sidecar.log"
LOG_MAX_BYTES = 5 * 1024 * 1024
LOG_BACKUP_COUNT = 1
LOG_FILE_ENCODING = "utf-8"

# 宿主通过该环境变量下发日志目录(§2 B5:路径由宿主下发,sidecar 不硬编)。
LOG_DIR_ENV = "STABLEDGE_LOG_DIR"

# 落盘日志格式:结构化的 code/tier/message,与 ObservabilityFormatter 字段对齐。
SIDECAR_FILE_LOG_FORMAT = "%(asctime)s %(levelname)s code=%(code)s tier=%(tier)s message=%(diagnostic_message)s"
