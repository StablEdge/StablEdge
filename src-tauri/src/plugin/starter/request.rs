//! 示例卡命令的入参与 Worker 返回值的小校验，从命令文件拆出便于单测。

use crate::plugin::manifest::{PluginContributions, PluginSurfaceKind, PluginSurfaceRef};

const MAX_LOCALE_LEN: usize = 35;

/// BCP 47 的宽松子集（`zh-CN`、`en`、`zh-Hant-TW`）；它会原样交给 Worker。
pub fn valid_locale(locale: &str) -> bool {
    !locale.is_empty()
        && locale.len() <= MAX_LOCALE_LEN
        && locale
            .split('-')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_alphanumeric()))
}

/// Worker 返回 `{"opens": {"kind": "workspace" | "window" | "page", "id": "..."}}` 时，
/// 只接受本插件清单声明过的界面；其他内容一律忽略。
pub fn declared_opens(
    contributions: &PluginContributions,
    result_json: &str,
) -> Option<PluginSurfaceRef> {
    let value: serde_json::Value = serde_json::from_str(result_json).ok()?;
    let opens: PluginSurfaceRef = serde_json::from_value(value.get("opens")?.clone()).ok()?;
    let id = opens.id.as_str();
    let declared = match opens.kind {
        PluginSurfaceKind::Workspace => contributions.workspaces.iter().any(|item| item.id == id),
        PluginSurfaceKind::Window => contributions.windows.iter().any(|item| item.id == id),
        PluginSurfaceKind::Page => contributions.pages.iter().any(|item| item.id == id),
    };
    declared.then_some(opens)
}
