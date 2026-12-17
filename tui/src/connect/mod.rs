//! 连接中心、渠道与插件管理（方案 C t1d）的终端端：浮层状态机和 `App` 的接线。
//!
//! 三个面板共用一个浮层变体 `Overlay::Connect`（[`ConnectOverlay`]）：
//! - 插件管理（[`plugins`]）：启用 / 停用 / 卸载，输入本机包路径去安装；
//! - 插件安装（[`install`]）：预览签名、权限、升级差异，勾选后二次确认再装；
//! - 连接中心（[`center`]）：总览、渠道（连接器、账号、待审对象）和新建账号向导（[`wizard`]）。
//!
//! 状态机只管按键落到哪，调宿主在 `app_*.rs`。任务同步不在这里，见 `/sync`。

mod app_connect;
mod app_plugins;
pub mod center;
pub mod channels;
pub mod install;
pub mod plugins;
pub mod scan;
pub mod wizard;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::Value;

/// 命令名（`commands::COMMANDS` 里同名一项）。
pub const COMMAND: &str = "connect";
/// `/connect` 的子命令：直接打开渠道页、插件管理、安装本机包。
pub const ARG_CHANNELS: &str = "channels";
pub const ARG_PLUGINS: &str = "plugins";
pub const ARG_INSTALL: &str = "install";

/// `Overlay::Connect` 里装的面板（装箱：向导带输入缓冲和二维码矩阵）。
pub enum ConnectOverlay {
    Plugins(plugins::PluginManage),
    Install(install::PluginInstall),
    Center(center::Center),
}

/// 只留可见字符：粘贴里的换行、制表符一律去掉（这里的输入都是一行）。
pub fn visible(text: &str) -> impl Iterator<Item = char> + '_ {
    text.chars().filter(|c| !c.is_control())
}

/// 单行输入的按键：打字、退格、Ctrl+U 清空；返回 true 表示收下了。
pub fn edit(input: &mut String, key: &KeyEvent) -> bool {
    let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
    match key.code {
        KeyCode::Char('u') if ctrl => input.clear(),
        KeyCode::Char(c)
            if !key
                .modifiers
                .intersects(KeyModifiers::CONTROL | KeyModifiers::ALT) =>
        {
            input.push(c);
        }
        KeyCode::Backspace => {
            input.pop();
        }
        _ => return false,
    }
    true
}

/// 字符串字段；缺了或不是字符串为空串。
pub fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

/// 布尔字段；缺了为假。
pub fn flag(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool) == Some(true)
}

/// 字符串数组字段；不是数组为空，非字符串的项跳过。
pub fn strings(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// 光标上下移，停在 `[0, len)` 里。
pub fn step(cursor: &mut usize, code: KeyCode, len: usize) {
    match code {
        KeyCode::Up => *cursor = cursor.saturating_sub(1),
        KeyCode::Down => *cursor = (*cursor + 1).min(len.saturating_sub(1)),
        _ => {}
    }
}

#[cfg(test)]
#[path = "connect_tests.rs"]
mod tests;
