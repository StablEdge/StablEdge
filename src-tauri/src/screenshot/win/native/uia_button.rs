//! `uia.rs` 的子模块：工具条上的一个按钮元素。工具、颜色、笔触档是可按下的开关（Toggle），
//! 撤销、取消、完成是普通按钮（Invoke），和网页版的 `aria-pressed` 对应。

use windows::core::{implement, IUnknown, IUnknownImpl, Result};
use windows::Win32::Foundation::{E_OUTOFMEMORY, HWND, LPARAM, WPARAM};
use windows::Win32::System::Com::SAFEARRAY;
use windows::Win32::System::Ole::{SafeArrayCreateVector, SafeArrayDestroy, SafeArrayPutElement};
use windows::Win32::System::Variant::{VARIANT, VT_I4};
use windows::Win32::UI::Accessibility::{
    IInvokeProvider, IInvokeProvider_Impl, IRawElementProviderFragment,
    IRawElementProviderFragmentRoot, IRawElementProviderFragment_Impl, IRawElementProviderSimple,
    IRawElementProviderSimple_Impl, IToggleProvider, IToggleProvider_Impl, NavigateDirection,
    NavigateDirection_NextSibling, NavigateDirection_Parent, NavigateDirection_PreviousSibling,
    ProviderOptions, ToggleState, ToggleState_Off, ToggleState_On, UIA_AutomationIdPropertyId,
    UIA_ButtonControlTypeId, UIA_ControlTypePropertyId, UIA_InvokePatternId,
    UIA_IsEnabledPropertyId, UIA_IsKeyboardFocusablePropertyId, UIA_NamePropertyId,
    UIA_TogglePatternId, UiaAppendRuntimeId, UiaRect, UIA_E_ELEMENTNOTAVAILABLE,
    UIA_E_ELEMENTNOTENABLED, UIA_PATTERN_ID, UIA_PROPERTY_ID,
};
use windows::Win32::UI::WindowsAndMessaging::PostMessageW;

use super::{nothing, uia_error, Root, OPTIONS};
use crate::screenshot::engine::toolbar::ToolbarButton;
use crate::screenshot::win::native::constants::WM_UIA_INVOKE;
use crate::screenshot::win::native::ui::{self, ToolbarItem};

/// 元素编号的长度：UIA 规定的“接在宿主窗口编号后面”标记 + 按钮的稳定编号。
const RUNTIME_ID_LEN: u32 = 2;

pub(super) fn fragment(hwnd: HWND, button: ToolbarButton) -> IRawElementProviderFragment {
    Button { hwnd, button }.into()
}

#[implement(
    IRawElementProviderSimple,
    IRawElementProviderFragment,
    IInvokeProvider,
    IToggleProvider
)]
struct Button {
    hwnd: HWND,
    button: ToolbarButton,
}

impl Button {
    fn toggles(&self) -> bool {
        matches!(
            self.button,
            ToolbarButton::Tool(_) | ToolbarButton::Ink(_) | ToolbarButton::Brush(_)
        )
    }

    /// 按钮此刻的样子；不显示了就报不可用。
    fn item(&self) -> Result<ToolbarItem> {
        ui::toolbar_items(self.hwnd)
            .into_iter()
            .find(|item| item.button == self.button)
            .ok_or_else(|| uia_error(UIA_E_ELEMENTNOTAVAILABLE))
    }

    /// UIA 要求 Invoke / Toggle 立刻返回：这里只查按钮还在、能点（可用且没在拖动），然后投递
    /// `WM_UIA_INVOKE`，由窗口过程回到消息循环再执行。
    fn press(&self) -> Result<()> {
        if !self.item()?.enabled {
            return Err(uia_error(UIA_E_ELEMENTNOTENABLED));
        }
        let ordinal = WPARAM(self.button.ordinal());
        // SAFETY: hwnd 是本线程建的覆盖窗口；窗口已销毁时投递失败，按不可用报。
        unsafe { PostMessageW(Some(self.hwnd), WM_UIA_INVOKE, ordinal, LPARAM(0)) }
            .map_err(|_| uia_error(UIA_E_ELEMENTNOTAVAILABLE))
    }
}

impl IRawElementProviderSimple_Impl for Button_Impl {
    fn ProviderOptions(&self) -> Result<ProviderOptions> {
        Ok(OPTIONS)
    }

