//! Office 文档（`/doc`）与媒体（`/media`）的终端入口（支2b）。
//!
//! 业务都在宿主：版本列表与恢复、检查文档、读表格、查找、用本机软件打开走图形版同一份主体，媒体另存走媒体查看器
//! 的「另存为」，转写走 Agent 工具 `transcribe_media` 同一条链。这里只管命令、参数和显示。改文档不在终端里直接做：
//! 在对话里让 Agent 改（改前改后都留可恢复的版本），`/doc edit` 只提示这一点。
//!
//! 两条命令只在宿主明确列出能力时出现（`office.read` / `media.manage`）；`/doc restore` 另要 `office.restore`。
//! 看不到时仍认得命令，只提示升级。

mod app;
mod media;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};

use crate::app::App;
use crate::commands::{Command, Group};
use crate::protocol::host_info::{HostInfo, MEDIA_MANAGE, OFFICE_READ, OFFICE_RESTORE};

pub const DOC_COMMAND: &str = "doc";
pub const MEDIA_COMMAND: &str = "media";

/// 命令表里的两行（登记在 [`GROUP`]）；args / desc 存语言键。
pub const DOC: Command = Command {
    name: DOC_COMMAND,
    aliases: &[],
    args: "tui:doc.command.args",
    desc: "tui:doc.command.desc",
};
pub const MEDIA: Command = Command {
    name: MEDIA_COMMAND,
    aliases: &[],
    args: "tui:media.command.args",
    desc: "tui:media.command.desc",
};

/// 跟着界面语言变的别名（登记在 [`GROUP`]）。
pub const DOC_ALIAS_KEY: &str = "tui:doc.command.alias";
pub const MEDIA_ALIAS_KEY: &str = "tui:media.command.alias";

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）。
pub const GROUP: Group = Group {
    commands: &[DOC, MEDIA],
    aliases: &[
        (DOC_COMMAND, DOC_ALIAS_KEY),
        (MEDIA_COMMAND, MEDIA_ALIAS_KEY),
    ],
    visible: command_visible,
    run: App::doc_command,
};

/// 子命令（英文字面，`/help` 里的用法说明走语言键）。
pub mod subs {
    pub const VERSIONS: &str = "versions";
    pub const RESTORE: &str = "restore";
    pub const INSPECT: &str = "inspect";
    pub const READ: &str = "read";
    pub const FIND: &str = "find";
    pub const OPEN: &str = "open";
    pub const EDIT: &str = "edit";
    pub const COPY: &str = "copy";
    pub const TRANSCRIBE: &str = "transcribe";
}

/// 恢复版本时的确认词：英文字面，或当前语言的确认词（语言键 `tui:doc.confirmWord`）。
pub const CONFIRM_WORD: &str = "yes";
pub const CONFIRM_WORD_KEY: &str = "tui:doc.confirmWord";

/// 命令表没有 App 可问：连上（重连）时把宿主有没有这三项能力记在这里。
static DOC_ON: AtomicBool = AtomicBool::new(false);
static RESTORE_ON: AtomicBool = AtomicBool::new(false);
static MEDIA_ON: AtomicBool = AtomicBool::new(false);

/// 记下宿主报的能力（`apply_hello` 调）。
pub fn publish_available(host: &HostInfo) {
    for (on, capability) in [
        (&DOC_ON, OFFICE_READ),
        (&RESTORE_ON, OFFICE_RESTORE),
        (&MEDIA_ON, MEDIA_MANAGE),
    ] {
        on.store(host.lists(capability), Ordering::Relaxed);
    }
}

/// 这条命令现在列不列；不是本组命令时 `None`。
pub fn command_visible(name: &str) -> Option<bool> {
    match name {
        DOC_COMMAND => Some(DOC_ON.load(Ordering::Relaxed)),
        MEDIA_COMMAND => Some(MEDIA_ON.load(Ordering::Relaxed)),
        _ => None,
    }
}

/// 宿主能不能恢复版本（`office.restore`）。
pub fn restore_available() -> bool {
    RESTORE_ON.load(Ordering::Relaxed)
}

/// 按空白拆参数；双引号里的空白不拆（路径里有空格时用），引号本身去掉。反斜杠不转义（Windows 路径）。
pub fn split_args(args: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let (mut quoted, mut started) = (false, false);
    for ch in args.chars() {
        match ch {
            '"' => {
                quoted = !quoted;
                started = true;
            }
            c if c.is_whitespace() && !quoted => {
                if started {
                    out.push(std::mem::take(&mut current));
                    started = false;
                }
            }
            c => {
                current.push(c);
                started = true;
            }
        }
    }
    if started {
        out.push(current);
    }
    out
}

/// 从 0 数的列号 → 列字母（0 → A，26 → AA）。
pub fn col_letters(col: u64) -> String {
    let mut letters = Vec::new();
    let mut c = col;
    loop {
        let digit = u8::try_from(c % 26).unwrap_or_default();
        letters.push(char::from(b'A' + digit));
        if c < 26 {
            break;
        }
        c = c / 26 - 1;
    }
    letters.iter().rev().collect()
}

/// 从 0 数的行列 → A1 写法的单元格名。
pub fn cell_name(row: u64, col: u64) -> String {
    format!("{}{}", col_letters(col), row + 1)
}

