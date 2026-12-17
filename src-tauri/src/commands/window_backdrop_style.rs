//! 「窗口背景」档位（设置 › 通用），Windows 与 macOS 共用。
//!
//! 三档：`clear` 透明、`soft` 弱透明（0.88，引入本设置前的外观）、`solid` 纯色。前端按档位
//! 改 CSS 变量；宿主只关心 `solid`：不套系统背板（Acrylic/Mica/vibrancy），切回别的档位时
//! 由 `window_backdrop::apply` 重新套上。
//!
//! 档位是进程级状态：主窗口与 `workspace-*` 窗口共用同一份设置，`reapply`（形态切换、
//! 显示器变化）没有前端参与，只能读这里。宿主**不落盘**：前端每次调 `window_set_backdrop`
//! 都带上持久化的档位，启动时第一次调用就把它交过来，所以纯色用户重启不会先闪一下磨砂。
//!
//! mac 分支（`feat/macos-native-window`）在 `window_appearance` 里另有一份 `BackdropStyle`，
//! 多一个 `Glass`（液态玻璃，macOS 26+ 专属）；合并时改为引用本模块并在这里补回该变体。

use std::sync::atomic::{AtomicU8, Ordering};
use tauri::Window;

/// 宿主按设置主动不套背板时的诊断码：前端不报警，`index.css` 的实色兜底规则也排除它
/// （纯色由 `data-backdrop-style="solid"` 负责）。
pub(crate) const REASON_STYLE_SOLID: &str = "style_solid";

const WIRE_CLEAR: &str = "clear";
const WIRE_SOFT: &str = "soft";
const WIRE_SOLID: &str = "solid";

/// 「窗口背景」档位（与前端 `BackdropStyle` 同一 wire 值）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BackdropStyle {
    /// 透明：0.5 / 0.55 半透明层 + 系统背板。
    Clear,
    /// 弱透明：0.88 半透明层 + 系统背板。默认值，老用户升级后外观不变。
    Soft,
    /// 纯色：实色背景，宿主摘掉系统背板。
    Solid,
}

pub(crate) const DEFAULT_BACKDROP_STYLE: BackdropStyle = BackdropStyle::Soft;

pub(crate) fn parse_backdrop_style(value: &str) -> Option<BackdropStyle> {
    match value {
        WIRE_CLEAR => Some(BackdropStyle::Clear),
        WIRE_SOFT => Some(BackdropStyle::Soft),
        WIRE_SOLID => Some(BackdropStyle::Solid),
        _ => None,
    }
}

const fn encode_style(style: BackdropStyle) -> u8 {
    match style {
        BackdropStyle::Clear => 0,
        BackdropStyle::Soft => 1,
        BackdropStyle::Solid => 2,
    }
}

fn decode_style(value: u8) -> BackdropStyle {
    match value {
        0 => BackdropStyle::Clear,
        2 => BackdropStyle::Solid,
        _ => DEFAULT_BACKDROP_STYLE,
    }
}

static STYLE: AtomicU8 = AtomicU8::new(encode_style(DEFAULT_BACKDROP_STYLE));

/// 记下前端带来的档位并返回生效值。缺省或非法值沿用上一次（初始为 [`DEFAULT_BACKDROP_STYLE`]），
/// 旧前端 / 只传 `dark` 的调用方因此不改变现状。
pub(crate) fn remember(wire: Option<&str>) -> BackdropStyle {
    if let Some(style) = wire.and_then(parse_backdrop_style) {
        STYLE.store(encode_style(style), Ordering::Relaxed);
    }
    current()
}

pub(crate) fn current() -> BackdropStyle {
    decode_style(STYLE.load(Ordering::Relaxed))
}

/// 是否应套系统背板。岛（胶囊）不受「窗口背景」设置影响，始终保留磨砂；小球 / 提示条
/// 的全透明由 `window_form::backdrop_suppressed` 另行处理。
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn vibrancy_wanted(style: BackdropStyle, island: bool) -> bool {
    island || style != BackdropStyle::Solid
}

