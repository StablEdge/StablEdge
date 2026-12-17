//! 图表块文本的安全检查与通用校验件（src/features/chat/chart/chartGuards.ts，正则见 constants.ts
//! L92–97）。只区分「通过 / 安全类失败 / 其它失败」，安全类失败不退回表格。

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Map, Value};

use super::budget::{code_points, js_trim, JS_SPACE_CLASS};

/// `Object.prototype` 上的函数名：行对象缺这些键时 JS 的 `row[key]` 取到函数。
const PROTO_FUNCTIONS: &[&str] = &[
    "constructor",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
];
/// `row.__proto__` 取到 `Object.prototype`（对象）。
const PROTO_OBJECT: &str = "__proto__";

/// 校验失败；`true` 为安全类（constants.ts L72 `CHART_SECURITY_ERRORS`），不退回表格。
#[derive(Debug)]
pub struct Fail(pub bool);

pub const PLAIN: Fail = Fail(false);
pub const SECURITY: Fail = Fail(true);

pub type Check<T> = Result<T, Fail>;

/// constants.ts L92–97 的三条正则。JS 的 `/i`（非 unicode 模式）只折叠 ASCII 字母，这里先做
/// ASCII 小写再匹配；`\b` 写成「行首或非 `[A-Za-z0-9_]`」，`\s` 用 JS 的空白集。
fn guards() -> &'static [Regex; 3] {
    static RE: OnceLock<[Regex; 3]> = OnceLock::new();
    RE.get_or_init(|| {
        let s = JS_SPACE_CLASS;
        let build = |pattern: String| Regex::new(&pattern).expect("chart guard pattern is valid");
        [
            build(format!(
                r"<{s}*[a-z!/?]|(?:^|[^a-z0-9_])(?:javascript|vbscript|data){s}*:|image://|(?:^|[^a-z0-9_])on[a-z]+{s}*="
            )),
            build(format!(r"(?:^|[^a-z0-9_])(?:https?|ftp|wss?|file)://|^{s}*//")),
            build(format!(
                r"(?:^|[^A-Za-z0-9_])function{s}*[A-Za-z0-9_$]*{s}*\(|=>"
            )),
        ]
    })
}

/// chartGuards.ts L64 `checkText`。
pub fn check_text(value: &str, max: usize) -> Check<String> {
    if code_points(value) > max {
        return Err(PLAIN);
    }
    let [unsafe_text, remote, function] = guards();
    let folded = value.to_ascii_lowercase();
    if function.is_match(value) || remote.is_match(&folded) || unsafe_text.is_match(&folded) {
        return Err(SECURITY);
    }
    Ok(value.to_owned())
}

/// chartGuards.ts L75 `requireText`。
pub fn require_text(value: Option<&Value>, max: usize) -> Check<String> {
    match value {
        Some(Value::String(text)) if !js_trim(text).is_empty() => check_text(text, max),
        _ => Err(PLAIN),
    }
}

/// chartGuards.ts L83 `optionalText`：键不在为 `None`（JSON 的 null 不算缺省）。
pub fn optional_text(value: Option<&Value>, max: usize) -> Check<Option<String>> {
    value.map(|_| require_text(value, max)).transpose()
}

/// chartGuards.ts L48 `rejectUnknownKeys`。
pub fn reject_unknown_keys<S: AsRef<str>>(value: &Map<String, Value>, allowed: &[S]) -> Check<()> {
    let known = |key: &String| allowed.iter().any(|item| item.as_ref() == key);
    value.keys().all(known).then_some(()).ok_or(PLAIN)
}

/// `row[key]` 连同继承自 `Object.prototype` 的键：函数为安全类失败，对象为普通失败。
pub fn row_lookup<'a>(row: &'a Map<String, Value>, key: &str) -> Check<Option<&'a Value>> {
    match row.get(key) {
        Some(value) => Ok(Some(value)),
        None if PROTO_FUNCTIONS.contains(&key) => Err(SECURITY),
        None if key == PROTO_OBJECT => Err(PLAIN),
        None => Ok(None),
    }
}
