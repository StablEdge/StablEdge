//! 工具条的 UI Automation 提供者：读屏、语音控制能找到工具条上的按钮（名字、能不能点、按下态），
//! 也能“点”它们（网页版工具条是带 `aria-label` / `aria-pressed` 的按钮，原生层补上同样的信息）。
//!
//! 覆盖窗口是根（名字、外框由系统按窗口给），正显示着的工具条按钮是根下的子元素（`uia_button.rs`）。
//! 每次查询都现取 [`ui::toolbar_items`]，不缓存：按钮随选区和工具变；元素对象只记窗口和是哪个按钮，
//! 按钮不在了就报“元素不可用”。提供者带 `UseComThreading`，调用经 COM 排回 UI 线程（单线程套间），
//! 和窗口过程同线程。只提供查询和操作，不主动发属性变化事件：读屏在焦点、悬停或重新浏览时会再来取。

#[path = "uia_button.rs"]
mod button;

use windows::core::{implement, Error, IUnknown, IUnknownImpl, Result, HRESULT};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Com::SAFEARRAY;
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    IRawElementProviderFragment, IRawElementProviderFragmentRoot,
    IRawElementProviderFragmentRoot_Impl, IRawElementProviderFragment_Impl,
    IRawElementProviderSimple, IRawElementProviderSimple_Impl, NavigateDirection,
    NavigateDirection_FirstChild, NavigateDirection_LastChild, ProviderOptions,
    ProviderOptions_ServerSideProvider, ProviderOptions_UseComThreading, UiaHostProviderFromHwnd,
    UiaRect, UiaReturnRawElementProvider, UIA_PATTERN_ID, UIA_PROPERTY_ID,
};

use super::ui;
use crate::screenshot::engine::geometry::RectF;

/// 本进程内提供者，调用经 COM 排回 UI 线程。
const OPTIONS: ProviderOptions =
    ProviderOptions(ProviderOptions_ServerSideProvider.0 | ProviderOptions_UseComThreading.0);

/// `WM_GETOBJECT` 要根元素时：把这扇窗口的根交给 UIA。
pub(super) fn answer(hwnd: HWND, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let root: IRawElementProviderSimple = Root { hwnd }.into();
    // SAFETY: 在本窗口的 WM_GETOBJECT 里交出根元素，参数原样转交。
    unsafe { UiaReturnRawElementProvider(hwnd, wparam, lparam, &root) }
}

/// 窗口销毁时断开这扇窗口上的提供者，读屏手里的旧元素随后都报不可用。
pub(super) fn release(hwnd: HWND) {
    // SAFETY: 空提供者加零参数是 UIA 规定的断开方式；hwnd 是本线程建的覆盖窗口。
    let _ = unsafe {
        UiaReturnRawElementProvider(
            hwnd,
            WPARAM(0),
            LPARAM(0),
            None::<&IRawElementProviderSimple>,
        )
    };
}

/// 返回空元素 / 空接口（S_OK 加空指针，UIA 的“没有”）。
fn nothing<T>() -> Result<T> {
    Err(Error::empty())
}

/// UIA 的错误码定义成无符号数，按位原样当 HRESULT。
fn uia_error(code: u32) -> Error {
    Error::from_hresult(HRESULT(code as i32))
}

fn contains(rect: RectF, x: f64, y: f64) -> bool {
    let (left, top) = (f64::from(rect.x), f64::from(rect.y));
    x >= left && x < left + f64::from(rect.width) && y >= top && y < top + f64::from(rect.height)
}

/// 根：覆盖窗口本身。
#[implement(
    IRawElementProviderSimple,
    IRawElementProviderFragment,
    IRawElementProviderFragmentRoot
)]
struct Root {
    hwnd: HWND,
}

impl IRawElementProviderSimple_Impl for Root_Impl {
    fn ProviderOptions(&self) -> Result<ProviderOptions> {
        Ok(OPTIONS)
    }

    fn GetPatternProvider(&self, _pattern: UIA_PATTERN_ID) -> Result<IUnknown> {
        nothing()
    }

    /// 名字、类型、外框都由宿主窗口提供（空值 = 交给宿主）。
    fn GetPropertyValue(&self, _property: UIA_PROPERTY_ID) -> Result<VARIANT> {
        Ok(VARIANT::default())
    }

    fn HostRawElementProvider(&self) -> Result<IRawElementProviderSimple> {
        // SAFETY: hwnd 是本线程建的覆盖窗口。
        unsafe { UiaHostProviderFromHwnd(self.hwnd) }
    }
}

impl IRawElementProviderFragment_Impl for Root_Impl {
    fn Navigate(&self, direction: NavigateDirection) -> Result<IRawElementProviderFragment> {
        let items = ui::toolbar_items(self.hwnd);
        // windows-rs 的这些常量不是大写名，不能当 match 模式（non_upper_case_globals），逐个比较。
        let child = if direction == NavigateDirection_FirstChild {
            items.first()
        } else if direction == NavigateDirection_LastChild {
            items.last()
        } else {
            None
        };
        child.map_or_else(nothing, |item| Ok(button::fragment(self.hwnd, item.button)))
    }

    /// 宿主在窗口里的根不给编号，系统按窗口生成。
    fn GetRuntimeId(&self) -> Result<*mut SAFEARRAY> {
        Ok(std::ptr::null_mut())
    }

    /// 宿主在窗口里的根给空外框，系统按窗口取。
    fn BoundingRectangle(&self) -> Result<UiaRect> {
        Ok(UiaRect::default())
    }

    fn GetEmbeddedFragmentRoots(&self) -> Result<*mut SAFEARRAY> {
        Ok(std::ptr::null_mut())
    }

    fn SetFocus(&self) -> Result<()> {
        Ok(())
    }

    fn FragmentRoot(&self) -> Result<IRawElementProviderFragmentRoot> {
        Ok(self.to_interface())
    }
}

impl IRawElementProviderFragmentRoot_Impl for Root_Impl {
    fn ElementProviderFromPoint(&self, x: f64, y: f64) -> Result<IRawElementProviderFragment> {
        ui::toolbar_items(self.hwnd)
            .iter()
            .find(|item| contains(item.bounds, x, y))
            .map_or_else(nothing, |item| Ok(button::fragment(self.hwnd, item.button)))
    }

    /// 键盘焦点一直在窗口本身（按钮不进 Tab 顺序）。
    fn GetFocus(&self) -> Result<IRawElementProviderFragment> {
        nothing()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hit_testing_uses_half_open_edges() {
        let rect = RectF {
            x: 10.0,
            y: 20.0,
            width: 30.0,
            height: 40.0,
        };
        assert!(contains(rect, 10.0, 20.0));
        assert!(contains(rect, 39.9, 59.9));
        assert!(!contains(rect, 40.0, 30.0));
        assert!(!contains(rect, 20.0, 60.0));
        assert!(!contains(rect, 9.9, 30.0));
    }
}