/// 当前窗口是否应套系统背板（见 [`vibrancy_wanted`]）。岛只可能是主窗口。
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn vibrancy_enabled_for(window: &Window) -> bool {
    use super::window_form::{current as current_form, AppForm};
    let island =
        window.label() == crate::ipc::constants::windows::MAIN && current_form() == AppForm::Island;
    vibrancy_wanted(current(), island)
}

/// 一次 `window_backdrop::apply` 要做什么：岛的小球 / 提示条优先全透明，其次是纯色档。
/// `Suppressed` 与 `StyleSolid` 都只清不套。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) enum BackdropPlan {
    Suppressed,
    StyleSolid,
    Apply,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
impl BackdropPlan {
    pub(crate) fn applies(self) -> bool {
        self == Self::Apply
    }
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn plan_backdrop(suppressed: bool, vibrancy_wanted: bool) -> BackdropPlan {
    if suppressed {
        BackdropPlan::Suppressed
    } else if vibrancy_wanted {
        BackdropPlan::Apply
    } else {
        BackdropPlan::StyleSolid
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 「窗口背景 = 纯色」只清不套；岛形态的 suppressed 优先，其余照常套背板。
    #[test]
    fn solid_style_clears_without_applying_and_suppression_wins() {
        assert_eq!(plan_backdrop(false, false), BackdropPlan::StyleSolid);
        assert_eq!(plan_backdrop(true, false), BackdropPlan::Suppressed);
        assert_eq!(plan_backdrop(true, true), BackdropPlan::Suppressed);
        assert_eq!(plan_backdrop(false, true), BackdropPlan::Apply);
        assert!(!BackdropPlan::StyleSolid.applies());
        assert!(!BackdropPlan::Suppressed.applies());
        assert!(BackdropPlan::Apply.applies());
    }

    #[test]
    fn parses_the_three_wire_values_and_rejects_others() {
        assert_eq!(parse_backdrop_style("clear"), Some(BackdropStyle::Clear));
        assert_eq!(parse_backdrop_style("soft"), Some(BackdropStyle::Soft));
        assert_eq!(parse_backdrop_style("solid"), Some(BackdropStyle::Solid));
        // 液态玻璃是 macOS 26 专属，Windows 主线不认。
        assert_eq!(parse_backdrop_style("glass"), None);
        assert_eq!(parse_backdrop_style("SOLID"), None);
        assert_eq!(parse_backdrop_style(""), None);
    }

    #[test]
    fn encode_decode_round_trips_and_unknown_byte_falls_back_to_default() {
        for style in [
            BackdropStyle::Clear,
            BackdropStyle::Soft,
            BackdropStyle::Solid,
        ] {
            assert_eq!(decode_style(encode_style(style)), style);
        }
        assert_eq!(decode_style(u8::MAX), DEFAULT_BACKDROP_STYLE);
        assert_eq!(DEFAULT_BACKDROP_STYLE, BackdropStyle::Soft);
    }

    #[test]
    fn solid_drops_vibrancy_except_on_the_island() {
        assert!(vibrancy_wanted(BackdropStyle::Clear, false));
        assert!(vibrancy_wanted(BackdropStyle::Soft, false));
        assert!(!vibrancy_wanted(BackdropStyle::Solid, false));
        assert!(vibrancy_wanted(BackdropStyle::Solid, true));
    }

    /// 进程级状态，单测里只在这一个用例里改写，避免并行用例互相干扰。
    #[test]
    fn remember_keeps_previous_style_for_missing_or_invalid_values() {
        assert_eq!(remember(Some("solid")), BackdropStyle::Solid);
        assert_eq!(remember(None), BackdropStyle::Solid);
        assert_eq!(remember(Some("glass")), BackdropStyle::Solid);
        assert_eq!(remember(Some("clear")), BackdropStyle::Clear);
        assert_eq!(remember(Some("soft")), BackdropStyle::Soft);
    }
}
