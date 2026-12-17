//! 选择小窗本身：普通有标题栏的窗口，置顶、居中、先隐藏，前端 bootstrap 后显示。
//! 建窗写法参照 `plugin/window/builder.rs`，但不走插件窗口那套规格与背板（这里不透明、不无框）。

use std::time::Duration;

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use super::{registry, PickOutcome};
use crate::ipc::constants::windows::FOCUS_PICKER_WINDOW_PREFIX;

/// 小窗初始大小（逻辑像素）：一排放得下四五张缩略图卡片，屏蔽裁切的大图也看得清。
pub(super) const WINDOW_WIDTH: f64 = 960.0;
pub(super) const WINDOW_HEIGHT: f64 = 680.0;
/// 最小尺寸：再小卡片和按钮就挤在一起了。
const MIN_WIDTH: f64 = 640.0;
const MIN_HEIGHT: f64 = 480.0;
/// 建窗时的标题用产品名（不翻译）；前端 bootstrap 时换成界面语言的标题。
const INITIAL_TITLE: &str = crate::brand::DISPLAY_NAME;
/// 前端传来的标题最多留这么多字符。
pub(crate) const MAX_TITLE_CHARS: usize = 120;
/// 前端迟迟不调 bootstrap（加载慢、脚本出错）时宿主自己显示，免得用户对着看不见的窗口等到超时。
const REVEAL_FALLBACK: Duration = Duration::from_secs(8);

/// 小窗 label：`focus-picker-<pick_id>`。
pub(super) fn label_for(pick_id: &str) -> String {
    format!("{FOCUS_PICKER_WINDOW_PREFIX}{pick_id}")
}

/// 从 label 取回 `pick_id`；不是选择小窗或没有 id 返回 `None`。
pub(crate) fn pick_id_of(label: &str) -> Option<&str> {
    label
        .strip_prefix(FOCUS_PICKER_WINDOW_PREFIX)
        .filter(|pick_id| !pick_id.is_empty())
}

/// 隐藏建窗，挂上关窗即取消的钩子，并安排兜底显示。
pub(super) fn open(app: &AppHandle, pick_id: &str) -> Result<(), String> {
    let label = label_for(pick_id);
    let created = WebviewWindowBuilder::new(app, &label, WebviewUrl::default())
        .title(INITIAL_TITLE)
        .inner_size(WINDOW_WIDTH, WINDOW_HEIGHT)
        .min_inner_size(MIN_WIDTH, MIN_HEIGHT)
        .resizable(true)
        .decorations(true)
        .always_on_top(true)
        .center()
        .focused(true)
        .visible(false)
        .build()
        .map_err(|error| error.to_string())?;
    let host = AsRef::<tauri::Webview>::as_ref(&created).window();
    crate::commands::window_workspace::apply_app_icon(&host);
    let watched = pick_id.to_owned();
    created.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
        ) && registry::settle(&watched, PickOutcome::Cancelled)
        {
            tracing::info!(pick_id = %watched, "focus picker window closed without submit");
        }
    });
    schedule_reveal_fallback(app.clone(), pick_id.to_owned());
    Ok(())
}

fn schedule_reveal_fallback(app: AppHandle, pick_id: String) {
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(REVEAL_FALLBACK).await;
        if !registry::is_pending(&pick_id) {
            return;
        }
        let Some(window) = app.get_window(&label_for(&pick_id)) else {
            return;
        };
        if !window.is_visible().unwrap_or(false) {
            tracing::warn!(%pick_id, "focus picker did not bootstrap in time; revealing");
            show(&window);
        }
    });
}

/// 换成前端给的标题（裁掉空白、截断）并显示、聚焦。可重复调用。
pub(crate) fn reveal(app: &AppHandle, pick_id: &str, title: Option<&str>) {
    let Some(window) = app.get_window(&label_for(pick_id)) else {
        return;
    };
    if let Some(title) = title.map(str::trim).filter(|title| !title.is_empty()) {
        let title: String = title.chars().take(MAX_TITLE_CHARS).collect();
        if let Err(error) = window.set_title(&title) {
            tracing::debug!(%error, "focus picker title not applied");
        }
    }
    show(&window);
}

fn show(window: &tauri::Window) {
    let shown = window
        .show()
        .and_then(|()| window.unminimize())
        .and_then(|()| window.set_focus());
    if let Err(error) = shown {
        tracing::warn!(%error, "focus picker window not revealed");
    }
}

/// 关窗（宿主发完结果后、超时、调用方被丢掉）。窗口已经没了什么都不做。
pub(crate) fn close(app: &AppHandle, pick_id: &str) {
    if let Some(window) = app.get_window(&label_for(pick_id)) {
        if let Err(error) = window.destroy() {
            tracing::debug!(%error, "focus picker window destroy failed");
        }
    }
}
