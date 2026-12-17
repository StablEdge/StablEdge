//! 存储与更新说明的终端入口（`/storage`、`/changelog`，支9b）。
//!
//! 业务都在宿主：占用统计、数据位置迁移、清过期产出与无主影子仓库、保留天数与 AI 运行预算走图形版设置 › 存储
//! 同一份主体，更新说明读打包随附的同一份公告。这里只管命令、参数和显示。
//!
//! 写操作都分两步：先预览（宿主只数不写），再 `/storage confirm` 执行。删了回不来的（插件数据迁移会删旧目录、
//! 两类清理）要照抄预览里给的确认文字：`/storage confirm <文字>`；宿主再核对一遍，对不上什么都不做。
//!
//! 两条命令只在宿主明确列出能力时出现（`storage.usage` / `storage.locations` / `storage.cleanup` 任一项，
//! `changelog`）；各子命令另看自己那一项。看不到时仍认得命令，只提示升级。

mod app;
mod changes;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};

use crate::app::App;
use crate::commands::{Command, Group};
use crate::protocol::host_info::{
    HostInfo, CHANGELOG, STORAGE_CLEANUP, STORAGE_LOCATIONS, STORAGE_USAGE,
};
use crate::protocol::storage::{cleanup_kinds, methods, migrate_kinds, params};

pub const STORAGE_COMMAND: &str = "storage";
pub const CHANGELOG_COMMAND: &str = "changelog";

/// 命令表里的两行（登记在 [`GROUP`]）；args / desc 存语言键。
pub const STORAGE: Command = Command {
    name: STORAGE_COMMAND,
    aliases: &[],
    args: "tui:storage.command.args",
    desc: "tui:storage.command.desc",
};
pub const CHANGELOG_CMD: Command = Command {
    name: CHANGELOG_COMMAND,
    aliases: &[],
    args: "tui:changelog.command.args",
    desc: "tui:changelog.command.desc",
};

/// 跟着界面语言变的别名（登记在 [`GROUP`]）。
pub const STORAGE_ALIAS_KEY: &str = "tui:storage.command.alias";
pub const CHANGELOG_ALIAS_KEY: &str = "tui:changelog.command.alias";

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）。
pub const GROUP: Group = Group {
    commands: &[STORAGE, CHANGELOG_CMD],
    aliases: &[
        (STORAGE_COMMAND, STORAGE_ALIAS_KEY),
        (CHANGELOG_COMMAND, CHANGELOG_ALIAS_KEY),
    ],
    visible: command_visible,
    run: App::storage_command,
};

/// 子命令（英文字面，`/help` 里的用法说明走语言键）。
pub mod subs {
    pub const USAGE: &str = "usage";
    pub const LOCATIONS: &str = "locations";
    pub const MIGRATE: &str = "migrate";
    pub const CLEANUP: &str = "cleanup";
    pub const CONFIRM: &str = "confirm";
    pub const CANCEL: &str = "cancel";
    pub const RETENTION: &str = "retention";
    pub const BUDGET: &str = "budget";
}

/// 命令表没有 App 可问：连上（重连）时把宿主有没有这四项能力记在这里。
static USAGE_ON: AtomicBool = AtomicBool::new(false);
static LOCATIONS_ON: AtomicBool = AtomicBool::new(false);
static CLEANUP_ON: AtomicBool = AtomicBool::new(false);
static CHANGELOG_ON: AtomicBool = AtomicBool::new(false);

/// 记下宿主报的能力（`apply_hello` 调）。换了宿主，上一个宿主的待确认操作作废。
pub fn publish_available(host: &HostInfo) {
    for (on, capability) in [
        (&USAGE_ON, STORAGE_USAGE),
        (&LOCATIONS_ON, STORAGE_LOCATIONS),
        (&CLEANUP_ON, STORAGE_CLEANUP),
        (&CHANGELOG_ON, CHANGELOG),
    ] {
        on.store(host.lists(capability), Ordering::Relaxed);
    }
    set_pending(None);
}

/// 这条命令现在列不列；不是本组命令时 `None`。
pub fn command_visible(name: &str) -> Option<bool> {
    let on = |flag: &AtomicBool| flag.load(Ordering::Relaxed);
    match name {
        STORAGE_COMMAND => Some(on(&USAGE_ON) || on(&LOCATIONS_ON) || on(&CLEANUP_ON)),
        CHANGELOG_COMMAND => Some(on(&CHANGELOG_ON)),
        _ => None,
    }
}

/// `/storage` 的这个子命令宿主支不支持（不认得的子命令算支持，交给用法提示）。
pub fn sub_available(sub: &str) -> bool {
    let flag = match sub {
        subs::USAGE => &USAGE_ON,
        subs::LOCATIONS | subs::MIGRATE => &LOCATIONS_ON,
        subs::CLEANUP | subs::RETENTION | subs::BUDGET => &CLEANUP_ON,
        _ => return true,
    };
    flag.load(Ordering::Relaxed)
}

