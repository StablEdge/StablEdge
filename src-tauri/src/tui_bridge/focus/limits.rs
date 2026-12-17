//! 专注的上限校验：超了一律 `TUI_BRIDGE_FOCUS_LIMIT`，错误里带上限数字。

use super::keys;
use crate::focus::region::{FocusRegions, MAX_MASKS};
use crate::tui_bridge::protocol::{codes, BridgeError};
use crate::tui_bridge::text::localized;

/// 最多同时盯几个终端。出处 `python/app/api/agent/focus_contracts.py` 的 `FOCUS_TERMINALS_MAX`：
/// 终端列表每轮都进 sidecar 的 focus head，超了整轮会被 sidecar 校验拒掉。
pub(super) const MAX_TERMINALS: usize = 16;
/// 屏幕与窗口（视觉目标）最多几个。图形版的 picker 不限目标数，这是宿主自定的：每个视觉目标
/// 每轮附一张截图、每秒取一帧，8 个已经是一轮里看得过来、机器也扛得住的量。
pub(super) const MAX_VISUAL_TARGETS: usize = 8;
/// 工作要求最多多少字符。出处同上 `FOCUS_SYSTEM_PROMPT_MAX_CHARS`（按 Python `len`，即码点数）。
pub(super) const MAX_REQUIREMENT_CHARS: usize = 8000;
/// 终端名字最多多少字符。出处同上 `FocusTerminal.label` 的 `max_length`。
pub(super) const MAX_TERMINAL_LABEL_CHARS: usize = 200;

fn limit_error(key: &str, max: usize) -> BridgeError {
    localized(codes::FOCUS_LIMIT, key, &[("max", &max.to_string())])
}

/// 加上这批之后终端、视觉目标各有几个：都不能超。
pub(super) fn check_counts(terminals: usize, visual: usize) -> Result<(), BridgeError> {
    if terminals > MAX_TERMINALS {
        return Err(limit_error(keys::TOO_MANY_TERMINALS, MAX_TERMINALS));
    }
    if visual > MAX_VISUAL_TARGETS {
        return Err(limit_error(keys::TOO_MANY_TARGETS, MAX_VISUAL_TARGETS));
    }
    Ok(())
}

pub(super) fn check_requirement(requirement: &str) -> Result<(), BridgeError> {
    if requirement.chars().count() > MAX_REQUIREMENT_CHARS {
        return Err(limit_error(
            keys::REQUIREMENT_TOO_LONG,
            MAX_REQUIREMENT_CHARS,
        ));
    }
    Ok(())
}

/// 用户自己画的蒙版不能超过 [`MAX_MASKS`]（排除终端版窗口的蒙版另算，只占剩下的名额）。
pub(super) fn check_regions(regions: &FocusRegions) -> Result<(), BridgeError> {
    if regions.masks.len() > MAX_MASKS {
        return Err(limit_error(keys::TOO_MANY_MASKS, MAX_MASKS));
    }
    Ok(())
}

/// 截到 `max` 个字符（按码点）。
pub(super) fn clip_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::focus::region::RelativeRect;

    #[test]
    fn counts_at_the_limit_pass_and_one_more_fails() {
        assert!(check_counts(MAX_TERMINALS, MAX_VISUAL_TARGETS).is_ok());
        let terminals = check_counts(MAX_TERMINALS + 1, 0).unwrap_err();
        assert_eq!(terminals.code, codes::FOCUS_LIMIT);
        let visual = check_counts(0, MAX_VISUAL_TARGETS + 1).unwrap_err();
        assert_eq!(visual.code, codes::FOCUS_LIMIT);
    }

    #[test]
    fn limits_match_the_sidecar_contract() {
        assert_eq!(MAX_TERMINALS, 16);
        assert_eq!(MAX_REQUIREMENT_CHARS, 8000);
        assert_eq!(MAX_MASKS, 16);
    }

    #[test]
    fn requirement_length_counts_characters_not_bytes() {
        assert!(check_requirement(&"盯".repeat(MAX_REQUIREMENT_CHARS)).is_ok());
        let error = check_requirement(&"盯".repeat(MAX_REQUIREMENT_CHARS + 1)).unwrap_err();
        assert_eq!(error.code, codes::FOCUS_LIMIT);
    }

    #[test]
    fn too_many_masks_is_a_limit_error() {
        let rect = RelativeRect {
            x: 0.0,
            y: 0.0,
            width: 0.1,
            height: 0.1,
        };
        let ok = FocusRegions {
            crop: None,
            masks: vec![rect; MAX_MASKS],
        };
        assert!(check_regions(&ok).is_ok());
        let over = FocusRegions {
            crop: None,
            masks: vec![rect; MAX_MASKS + 1],
        };
        assert_eq!(check_regions(&over).unwrap_err().code, codes::FOCUS_LIMIT);
    }

    #[test]
    fn labels_are_clipped_by_characters() {
        assert_eq!(clip_chars("终端版本地", 2), "终端");
        assert_eq!(clip_chars("ab", 10), "ab");
    }
}
