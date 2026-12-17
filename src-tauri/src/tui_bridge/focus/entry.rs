//! 专注会话里的单个目标：目标种类（终端 / 显示器 / 窗口）与一项目标的线上形状。
//!
//! 会话本身与登记表在 [`super::registry`]；这里只管一项目标自己的数据和它在 `focus.status`
//! 里长什么样。

use serde_json::{json, Value};

use super::body::Trigger;
use super::gate::SourceKind;
use super::lost::{LostReason, SavedWindow, StoppedKind};
use super::params::{KIND_DISPLAY, KIND_TERMINAL, KIND_WINDOW};
use crate::focus::capture::FocusTarget;
use crate::focus::region::FocusRegions;

/// `state` 的线上值。
pub(super) const STATE_WATCHING: &str = "watching";
pub(super) const STATE_LOST: &str = "lost";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum WatchKind {
    Terminal,
    Display,
    Window,
}

impl WatchKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Terminal => KIND_TERMINAL,
            Self::Display => KIND_DISPLAY,
            Self::Window => KIND_WINDOW,
        }
    }

    pub fn source(self) -> SourceKind {
        match self {
            Self::Terminal => SourceKind::Terminal,
            Self::Display => SourceKind::Display,
            Self::Window => SourceKind::Window,
        }
    }

    pub fn stopped(self) -> StoppedKind {
        match self {
            Self::Terminal => StoppedKind::Terminal,
            Self::Display => StoppedKind::Display,
            Self::Window => StoppedKind::Window,
        }
    }
}

/// 会话里的一个目标。
#[derive(Debug, Clone)]
pub(super) struct WatchEntry {
    pub watch_id: String,
    /// 宿主盯梢的 id；丢失后为 `None`（宿主那边已经停了）。
    pub host_watch_id: Option<String>,
    /// `terminal:<shell_id>` / `display:<index>` / `window:<hwnd>`。
    pub key: String,
    pub kind: WatchKind,
    pub label: String,
    /// 视觉目标盯的是什么；终端为 `None`。
    pub target: Option<FocusTarget>,
    pub shell_id: Option<String>,
    pub regions: FocusRegions,
    pub lost: Option<LostReason>,
    /// 窗口目标：开始盯时的进程名与标题，窗口关了按它找回。
    pub saved_window: Option<SavedWindow>,
    /// 终端最近一次命中（下一轮正文里写「命中关键词 error」）。
    pub last_trigger: Option<Trigger>,
}

impl WatchEntry {
    pub fn is_live(&self) -> bool {
        self.lost.is_none()
    }

    fn regions_set(&self) -> bool {
        self.regions.crop.is_some() || !self.regions.masks.is_empty()
    }

    /// `focus.status` 里 `watches[]` 的一项。
    pub fn json(&self) -> Value {
        let mut item = json!({
            "watch_id": self.watch_id,
            "key": self.key,
            "kind": self.kind.as_str(),
            "label": self.label,
            "state": if self.is_live() { STATE_WATCHING } else { STATE_LOST },
            "lost": self.lost,
            "regions_set": self.regions_set(),
        });
        // 视觉目标带上目标与屏蔽设置：`/focus edit` 拿它当 `focus.pick` 的 initial。
        if let Some(target) = &self.target {
            item["target"] = json!(target);
            item["regions"] = json!(self.regions);
        }
        item
    }
}
