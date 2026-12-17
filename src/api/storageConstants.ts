/**
 * userbackend Storage 契约常量。数值以 `docs/跨仓协作/云端知识库/云端知识库与文件.md`
 * 与 `docs/Storage API 接口文档.md` 为准，改动前先核对后端口径。
 */

export const STORAGE_PREFIX = "/storage";

/** 续传分片固定 8 MiB；最后一片可更短。 */
export const STORAGE_CHUNK_SIZE = 8 * 1024 * 1024;
/** 单文件硬顶 5 GiB，超出后端返回 422。 */
export const STORAGE_MAX_FILE_SIZE = 5 * 1024 * 1024 * 1024;
export const STORAGE_MAX_PARTS = 10_000;
/** `page_size` 后端最大值。 */
export const STORAGE_MAX_PAGE_SIZE = 100;

/** 分片全部到齐后服务端异步合并；轮询上限约 60 秒。 */
export const UPLOAD_STATUS_POLL_ATTEMPTS = 120;
export const UPLOAD_STATUS_POLL_INTERVAL_MS = 500;

/**
 * 单次表单提交（单文件或单个分片）遇到瞬时故障时的总尝试次数。
 * 同一 `Idempotency-Key` + 同一分片重发由后端幂等处理，不会重复占用容量。
 */
export const UPLOAD_PART_MAX_ATTEMPTS = 3;
/** 第 n 次重试前等待 `UPLOAD_PART_RETRY_BASE_MS * 2^(n-1)`。 */
export const UPLOAD_PART_RETRY_BASE_MS = 500;

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

/** 业务码（envelope 的 `code`），与 HTTP 状态并存。 */
export const STORAGE_CODE_OK = 0;
export const STORAGE_CODE_REAL_NAME_REQUIRED = 4501;
/** 沿用既有映射：与 4501 同样提示先完成实名认证。 */
export const STORAGE_CODE_REAL_NAME_ALT = 4506;
export const STORAGE_CODE_ENTERPRISE_UNAUTHORIZED = 5501;
/** 写入前提（`expected_updated_at`）不成立：HTTP 409 + `code=5502`（Storage API §5.2）。 */
export const STORAGE_CODE_VERSION_CONFLICT = 5502;
/** 版本冲突时 `data.error` 的取值，与 `code=5502` 任一命中即视为版本冲突。 */
export const STORAGE_ERROR_VERSION_CONFLICT = "STORAGE_VERSION_CONFLICT";
/** 同名冲突沿用 HTTP 409 + `code=409`、`data=null`。 */
export const STORAGE_CODE_NAME_CONFLICT = 409;

/** 取消续传（§5.4）：表单只带这两个字段，并携带会话原来的 `Idempotency-Key`。 */
export const UPLOAD_CANCEL_FIELD = "upload_cancel";
export const UPLOAD_ID_FIELD = "upload_id";
export const UPLOAD_FLAG_TRUE = "true";

export const HTTP_UNAUTHORIZED = 401;
export const HTTP_FORBIDDEN = 403;
export const HTTP_NOT_FOUND = 404;
export const HTTP_CONFLICT = 409;
export const HTTP_PAYLOAD_TOO_LARGE = 413;
export const HTTP_UNPROCESSABLE = 422;
export const HTTP_SERVER_ERROR_MIN = 500;
