/**
 * 日志与错误详情共用的脱敏规则。独立于 `log.ts`：错误条工厂要在建条时脱敏，而很多测试
 * 只 mock 了 `log.ts` 的 `logger`，脱敏不能跟着 logger 的 mock 一起消失。
 */
const REDACTED = "[REDACTED]";
const EMAIL_REDACTED = "[EMAIL_REDACTED]";
const CIRCULAR_REDACTED = "[Circular]";
const USER_REDACTED = "[USER]";
const SENSITIVE_KEY_PATTERN = String.raw`access(?:[_-]?token|Token)|refresh(?:[_-]?token|Token)|id(?:[_-]?token|Token)|api(?:[_-]?key|Key)|backend(?:[_-]?token|Token)|auth(?:[_-]?token|Token)|token|secret|password|key`;

const RAW_API_KEY_RE = /\bsk-[A-Za-z0-9_-]{20,}\b/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const QUERY_RE = new RegExp(`([?&](?:${SENSITIVE_KEY_PATTERN}|authorization)=)[^&\\s]+`, "gi");
const KEY_VALUE_RE = new RegExp(
  `\\b(${SENSITIVE_KEY_PATTERN})\\b\\s*[:=]\\s*["']?[^\\s"',}&]+`,
  "gi",
);
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const SENSITIVE_KEY_RE = new RegExp(`^(?:${SENSITIVE_KEY_PATTERN}|authorization)$`, "i");
/**
 * 本机用户目录里的账户名：Windows `C:\Users\<name>`（任意盘符、正反斜杠、JSON 转义后的双反斜杠）
 * 与 macOS `/Users/<name>`。只替换账户名这一段，保留其后的相对路径便于排障。
 * Windows 账户名可以含空格，宁可多遮到下一个分隔符也不漏半个名字。
 */
const WINDOWS_USER_HOME_RE = /\b([A-Z]:(?:\\+|\/+)Users(?:\\+|\/+))[^\\/\r\n\t"'<>|:*?]+/gi;
const MAC_USER_HOME_RE = /(^|[^A-Za-z0-9._:-])(\/Users\/)[^/\s"'<>]+/g;

function redactString(value: string): string {
  return value
    .replace(RAW_API_KEY_RE, REDACTED)
    .replace(BEARER_RE, `Bearer ${REDACTED}`)
    .replace(QUERY_RE, `$1${REDACTED}`)
    .replace(KEY_VALUE_RE, (_match, key: string) => `${key}=${REDACTED}`)
    .replace(EMAIL_RE, EMAIL_REDACTED)
    .replace(WINDOWS_USER_HOME_RE, `$1${USER_REDACTED}`)
    .replace(MAC_USER_HOME_RE, `$1$2${USER_REDACTED}`);
}

function redactUnknown(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return redactString(value);
  if (typeof value === "number" || typeof value === "boolean" || value == null) return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item, seen));
  }
  if (typeof value === "object") {
    if (seen.has(value)) return CIRCULAR_REDACTED;
    seen.add(value);

    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY_RE.test(key) ? REDACTED : redactUnknown(item, seen);
    }
    return out;
  }
  return String(value);
}

export function redactLogValue(value: unknown): unknown {
  return redactUnknown(value, new WeakSet<object>());
}

// ---------------------------------------------------------------------------
// 凭据档：只遮凭据，不遮邮箱、不遮用户目录（导出对话等给用户本人看的出口用）。
// 值形状规则与 python/app/logging_redaction.py 的 `redact_credentials` 同口径；
// 键名口径与 python/app/agent/services/plugin_redaction.py 的 `_SENSITIVE_FIELD_RE` 一致：
// 只认带凭据前缀的 *key，单独的 `key`（按键名、配置键、i18n 键）不算。
// 已知差异：logging_redaction 的 SENSITIVE_KEY_PATTERN 仍含裸 `key`（单独评估的残留问题），
// 这一档有意不跟；另多一条 PEM 私钥规则（Python 侧没有）。
// ---------------------------------------------------------------------------

/**
 * GitHub / GitLab 令牌前缀：按值的形状遮，不依赖字段名。
 * 跨进程常量：值必须与 Python `python/app/logging_constants.py` 和 Rust
 * `src-tauri/src/security/redaction.rs` 的 `PLATFORM_TOKEN_PREFIXES` 逐项一致
 * （`python/app/test_platform_token_prefixes.py` 解析本文件的字面量校验，改写法时同步改那里的正则）。
 */
export const PLATFORM_TOKEN_PREFIXES = [
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "github_pat_",
  "glpat-",
  "gloas-",
  "glrt-",
] as const;
/** 前缀之后至少 20 位，与 Python / Rust 的 `PLATFORM_TOKEN_BODY_PATTERN` 一致。 */
const PLATFORM_TOKEN_BODY_PATTERN = String.raw`[A-Za-z0-9_\-]{20,}`;
const CREDENTIAL_KEY_PATTERN = String.raw`access[_-]?token|refresh[_-]?token|id[_-]?token|backend[_-]?token|auth[_-]?token|token|secret|password|(?:x[_-])?(?:api|secret|private|access|client|signing|encryption)[_-]?key`;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PLATFORM_TOKEN_RE = new RegExp(
  `\\b(?:${PLATFORM_TOKEN_PREFIXES.map(escapeRegExp).join("|")})${PLATFORM_TOKEN_BODY_PATTERN}`,
  "g",
);
const PEM_PRIVATE_KEY_RE = /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?-----END \1-----/g;
const CREDENTIAL_QUERY_RE = new RegExp(
  `([?&](?:${CREDENTIAL_KEY_PATTERN}|authorization)=)[^&\\s]+`,
  "gi",
);
const CREDENTIAL_KEY_VALUE_RE = new RegExp(
  `\\b(${CREDENTIAL_KEY_PATTERN})\\b\\s*[:=]\\s*["']?[^\\s"',}&]+`,
  "gi",
);
const CREDENTIAL_FIELD_RE = new RegExp(`^(?:authorization|${CREDENTIAL_KEY_PATTERN})$`, "i");

/** 文本凭据档：PEM 私钥、平台令牌、sk- key、Bearer、查询串与键值对里的凭据。 */
export function redactCredentials(text: string): string {
  return text
    .replace(PEM_PRIVATE_KEY_RE, REDACTED)
    .replace(PLATFORM_TOKEN_RE, REDACTED)
    .replace(RAW_API_KEY_RE, REDACTED)
    .replace(BEARER_RE, `Bearer ${REDACTED}`)
    .replace(CREDENTIAL_QUERY_RE, `$1${REDACTED}`)
    .replace(CREDENTIAL_KEY_VALUE_RE, (_match, key: string) => `${key}=${REDACTED}`);
}

function redactCredentialUnknown(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return redactCredentials(value);
  if (Array.isArray(value)) {
    if (seen.has(value)) return CIRCULAR_REDACTED;
    seen.add(value);
    return value.map((item) => redactCredentialUnknown(item, seen));
  }
  if (value && typeof value === "object") {
    if (seen.has(value)) return CIRCULAR_REDACTED;
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = CREDENTIAL_FIELD_RE.test(key) ? REDACTED : redactCredentialUnknown(item, seen);
    }
    return out;
  }
  return value;
}

/**
 * 结构化凭据档（对应 Python `redact_tool_value`）：凭据键名整值替换，
 * 字符串按 `redactCredentials` 处理；`{ key: "enter" }` 原样保留。
 */
export function redactCredentialValue(value: unknown): unknown {
  return redactCredentialUnknown(value, new WeakSet<object>());
}
