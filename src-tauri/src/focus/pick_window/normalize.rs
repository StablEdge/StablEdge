//! 小窗提交上来的选择在宿主这边再收一遍：key 按 `target` 重算、去重，排除的窗口（按句柄或进程）丢掉，
//! 最小化按当前窗口状态重填，屏蔽裁切只留选中目标的、并按宿主上限校验。纯函数，便于单测。

use std::collections::{HashMap, HashSet};

use super::{target_key, PickedTarget};
use crate::focus::capture::{FocusTarget, WindowInfo};
use crate::focus::region::FocusRegions;

/// 一次最多交回这么多目标。只是挡住异常大的载荷；业务上的目标上限由专注 runner 校验。
pub(crate) const MAX_SUBMITTED_TARGETS: usize = 64;
/// 名字最多留这么多字符（窗口标题可能很长）。
pub(crate) const MAX_LABEL_CHARS: usize = 200;

/// 提交被拒的原因（命令层转成错误码）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SubmitError {
    TooManyTargets(usize),
    InvalidRegions { key: String, reason: String },
}

impl std::fmt::Display for SubmitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooManyTargets(count) => {
                write!(f, "too many targets: {count} > {MAX_SUBMITTED_TARGETS}")
            }
            Self::InvalidRegions { key, reason } => {
                write!(f, "invalid regions for {key}: {reason}")
            }
        }
    }
}

/// 收好提交的目标与屏蔽裁切。`windows` 是宿主当前列得出的窗口（只用来认进程与最小化）。
pub(crate) fn normalize_submission(
    targets: Vec<PickedTarget>,
    regions: HashMap<String, FocusRegions>,
    exclude_pids: &[u32],
    exclude_hwnds: &[i64],
    windows: &[WindowInfo],
) -> Result<(Vec<PickedTarget>, HashMap<String, FocusRegions>), SubmitError> {
    if targets.len() > MAX_SUBMITTED_TARGETS {
        return Err(SubmitError::TooManyTargets(targets.len()));
    }
    let mut seen = HashSet::new();
    let mut kept = Vec::with_capacity(targets.len());
    for target in targets {
        let key = target_key(&target.target);
        if !seen.insert(key.clone()) {
            continue;
        }
        let window = match &target.target {
            FocusTarget::Window { hwnd } => windows.iter().find(|info| info.hwnd == *hwnd),
            FocusTarget::Display { .. } | FocusTarget::Portal { .. } => None,
        };
        let excluded_hwnd = match &target.target {
            FocusTarget::Window { hwnd } => exclude_hwnds.contains(hwnd),
            FocusTarget::Display { .. } | FocusTarget::Portal { .. } => false,
        };
        if excluded_hwnd || window.is_some_and(|info| exclude_pids.contains(&info.pid)) {
            continue;
        }
        let minimized = match (&target.target, window) {
            (FocusTarget::Display { .. } | FocusTarget::Portal { .. }, _) => false,
            (FocusTarget::Window { .. }, Some(info)) => info.minimized,
            // 列不出来（刚关掉）：照前端给的，丢失由 runner 判定。
            (FocusTarget::Window { .. }, None) => target.minimized,
        };
        let label = clean_label(&target.label, &key);
        kept.push(PickedTarget {
            key,
            target: target.target,
            label,
            minimized,
        });
    }
    let mut kept_regions = HashMap::new();
    for (key, region) in regions {
        // 只留留下来的目标的（被排除、重复的都不算）。
        if !kept.iter().any(|target| target.key == key) {
            continue;
        }
        region
            .validate()
            .map_err(|reason| SubmitError::InvalidRegions {
                key: key.clone(),
                reason,
            })?;
        if region.crop.is_some() || !region.masks.is_empty() {
            kept_regions.insert(key, region);
        }
    }
    Ok((kept, kept_regions))
}

/// 去掉首尾空白与控制字符、截断；空了用 key 兜底。
fn clean_label(label: &str, key: &str) -> String {
    let cleaned: String = label
        .trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(MAX_LABEL_CHARS)
        .collect();
    if cleaned.is_empty() {
        key.to_owned()
    } else {
        cleaned
    }
}
