//! 导出文件的默认文件名（前端 `exportFileName.ts`）：`<标题>-<yyyyMMdd>.md`。标题里 Windows 不允许的
//! 字符与控制字符换成 `_`，去掉末尾的点和空格，避开 CON / NUL 等保留名，截到 `FILE_TITLE_MAX_CHARS` 字。

use std::sync::LazyLock;

use chrono::NaiveDate;
use regex::Regex;

use super::constants::{FILE_TITLE_MAX_CHARS, MARKDOWN_EXTENSION};
use super::safe::js_trim;

const RESERVED_SUFFIX: &str = "_";

static INVALID_FILE_CHARS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"[<>:"/\\|?*\x00-\x1f\x7f]"#).expect("valid file char regex"));
static WHITESPACE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s+").expect("valid whitespace regex"));
static TRAILING_DOTS_SPACES_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[. ]+$").expect("valid trailing regex"));
static RESERVED_NAME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$")
        .expect("valid reserved name regex")
});

pub(crate) fn sanitize_file_title(title: &str, fallback: &str) -> String {
    let name = INVALID_FILE_CHARS_RE.replace_all(title, "_");
    let name = WHITESPACE_RE.replace_all(&name, " ");
    let name: String = js_trim(&name).chars().take(FILE_TITLE_MAX_CHARS).collect();
    let mut name = TRAILING_DOTS_SPACES_RE.replace(&name, "").into_owned();
    if name.is_empty() {
        name = fallback.to_owned();
    }
    if RESERVED_NAME_RE.is_match(&name) {
        name.push_str(RESERVED_SUFFIX);
    }
    name
}

pub(crate) fn markdown_export_file_name(title: &str, date: NaiveDate, fallback: &str) -> String {
    let date = date.format("%Y%m%d");
    format!(
        "{}-{date}.{MARKDOWN_EXTENSION}",
        sanitize_file_title(title, fallback)
    )
}
