//! 输入法（IMM32）。覆盖窗口平时不接输入法：中文输入法开着时 Enter、C 这些快捷键会先被输入法吃进
//! 组字里。只在打文字标注时给那块屏的窗口接上系统默认的输入法上下文，组字窗摆到插入点、字号和
//! 文字一致，候选窗避开这一行；上屏的字由系统转成 `WM_CHAR` 送回窗口过程。

use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{DEFAULT_CHARSET, LOGFONTW};
use windows::Win32::UI::Input::Ime::{
    ImmAssociateContextEx, ImmGetContext, ImmNotifyIME, ImmReleaseContext, ImmSetCandidateWindow,
    ImmSetCompositionFontW, ImmSetCompositionWindow, CANDIDATEFORM, CFS_EXCLUDE, CFS_POINT,
    COMPOSITIONFORM, CPS_CANCEL, HIMC, IACE_DEFAULT, NI_COMPOSITIONSTR,
};

use super::constants::UI_FONT_FAMILY;
use crate::screenshot::engine::constants::TEXT_FONT_WEIGHT;
use crate::screenshot::engine::geometry::RectF;

/// 解开输入法上下文时的标志（不带 `IACE_DEFAULT` 就是解开）。
const IACE_DETACH: u32 = 0;
/// 候选窗口编号：只摆第一个（系统只用这一个）。
const FIRST_CANDIDATE: u32 = 0;
/// `ImmNotifyIME` 取消组字时没有附加值。
const NO_VALUE: u32 = 0;

/// 接上（系统默认上下文）或解开这个窗口的输入法。失败只影响能不能打中文，记一笔。
pub(super) fn set_enabled(hwnd: HWND, enabled: bool) {
    let flags = if enabled { IACE_DEFAULT } else { IACE_DETACH };
    // SAFETY: hwnd 是本线程建的覆盖窗口；解开时传空上下文，接上默认上下文时这个参数不用。
    let done = unsafe { ImmAssociateContextEx(hwnd, HIMC(std::ptr::null_mut()), flags) };
    if !done.as_bool() {
        tracing::debug!(enabled, "screenshot overlay ime not switched");
    }
}

/// 输入法跟着文字框换窗口：先解开旧的（解开前丢掉没上屏的字），再接上新的。
pub(super) fn switch(off: Option<HWND>, on: Option<HWND>) {
    if let Some(hwnd) = off {
        cancel_composition(hwnd);
        set_enabled(hwnd, false);
    }
    if let Some(hwnd) = on {
        set_enabled(hwnd, true);
    }
}

/// 丢掉这个窗口上正在组、还没上屏的字。系统默认上下文每线程一份、几块屏共用：不清掉的话，
/// 下次在任何一块屏接上输入法旧字会冒出来，或在草稿落定后才到 `WM_CHAR` 白白丢掉。
/// 网页版失焦时 Chrome 会把组字上屏，这里改成丢弃，算一条已知简化。
fn cancel_composition(hwnd: HWND) {
    // SAFETY: 取本窗口当前的输入法上下文；下面用完成对释放。
    let himc = unsafe { ImmGetContext(hwnd) };
    if himc.is_invalid() {
        return;
    }
    // SAFETY: himc 刚取到且有效；没在组字时系统报失败，无副作用。
    let _ = unsafe { ImmNotifyIME(himc, NI_COMPOSITIONSTR, CPS_CANCEL, NO_VALUE) };
    // SAFETY: 和上面的 ImmGetContext 成对。
    let _ = unsafe { ImmReleaseContext(hwnd, himc) };
}

/// 组字窗摆在插入点（客户区物理像素），字号和文字一样；候选窗放在这一行下面，不盖住正在打的字。
pub(super) fn place(hwnd: HWND, caret: RectF) {
    // SAFETY: 取本窗口当前的输入法上下文；下面用完成对释放。
    let himc = unsafe { ImmGetContext(hwnd) };
    if himc.is_invalid() {
        return;
    }
    let left = caret.x.round() as i32;
    let top = caret.y.round() as i32;
    let bottom = (caret.y + caret.height).round() as i32;
    let composition = COMPOSITIONFORM {
        dwStyle: CFS_POINT,
        ptCurrentPos: POINT { x: left, y: top },
        rcArea: RECT::default(),
    };
    let candidate = CANDIDATEFORM {
        dwIndex: FIRST_CANDIDATE,
        dwStyle: CFS_EXCLUDE,
        ptCurrentPos: POINT { x: left, y: bottom },
        rcArea: RECT {
            left,
            top,
            right: left + caret.width.ceil() as i32,
            bottom,
        },
    };
    let font = composition_font(caret.height.round() as i32);
    // SAFETY: himc 刚取到且有效；三个结构在调用期间有效。
    let placed = unsafe {
        ImmSetCompositionFontW(himc, &font).as_bool()
            & ImmSetCompositionWindow(himc, &composition).as_bool()
            & ImmSetCandidateWindow(himc, &candidate).as_bool()
    };
    if !placed {
        tracing::debug!("screenshot overlay ime window not placed");
    }
    // SAFETY: 和上面的 ImmGetContext 成对。
    let _ = unsafe { ImmReleaseContext(hwnd, himc) };
}

/// 组字用的字体：界面字体、文字标注的字重，字高取负值表示按字符高度（不含行距）给。
fn composition_font(font_px: i32) -> LOGFONTW {
    let mut font = LOGFONTW {
        lfHeight: -font_px,
        lfWeight: i32::from(TEXT_FONT_WEIGHT),
        lfCharSet: DEFAULT_CHARSET,
        ..Default::default()
    };
    // 名字放不下时留最后一位给结尾的 0。
    let room = font.lfFaceName.len() - 1;
    for (slot, unit) in font
        .lfFaceName
        .iter_mut()
        .zip(UI_FONT_FAMILY.encode_utf16().take(room))
    {
        *slot = unit;
    }
    font
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_composition_font_matches_the_text_annotation() {
        let font = composition_font(27);
        assert_eq!(font.lfHeight, -27);
        assert_eq!(font.lfWeight, i32::from(TEXT_FONT_WEIGHT));
        let name: Vec<u16> = UI_FONT_FAMILY.encode_utf16().collect();
        assert_eq!(&font.lfFaceName[..name.len()], name.as_slice());
        assert_eq!(font.lfFaceName[name.len()], 0);
    }
}
