//! Linux：第一次启动时，主窗口按登录页尺寸露面（实测 F-05）。
//!
//! Wayland 不许应用自己摆窗口位置：tao 的 `set_outer_position` 走 `gtk_window_move`，
//! Wayland 下不生效，所以 `setup.rs` 露面前的 `center()` 和 `window_lock_size` 末尾的
//! `center()` 都不起作用，窗口落在哪由合成器在第一次映射时按当时的尺寸决定，之后应用改尺寸
//! 时左上角不动。
//!
//! 第一次启动没有 window-state 记录（插件只在退出时落盘，见 `app_lifecycle` 注册插件处），
//! 窗口按 `tauri.conf.json` 的 1280×800 映射：在 1280×800 的屏上放不进工作区（GNOME 顶栏
//! 占去一截），GNOME 只好贴着左上角放；前端登录页随后把它缩到 960×720，左上角不动，就成了
//! 「贴在最左边、x 0～960」。之后再启动，插件把尺寸还原成上次退出时的 960×720，但配置下限
//! 是 1100 宽，还原被卡成 1100×720，GNOME 按它居中（左边 90），登录页再缩到 960，就偏左 70。
//!
//! 修法：没有记录、或记录的尺寸比配置下限小（上次是在登录页退出的）时，露面前先按登录页
//! 尺寸设好：这正是登录页马上要锁定的尺寸，合成器第一次映射时就按它居中，之后不再跳。
//! 记录不小于下限时不动，照旧用插件还原的尺寸。X11 下 `center()` 本来就有效，多设一次也无妨。

use std::path::Path;

use tauri::{LogicalSize, Manager, Size, Window};

/// 登录页尺寸，必须与前端 `src/platform/loginWindowLock.ts` 的 `LOGIN_WINDOW_WIDTH` /
/// `LOGIN_WINDOW_HEIGHT` 一致。
const LOGIN_WINDOW_WIDTH: f64 = 960.0;
const LOGIN_WINDOW_HEIGHT: f64 = 720.0;

/// `setup` 里主窗口露面前调用：没有可用的 window-state 记录时按登录页尺寸设好窗口。
pub(super) fn size_main_window_before_first_map(app: &tauri::App, window: &Window) {
    let Ok(config_dir) = app.path().app_config_dir() else {
        return;
    };
    let label = crate::commands::window_workspace::window_state_label(window.label());
    let config_min = app
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == window.label())
        .and_then(|config| config.min_width.zip(config.min_height));
    let scale = window.scale_factor().unwrap_or(1.0);
    if let Some(saved) = saved_size(&config_dir, label) {
        if !below_min(saved, scale, config_min) {
            return;
        }
    }
    let size = Size::Logical(LogicalSize {
        width: LOGIN_WINDOW_WIDTH,
        height: LOGIN_WINDOW_HEIGHT,
    });
    // 先放低下限：配置里的主界面下限（1100×600）比登录尺寸宽，不放低 set_size 会被卡住。
    // 登录页随后的 `window_lock_size` 也是把下限设成登录尺寸，这里只是提前一步。
    if let Err(error) = window.set_min_size(Some(size)) {
        tracing::warn!(%error, "failed to lower main window min size before first map");
        return;
    }
    if let Err(error) = window.set_size(size) {
        tracing::warn!(%error, "failed to size main window before first map");
    }
}

/// 记录的物理尺寸按 `scale` 折成逻辑尺寸后，宽或高小于配置下限：插件还原时会被下限卡住。
/// 配置没写下限就不算小。
fn below_min(saved: (u64, u64), scale: f64, config_min: Option<(f64, f64)>) -> bool {
    let Some((min_width, min_height)) = config_min else {
        return false;
    };
    let logical = |physical: u64| physical as f64 / scale.max(f64::MIN_POSITIVE);
    logical(saved.0) < min_width || logical(saved.1) < min_height
}

/// window-state 文件里这个窗口的物理尺寸记录；文件不在、读不了、格式不对都算没有。
fn saved_size(config_dir: &Path, label: &str) -> Option<(u64, u64)> {
    let path = config_dir.join(tauri_plugin_window_state::DEFAULT_FILENAME);
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| state_file_size(&text, label))
}

/// 纯函数，便于单测：`text` 是 window-state 文件内容，`label` 的宽高都大于 0 才算有记录
/// （插件把全零的记录当作没有，见其 `restore_state` 里和 `WindowState::default()` 的比较）。
fn state_file_size(text: &str, label: &str) -> Option<(u64, u64)> {
    let value = serde_json::from_str::<serde_json::Value>(text).ok()?;
    let dimension = |key: &str| {
        value
            .get(label)
            .and_then(|entry| entry.get(key))
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0)
    };
    let size = (dimension("width"), dimension("height"));
    (size.0 > 0 && size.1 > 0).then_some(size)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_size_counts_only_when_both_dimensions_are_positive() {
        let text = r#"{"main":{"width":1920,"height":1080,"x":0,"y":0}}"#;
        assert_eq!(state_file_size(text, "main"), Some((1920, 1080)));
        let zero = r#"{"main":{"width":0,"height":0}}"#;
        assert_eq!(state_file_size(zero, "main"), None);
        assert_eq!(state_file_size(r#"{"main":{"width":960}}"#, "main"), None);
    }

    #[test]
    fn saved_size_below_config_min_is_treated_as_login_exit() {
        let min = Some((1100.0, 600.0));
        // 上次在登录页退出：960 宽会被 1100 的下限卡住。
        assert!(below_min((960, 720), 1.0, min));
        assert!(!below_min((1280, 800), 1.0, min));
        // 物理尺寸按倍数折算：2 倍屏上 1920 物理宽只有 960 逻辑宽。
        assert!(below_min((1920, 1440), 2.0, min));
        assert!(!below_min((2560, 1600), 2.0, min));
        assert!(!below_min((960, 720), 1.0, None));
    }

    #[test]
    fn missing_label_or_broken_file_means_first_launch() {
        let text = r#"{"workspace":{"width":1280,"height":800}}"#;
        assert_eq!(state_file_size(text, "main"), None);
        assert_eq!(state_file_size("", "main"), None);
        assert_eq!(state_file_size("not json", "main"), None);
    }

    #[test]
    fn missing_state_file_means_first_launch() {
        let dir = std::env::temp_dir().join("stabledge-linux-first-map-missing");
        assert_eq!(saved_size(&dir, "main"), None);
    }
}