    // windows-rs 的 UIA 常量不是大写名，不能当 match 模式（non_upper_case_globals），一律用比较。
    fn GetPatternProvider(&self, pattern: UIA_PATTERN_ID) -> Result<IUnknown> {
        if self.toggles() && pattern == UIA_TogglePatternId {
            Ok(self.to_interface::<IToggleProvider>().into())
        } else if !self.toggles() && pattern == UIA_InvokePatternId {
            Ok(self.to_interface::<IInvokeProvider>().into())
        } else {
            nothing()
        }
    }

    fn GetPropertyValue(&self, property: UIA_PROPERTY_ID) -> Result<VARIANT> {
        let item = self.item()?;
        let value = if property == UIA_ControlTypePropertyId {
            VARIANT::from(UIA_ButtonControlTypeId.0)
        } else if property == UIA_NamePropertyId {
            VARIANT::from(item.name.as_str())
        } else if property == UIA_AutomationIdPropertyId {
            VARIANT::from(item.button.label_key())
        } else if property == UIA_IsEnabledPropertyId {
            VARIANT::from(item.enabled)
        } else if property == UIA_IsKeyboardFocusablePropertyId {
            // 覆盖层靠快捷键操作，按钮不进 Tab 顺序（和网页版一样不抢输入焦点）。
            VARIANT::from(false)
        } else {
            VARIANT::default()
        };
        Ok(value)
    }

    /// 按钮不是窗口，没有宿主。
    fn HostRawElementProvider(&self) -> Result<IRawElementProviderSimple> {
        nothing()
    }
}

impl IRawElementProviderFragment_Impl for Button_Impl {
    fn Navigate(&self, direction: NavigateDirection) -> Result<IRawElementProviderFragment> {
        if direction == NavigateDirection_Parent {
            return Ok(Root { hwnd: self.hwnd }.into());
        }
        let items = ui::toolbar_items(self.hwnd);
        let index = items
            .iter()
            .position(|item| item.button == self.button)
            .ok_or_else(|| uia_error(UIA_E_ELEMENTNOTAVAILABLE))?;
        let sibling = if direction == NavigateDirection_NextSibling {
            items.get(index + 1)
        } else if direction == NavigateDirection_PreviousSibling {
            index.checked_sub(1).and_then(|i| items.get(i))
        } else {
            None
        };
        sibling.map_or_else(nothing, |item| Ok(fragment(self.hwnd, item.button)))
    }

    fn GetRuntimeId(&self) -> Result<*mut SAFEARRAY> {
        runtime_id(self.button.ordinal())
    }

    fn BoundingRectangle(&self) -> Result<UiaRect> {
        let bounds = self.item()?.bounds;
        Ok(UiaRect {
            left: f64::from(bounds.x),
            top: f64::from(bounds.y),
            width: f64::from(bounds.width),
            height: f64::from(bounds.height),
        })
    }

    fn GetEmbeddedFragmentRoots(&self) -> Result<*mut SAFEARRAY> {
        Ok(std::ptr::null_mut())
    }

    fn SetFocus(&self) -> Result<()> {
        Ok(())
    }

    fn FragmentRoot(&self) -> Result<IRawElementProviderFragmentRoot> {
        Ok(Root { hwnd: self.hwnd }.into())
    }
}

impl IInvokeProvider_Impl for Button_Impl {
    fn Invoke(&self) -> Result<()> {
        self.press()
    }
}

impl IToggleProvider_Impl for Button_Impl {
    fn Toggle(&self) -> Result<()> {
        self.press()
    }

    fn ToggleState(&self) -> Result<ToggleState> {
        Ok(if self.item()?.active {
            ToggleState_On
        } else {
            ToggleState_Off
        })
    }
}

/// 按钮的元素编号（UIA 拿去释放）：`[接在窗口编号后, 按钮稳定编号]`。
fn runtime_id(ordinal: usize) -> Result<*mut SAFEARRAY> {
    let values = [
        UiaAppendRuntimeId as i32,
        i32::try_from(ordinal).unwrap_or_default(),
    ];
    // SAFETY: 建一个两格的 VT_I4 一维数组；成功时所有权交给调用方。
    let array = unsafe { SafeArrayCreateVector(VT_I4, 0, RUNTIME_ID_LEN) };
    if array.is_null() {
        return Err(E_OUTOFMEMORY.into());
    }
    for (index, value) in (0_i32..).zip(values.iter()) {
        // SAFETY: array 刚建好，下标在 0..2 内，元素按 VT_I4 拷进去。
        let put = unsafe { SafeArrayPutElement(array, &index, std::ptr::from_ref(value).cast()) };
        if let Err(error) = put {
            // SAFETY: 数组还没交出去，自己释放。
            let _ = unsafe { SafeArrayDestroy(array) };
            return Err(error);
        }
    }
    Ok(array)
}
