//! 嵌入的语言包：编译期 `include_str!`（清单由 `tui/build.rs` 按文件是否存在生成），
//! 首次用到某个「语种 × 命名空间」时才解析，之后常驻。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

include!(concat!(env!("OUT_DIR"), "/i18n_files.rs"));

/// 一份扁平语言包：键 → 文案（同图形版 `resources.ts` 的 `Record<string, string>`）。
pub(super) type Table = HashMap<String, String>;

type Cache = Mutex<HashMap<(usize, usize), &'static Table>>;

static CACHE: OnceLock<Cache> = OnceLock::new();

pub(super) fn locale_index(tag: &str) -> Option<usize> {
    LOCALES.iter().position(|l| *l == tag)
}

pub(super) fn locale_tag(index: usize) -> &'static str {
    LOCALES.get(index).copied().unwrap_or(LOCALES[0])
}

pub(super) fn supported() -> &'static [&'static str] {
    &LOCALES
}

fn namespace_index(ns: &str) -> Option<usize> {
    NAMESPACES.iter().position(|n| *n == ns)
}

/// 只收字符串值；坏文件当空表（缺键会回落到 zh-CN 或键名，不至于崩）。
fn parse(raw: &str) -> Table {
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str(raw) else {
        return Table::new();
    };
    map.into_iter()
        .filter_map(|(k, v)| match v {
            serde_json::Value::String(text) => Some((k, text)),
            _ => None,
        })
        .collect()
}

/// 某语种某命名空间的表；没嵌入（文件还不存在、命名空间不在清单里）返回 `None`。
pub(super) fn table(locale: usize, ns: &str) -> Option<&'static Table> {
    let ns_index = namespace_index(ns)?;
    let raw = FILES.get(locale)?.get(ns_index).copied().flatten()?;
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    let entry = guard
        .entry((locale, ns_index))
        .or_insert_with(|| Box::leak(Box::new(parse(raw))));
    Some(*entry)
}