/// 字节数 → 简短的大小（B / KB / MB，保留一位小数）。
pub fn size_label(bytes: u64) -> String {
    const KIB: u64 = 1024;
    const MIB: u64 = KIB * KIB;
    let (unit, scale) = match bytes {
        b if b < KIB => return format!("{b} B"),
        b if b < MIB => ("KB", KIB),
        _ => ("MB", MIB),
    };
    let tenths = bytes * 10 / scale;
    format!("{}.{} {unit}", tenths / 10, tenths % 10)
}

/// 毫秒时间戳 → 本地时刻 `2025-11-24 15:03`；认不出时为空。
pub fn time_label(ms: i64) -> String {
    use chrono::TimeZone;
    chrono::Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|at| at.format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_default()
}

/// 上次 `/doc versions` 列出的一条版本：`/doc restore <序号>` 照它恢复。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListedVersion {
    pub path: String,
    pub thread_id: String,
    pub version_id: String,
    pub time: String,
}

/// 上次列出的版本（命令表的函数拿不到 App 字段，放在这里）。
static LISTED: Mutex<Vec<ListedVersion>> = Mutex::new(Vec::new());

pub fn set_listed(items: Vec<ListedVersion>) {
    if let Ok(mut listed) = LISTED.lock() {
        *listed = items;
    }
}

/// 第 `n` 条（从 1 数）。
pub fn listed(n: usize) -> Option<ListedVersion> {
    let listed = LISTED.lock().ok()?;
    n.checked_sub(1).and_then(|i| listed.get(i).cloned())
}

/// 版本记录（宿主 `OfficeVersionRecord`，camelCase）→ 列表里的一条；缺 id 时 `None`。
pub fn listed_version(record: &Value) -> Option<ListedVersion> {
    let field = |key: &str| record.get(key).and_then(Value::as_str).unwrap_or_default();
    let version_id = field("versionId");
    let thread_id = field("threadId");
    if version_id.is_empty() || thread_id.is_empty() {
        return None;
    }
    let time = record
        .get("createdAtMs")
        .and_then(Value::as_i64)
        .map(time_label)
        .unwrap_or_default();
    Some(ListedVersion {
        path: field("path").to_owned(),
        thread_id: thread_id.to_owned(),
        version_id: version_id.to_owned(),
        time,
    })
}

/// `/doc find` 的查询：同编辑器会话查询的 `find`（字段 camelCase），全簿找值。
pub fn find_query(text: &str, limit: u64) -> Value {
    json!({
        "kind": "find",
        "sheetId": null,
        "range": null,
        "text": text,
        "matchCase": false,
        "wholeCell": false,
        "lookIn": "values",
        "limit": limit,
    })
}

/// 是不是恢复版本的确认词（英文不分大小写，或当前语言的确认词）。
pub fn is_confirm_word(word: &str) -> bool {
    word.eq_ignore_ascii_case(CONFIRM_WORD) || word == crate::i18n::t(CONFIRM_WORD_KEY)
}

fn num(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_u64).unwrap_or_default()
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

/// `read_range` 的一行（`{r, cells: [{c, v}]}`，从 0 数）→ `A3=… B3=…`。
pub fn range_row(row: &Value) -> String {
    let r = num(row, "r");
    let cells: Vec<String> = items(row, "cells")
        .iter()
        .map(|cell| format!("{}={}", cell_name(r, num(cell, "c")), str_of(cell, "v")))
        .collect();
    cells.join(CELL_SEPARATOR)
}

/// 一处查找结果（`{sheetId, r, c}`）→ `工作表名!B3`；工作表按 `sheets` 的 `sheetId` 认名字。
pub fn hit_label(hit: &Value, sheets: &[Value]) -> String {
    let name = sheets
        .iter()
        .find(|sheet| sheet.get("sheetId").is_some() && sheet.get("sheetId") == hit.get("sheetId"))
        .map(|sheet| str_of(sheet, "name"))
        .unwrap_or_default();
    format!("{name}!{}", cell_name(num(hit, "r"), num(hit, "c")))
}

/// 单元格之间的分隔。
const CELL_SEPARATOR: &str = "  ";

/// `/media transcribe <文件> [选项…]` 的参数（不含 `thread_id`）。选项：`speakers`、`timestamps`、
/// `start=…`、`end=…`、`lang=…`，其余当导出格式。认不出的 `键=值` 回 `None`（提示用法）。
pub fn transcribe_params(path: &str, options: &[String]) -> Option<Value> {
    let mut params = json!({ "path": path });
    let mut formats = Vec::new();
    for option in options {
        match option.split_once('=') {
            Some((key, value)) => {
                let name = match key {
                    "start" | "end" => key,
                    "lang" | "language" => "language",
                    _ => return None,
                };
                params[name] = match value.parse::<f64>() {
                    Ok(seconds) if name != "language" => json!(seconds),
                    _ => Value::from(value),
                };
            }
            None if option == "speakers" || option == "timestamps" => {
                params[option.as_str()] = Value::Bool(true);
            }
            None => formats.push(Value::from(option.to_ascii_lowercase())),
        }
    }
    if !formats.is_empty() {
        params["formats"] = Value::Array(formats);
    }
    Some(params)
}

#[cfg(test)]
#[path = "doc_tests.rs"]
mod tests;