/// 预览过、等 `/storage confirm` 的一次写操作。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Pending {
    /// 迁移：宿主记着的预览 id；要照抄的文字（只有插件数据迁移有）。
    Migrate {
        preview_id: String,
        confirm_text: Option<String>,
    },
    /// 清理：种类（`cleanup_kinds`）与要照抄的文字。
    Cleanup {
        kind: &'static str,
        confirm_text: String,
    },
}

impl Pending {
    /// 执行时要照抄的文字。
    pub fn confirm_text(&self) -> Option<&str> {
        match self {
            Self::Migrate { confirm_text, .. } => confirm_text.as_deref(),
            Self::Cleanup { confirm_text, .. } => Some(confirm_text),
        }
    }

    /// 执行请求：方法名与参数。`typed` 是用户照抄的文字（宿主核对，不在本端比）。
    pub fn request(&self, typed: Option<&str>) -> (&'static str, Value) {
        let mut body = match self {
            Self::Migrate { preview_id, .. } => (
                methods::STORAGE_LOCATIONS_MIGRATE,
                json!({ params::PREVIEW_ID: preview_id }),
            ),
            Self::Cleanup { kind, .. } => {
                (methods::STORAGE_CLEANUP_RUN, json!({ params::KIND: kind }))
            }
        };
        body.1[params::CONFIRM] = Value::Bool(true);
        if let Some(text) = typed {
            body.1[params::CONFIRM_TEXT] = Value::from(text);
        }
        body
    }
}

/// 待确认的操作（命令表的函数拿不到 App 字段，放在这里）。
static PENDING: Mutex<Option<Pending>> = Mutex::new(None);

pub fn set_pending(next: Option<Pending>) {
    if let Ok(mut pending) = PENDING.lock() {
        *pending = next;
    }
}

pub fn pending() -> Option<Pending> {
    PENDING.lock().ok().and_then(|pending| pending.clone())
}

/// `/storage migrate` 的种类词 → 线上 `kind`：`kb` / `plugins`，或直接写线上取值。
pub fn migrate_kind(word: &str) -> Option<&'static str> {
    match word.to_ascii_lowercase().as_str() {
        "kb" | migrate_kinds::KNOWLEDGE_BASE => Some(migrate_kinds::KNOWLEDGE_BASE),
        "plugins" | migrate_kinds::PLUGIN_DATA => Some(migrate_kinds::PLUGIN_DATA),
        _ => None,
    }
}

/// `/storage cleanup` 的种类词 → 线上 `kind`：`outputs` / `orphans`，或直接写线上取值。
pub fn cleanup_kind(word: &str) -> Option<&'static str> {
    match word.to_ascii_lowercase().as_str() {
        cleanup_kinds::OUTPUTS => Some(cleanup_kinds::OUTPUTS),
        "orphans" | cleanup_kinds::SHADOW_ORPHANS => Some(cleanup_kinds::SHADOW_ORPHANS),
        _ => None,
    }
}

const KIB: u64 = 1024;
const MIB: u64 = KIB * KIB;
const GIB: u64 = MIB * KIB;
const TIB: u64 = GIB * KIB;

/// 大小写法 → 字节数：数字（可带小数）加单位 `B` / `KB` / `MB` / `GB` / `TB`（按 1024 进，`K`、`KiB` 等写法
/// 也认，不分大小写）；不写单位按 GB。认不出时 `None`。
pub fn parse_size(text: &str) -> Option<u64> {
    let text = text.trim();
    let split = text
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(text.len());
    let (number, unit) = text.split_at(split);
    let value: f64 = number.parse().ok()?;
    let scale = match unit.trim().to_ascii_lowercase().as_str() {
        "b" => 1,
        "k" | "kb" | "kib" => KIB,
        "m" | "mb" | "mib" => MIB,
        "" | "g" | "gb" | "gib" => GIB,
        "t" | "tb" | "tib" => TIB,
        _ => return None,
    };
    let bytes = value * scale as f64;
    (bytes.is_finite() && bytes >= 0.0).then(|| bytes.round() as u64)
}

/// 天数：非负整数。
pub fn parse_days(text: &str) -> Option<u64> {
    text.trim().parse().ok()
}

/// 字节数 → 简短的大小（B / KB / MB / GB / TB，保留一位小数）。
pub fn bytes_label(bytes: u64) -> String {
    let (unit, scale) = match bytes {
        b if b < KIB => return format!("{b} B"),
        b if b < MIB => ("KB", KIB),
        b if b < GIB => ("MB", MIB),
        b if b < TIB => ("GB", GIB),
        _ => ("TB", TIB),
    };
    let tenths = u128::from(bytes) * 10 / u128::from(scale);
    format!("{}.{} {unit}", tenths / 10, tenths % 10)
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

/// 字符串数组 → 用逗号拼起来（插件 id 等，原样显示）。
fn joined(v: &Value, key: &str) -> String {
    items(v, key)
        .iter()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join(LIST_SEPARATOR)
}

/// 列表项之间的分隔。
const LIST_SEPARATOR: &str = ", ";

#[cfg(test)]
#[path = "storage_tests.rs"]
mod tests;
