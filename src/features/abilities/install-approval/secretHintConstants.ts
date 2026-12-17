/**
 * 安装审批卡「疑似明文密钥」提示（Q282）的名单与匹配规则。只用于提示、不拦截：
 * 规则偏保守，宁可漏报也不多报。纯数据，逻辑在 `secretHint.ts`。
 */

/**
 * 键名关键字（不区分大小写，`--key=v`、`key=v`、`--key v` 的 key 部分）。
 * 只认以关键字结尾的键（`GITHUB_TOKEN`、`--api-key`、`client_secret`），
 * 这样 `--token-file`、`--auth-type`、`--max-tokens`、`--author` 都不算。
 */
export const SECRET_KEY_PATTERN =
  /(token|secret|passwd|password|api[-_]?key|access[-_]?key|private[-_]?key|credentials?|bearer|auth|authorization)$/i;

/** 键名命中时，值至少这么长才报（排除 `--auth=none` 这类开关值）。 */
export const KEY_VALUE_MIN_LENGTH = 8;

/** 参数形态：`--key=value` / `key=value` / `key:value`；key 只取常见标识符字符。 */
export const KEY_VALUE_PATTERN = /^-{0,2}([A-Za-z][A-Za-z0-9_.-]*)\s*[=:]\s*(.*)$/s;

/** 参数形态：独立的开关 `--api-key`，值在下一个参数里。 */
export const FLAG_PATTERN = /^-{1,2}([A-Za-z][A-Za-z0-9_.-]*)$/;

/** 值形态：已知厂商密钥前缀，后面要跟足够长的串。 */
export const SECRET_PREFIX_PATTERNS: readonly RegExp[] = [
  /^sk-[A-Za-z0-9_-]{16,}$/,
  /^gh[po]_[A-Za-z0-9]{20,}$/,
  /^github_pat_[A-Za-z0-9_]{20,}$/,
  /^xox[bp]-[A-Za-z0-9-]{10,}$/,
  /^AKIA[A-Z0-9]{16}$/,
];

/** 值形态：`Bearer <长串>`，可出现在参数中间（如 `Authorization: Bearer xxx`）。 */
export const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i;

/** 高熵串：长度下限。 */
export const HIGH_ENTROPY_MIN_LENGTH = 32;
/** 高熵 hex：必须同时含数字和字母。 */
export const HEX_PATTERN = /^[0-9a-f]{32,}$/i;
/** 高熵 base64 / base64url：必须同时含大写、小写和数字。 */
export const BASE64_PATTERN = /^[A-Za-z0-9+/_-]{32,}={0,2}$/;
/** base64 串的香农熵下限（bits/char），低于它的视为普通标识符。 */
export const BASE64_MIN_ENTROPY = 4;

/** 变量引用：`${VAR}`、`$VAR`、`%VAR%`，不算明文。 */
export const VARIABLE_REF_PATTERN =
  /^(\$\{[A-Za-z_][A-Za-z0-9_]*(:-[^}]*)?\}|\$[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%)$/;

/** 命中原因（便于测试和后续统计）。 */
export const SECRET_REASON_PREFIX = "prefix";
export const SECRET_REASON_BEARER = "bearer";
export const SECRET_REASON_ENTROPY = "entropy";
export const SECRET_REASON_KEY_VALUE = "key_value";
export const SECRET_REASON_FLAG_VALUE = "flag_value";
export type SecretReason =
  | typeof SECRET_REASON_PREFIX
  | typeof SECRET_REASON_BEARER
  | typeof SECRET_REASON_ENTROPY
  | typeof SECRET_REASON_KEY_VALUE
  | typeof SECRET_REASON_FLAG_VALUE;

/** i18n 键（chat 命名空间）与测试 id。 */
export const I18N_SECRET_HINT = "abilityInstall.secretHint";
export const TEST_ID_SECRET_HINT = "install-approval-secret-hint";
export const SECRET_ARG_CLASS = "font-medium text-danger";
