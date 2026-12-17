//! `/settings <组>` 的可写面板（[`crate::settings_edit`]）借 [`SyncOverlay`] 多出的三件事；别的面板一律不管。

use super::{Action, SyncOverlay};
use crate::msg::RemoteError;

impl SyncOverlay {
    /// 写被拒了：面板自己处理掉（换当前值、出确认卡、写在顶上）回 `true`，否则由 App 提示。
    pub fn refuse(&mut self, error: &RemoteError) -> bool {
        match self {
            Self::Settings(panel) => {
                panel.refuse(error);
                true
            }
            #[cfg(not(feature = "me"))]
            Self::Join(panel) => panel.refuse(error),
            _ => false,
        }
    }

    /// 外部编辑器回来了（`None`：没改或出错，提示已由 App 给）。
    pub fn edited(&mut self, text: Option<String>) -> Action {
        match self {
            Self::Settings(panel) => panel.edited(text),
            _ => Action::Stay,
        }
    }

    /// 宿主推了 `settings_changed`：开着的正是这一组、又没在输入，回 `true` 由 App 重拉。
    pub fn settings_changed(&mut self, section: &str) -> bool {
        match self {
            Self::Settings(panel) => panel.settings_changed(section),
            _ => false,
        }
    }
}
