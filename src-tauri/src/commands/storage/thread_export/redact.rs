//! 凭据档脱敏（前端 `src/platform/redact.ts` 的 `redactCredentials` / `redactCredentialValue`）：
//! 只遮凭据，不遮邮箱、不遮用户目录，给导出对话这种用户本人看的出口用。
//! 值形状规则与 `python/app/logging_redaction.py` 的 `redact_credentials` 同口径；键名只认带凭据前缀的
//! `*key`，单独的 `key` 不算。词边界一律按 ASCII（`(?-u:\b)`），与 JS 的 `\b` 一致。

use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::{Map, Value};

use crate::security::redaction::PLATFORM_TOKEN_PREFIXES;

const REDACTED: &str = "[REDACTED]";
/// 前缀之后至少 20 位，与 Python / Rust 的 `PLATFORM_TOKEN_BODY_PATTERN` 一致。
const PLATFORM_TOKEN_BODY_PATTERN: &str = r"[A-Za-z0-9_\-]{20,}";
const CREDENTIAL_KEY_PATTERN: &str = r"access[_-]?token|refresh[_-]?token|id[_-]?token|backend[_-]?token|auth[_-]?token|token|secret|password|(?:x[_-])?(?:api|secret|private|access|client|signing|encryption)[_-]?key";
/// ASCII 词边界（JS 正则的 `\b`）。
const B: &str = r"(?-u:\b)";

static PLATFORM_TOKEN_RE: LazyLock<Regex> = LazyLock::new(|| {
    let prefixes = PLATFORM_TOKEN_PREFIXES
        .into_iter()
        .map(regex::escape)
        .collect::<Vec<_>>()
        .join("|");
    Regex::new(&format!("{B}(?:{prefixes}){PLATFORM_TOKEN_BODY_PATTERN}"))
        .expect("valid platform token regex")
});
static PEM_BEGIN_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----").expect("valid pem regex")
});
static RAW_API_KEY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!("(?i){B}sk-[A-Za-z0-9_-]{{20,}}{B}")).expect("valid api key regex")
});
static BEARER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"(?i){B}Bearer\s+[A-Za-z0-9._~+/=-]{{8,}}")).expect("valid bearer regex")
});
static CREDENTIAL_QUERY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)([?&](?:{CREDENTIAL_KEY_PATTERN}|authorization)=)[^&\s]+"
    ))
    .expect("valid credential query regex")
});
static CREDENTIAL_KEY_VALUE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r#"(?i){B}({CREDENTIAL_KEY_PATTERN}){B}\s*[:=]\s*["']?[^\s"',}}&]+"#
    ))
    .expect("valid credential key-value regex")
});
static CREDENTIAL_FIELD_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)^(?:authorization|{CREDENTIAL_KEY_PATTERN})$"
    ))
    .expect("valid credential field regex")
});

/// PEM 私钥整块遮掉：`-----BEGIN <标签>-----` 到同标签的 `-----END <标签>-----`（JS 用反向引用，
/// Rust 的 regex 没有，手工配对）；找不到结尾的 BEGIN 原样保留。
fn redact_pem(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let (mut copied, mut search) = (0, 0);
    while let Some(caps) = PEM_BEGIN_RE.captures_at(text, search) {
        let (Some(whole), Some(label)) = (caps.get(0), caps.get(1)) else {
            break;
        };
        let end_marker = format!("-----END {}-----", label.as_str());
        match text[whole.end()..].find(&end_marker) {
            Some(offset) => {
                out.push_str(&text[copied..whole.start()]);
                out.push_str(REDACTED);
                copied = whole.end() + offset + end_marker.len();
                search = copied;
            }
            None => search = next_char_boundary(text, whole.start()),
        }
    }
    out.push_str(&text[copied..]);
    out
}

fn next_char_boundary(text: &str, at: usize) -> usize {
    text[at..]
        .chars()
        .next()
        .map_or(text.len(), |c| at + c.len_utf8())
}

/// 文本凭据档：PEM 私钥、平台令牌、sk- key、Bearer、查询串与键值对里的凭据。
pub(crate) fn redact_credentials(text: &str) -> String {
    let out = redact_pem(text);
    let out = PLATFORM_TOKEN_RE.replace_all(&out, REDACTED);
    let out = RAW_API_KEY_RE.replace_all(&out, REDACTED);
    let out = BEARER_RE.replace_all(&out, format!("Bearer {REDACTED}"));
    let out = CREDENTIAL_QUERY_RE.replace_all(&out, format!("${{1}}{REDACTED}"));
    CREDENTIAL_KEY_VALUE_RE
        .replace_all(&out, |caps: &Captures| format!("{}={REDACTED}", &caps[1]))
        .into_owned()
}

/// 结构化凭据档（对应 Python `redact_tool_value`）：凭据键名整值替换，字符串按
/// [`redact_credentials`] 处理；`{ "key": "enter" }` 原样保留。
pub(crate) fn redact_credential_value(value: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(redact_credentials(text)),
        Value::Array(items) => Value::Array(items.iter().map(redact_credential_value).collect()),
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .map(|(key, item)| {
                    let item = if CREDENTIAL_FIELD_RE.is_match(key) {
                        Value::String(REDACTED.to_owned())
                    } else {
                        redact_credential_value(item)
                    };
                    (key.clone(), item)
                })
                .collect::<Map<String, Value>>(),
        ),
        other => other.clone(),
    }
}
