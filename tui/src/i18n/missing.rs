//! 查不到的键：当前语言、zh-CN 都没有时回落成键名本身（可见，不会是空串），
//! 并且每个键通知一次登记的钩子。
//!
//! 宿主依赖本库时打开 `host-i18n`，语言包只嵌入 `host-i18n-keys.json` 列的键（G4）。清单由
//! `scripts/gen-tui-host-i18n-keys.mjs --check` 兜底；万一漏了，宿主显示键名，同时经钩子写一条
//! warn 日志（`tui_bridge::text::install_missing_key_log`），排查时能直接看到缺哪个键。

use std::collections::BTreeSet;
use std::sync::{Mutex, OnceLock};

/// 缺键钩子，参数是完整键名（带命名空间）。
pub type MissingKeyHook = fn(&str);

static HOOK: OnceLock<MissingKeyHook> = OnceLock::new();
static REPORTED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
/// 去重表上限：调用方传来无数个不同的坏键时不无限占内存，超过后不再通知。
const REPORTED_MAX: usize = 256;

/// 登记缺键钩子；只认第一次，已登记过返回 `false`。
pub fn set_missing_key_hook(hook: MissingKeyHook) -> bool {
    HOOK.set(hook).is_ok()
}

/// 缺键时的显示：键名本身；登记了钩子就（每个键一次）通知。
pub(super) fn fallback(key: &str) -> String {
    if let Some(hook) = HOOK.get() {
        if first_time(key) {
            hook(key);
        }
    }
    key.to_owned()
}

fn first_time(key: &str) -> bool {
    let Ok(mut seen) = REPORTED.lock() else {
        return false;
    };
    if seen.len() >= REPORTED_MAX {
        return false;
    }
    seen.insert(key.to_owned())
}
