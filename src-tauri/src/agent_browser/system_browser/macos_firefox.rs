//! macOS：读 **Firefox** 当前页（辅助功能 AX API，保护清单 §92）。
//!
//! Firefox 没有 AppleScript 字典，[`super::macos`] 那条「问浏览器要 URL」的路走不通。
//! 这里改走辅助功能（与 Windows 侧 UI Automation 同一思路）：
//!
//! - 标题：前窗 `AXTitle`（AppKit 原生窗口属性，不依赖 Gecko 的可访问性树）；
//! - 地址：在前窗的 AX 树里找地址栏（Gecko 暴露的 `AXDOMIdentifier == "urlbar-input"`），
//!   取它的 `AXValue`；找不到时退到第一个「像地址」的文本框，再退到网页区域的 `AXURL`；
//! - 正文：Firefox 不提供，`text` 里放说明，agent 可以自己 `open` 同一地址读正文。
//!
//! 需要「辅助功能」权限（与 pc-control 同一项，系统设置 → 隐私与安全性 → 辅助功能）。
//! 没授权时不失败：退到窗口列表里的窗口名做标题（要屏幕录制权限，拿不到就留空），
//! 并在 `text` 里说明怎么授权。与其余实现一样**只读**：不点击、不输入、不导航。
//!
//! Gecko 的可访问性树是被 AX 客户端第一次查询时才建的，首次可能读不到地址栏，
//! 因此找不到时隔一小段再找一次。

use super::macos::{locate_browser, Dialect};
use super::{normalize_address, SystemPage};
use crate::agent_browser::AgentBrowserError;
use core::ffi::c_void;
use objc2_core_foundation::{CFArray, CFGetTypeID, CFRetained, CFString, CFType};
use std::collections::VecDeque;
use std::ptr::NonNull;
use std::time::Duration;

/// Firefox 各发行通道的 bundle id → 产品名。顺序即「前台不是浏览器时」的挑选优先级。
pub const FIREFOX_BUNDLES: &[(&str, &str)] = &[
    ("org.mozilla.firefox", "Firefox"),
    (
        "org.mozilla.firefoxdeveloperedition",
        "Firefox Developer Edition",
    ),
    ("org.mozilla.nightly", "Firefox Nightly"),
];

/// 地址栏输入框的 DOM id（Firefox 68 起一直是它）。
const URLBAR_DOM_ID: &str = "urlbar-input";

/// AX 树遍历上限：节点数与深度。只走浏览器自身界面（网页区域不往下钻），正常几百个节点。
const MAX_NODES: usize = 1500;
const MAX_DEPTH: usize = 16;

/// 单次 AX 消息超时（秒）。Firefox 卡住时不让一次读取拖满整个读取超时。
const AX_MESSAGE_TIMEOUT_SECS: f32 = 1.0;

/// 首次没读到地址时的重试间隔（Gecko 懒建可访问性树）。
const RETRY_DELAY: Duration = Duration::from_millis(500);

/// `kAXErrorSuccess`。
const AX_SUCCESS: i32 = 0;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> u8;
    fn AXUIElementGetTypeID() -> usize;
    fn AXUIElementCreateApplication(pid: i32) -> *const c_void;
    fn AXUIElementCopyAttributeValue(
        element: *const c_void,
        attribute: *const c_void,
        value: *mut *const c_void,
    ) -> i32;
    fn AXUIElementSetMessagingTimeout(element: *const c_void, timeout_in_seconds: f32) -> i32;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFURLGetTypeID() -> usize;
    fn CFURLGetString(url: *const c_void) -> *const c_void;
}

/// bundle id → Firefox 产品名。
pub fn firefox_product(bundle_id: &str) -> Option<&'static str> {
    FIREFOX_BUNDLES
        .iter()
        .find(|(id, _)| *id == bundle_id)
        .map(|(_, product)| *product)
}

/// 一个在跑的 Firefox 进程。
#[derive(Debug, Clone, Copy)]
pub(super) struct Firefox {
    pub pid: i32,
    pub product: &'static str,
}

/// 定位结果：AppleScript 方言浏览器，或 Firefox。
pub(super) enum Located {
    Script(&'static Dialect, i32),
    Firefox(Firefox),
}

/// 定位应当读取的浏览器：前台是 Firefox 则读 Firefox；否则沿用 [`locate_browser`]
/// （前台方言浏览器 → 在跑的方言浏览器）；都没有再找在跑的 Firefox。
pub(super) fn locate_any() -> Result<Located, AgentBrowserError> {
    use objc2_app_kit::NSWorkspace;

    let workspace = NSWorkspace::sharedWorkspace();
    if let Some(front) = workspace.frontmostApplication() {
        let product = front
            .bundleIdentifier()
            .and_then(|bundle| firefox_product(&bundle.to_string()));
        if let Some(product) = product {
            return Ok(Located::Firefox(Firefox {
                pid: front.processIdentifier(),
                product,
            }));
        }
    }
    match locate_browser() {
        Ok((dialect, pid)) => Ok(Located::Script(dialect, pid)),
        Err(e) => {
            let running = workspace.runningApplications();
            for &(bundle_id, product) in FIREFOX_BUNDLES {
                for app in running.iter() {
                    let Some(bundle) = app.bundleIdentifier() else {
                        continue;
                    };
                    if bundle.to_string() == bundle_id {
                        return Ok(Located::Firefox(Firefox {
                            pid: app.processIdentifier(),
                            product,
                        }));
                    }
                }
            }
            Err(e)
        }
    }
}

/// 一个 AX 元素（`AXUIElementRef`，本身是 CF 对象，由 `CFRetained` 管引用计数）。
#[derive(Clone)]
struct AxElement(CFRetained<CFType>);

impl AxElement {
    fn application(pid: i32) -> Option<Self> {
        // SAFETY: Create 规则，返回 +1 引用（失败为 NULL），所有权交给 CFRetained。
        let raw = unsafe { AXUIElementCreateApplication(pid) };
        let ptr = NonNull::new(raw.cast_mut().cast::<CFType>())?;
        // SAFETY: 见上，ptr 是一份我们持有的 +1 引用。
        let element = Self(unsafe { CFRetained::from_raw(ptr) });
        element.set_timeout();
        Some(element)
    }

    /// 只收类型确实是 `AXUIElement` 的值。
    fn from_value(value: CFRetained<CFType>) -> Option<Self> {
        // SAFETY: 无参数的类型 id 查询。
        let ax_type = unsafe { AXUIElementGetTypeID() };
        if CFGetTypeID(Some(&*value)) != ax_type {
            return None;
        }
        let element = Self(value);
        element.set_timeout();
        Some(element)
    }

    fn ptr(&self) -> *const c_void {
        CFRetained::as_ptr(&self.0).as_ptr().cast::<c_void>() as *const c_void
    }

    fn set_timeout(&self) {
        // SAFETY: self 是有效的 AXUIElement；只设本元素的消息超时，不碰全局。
        unsafe { AXUIElementSetMessagingTimeout(self.ptr(), AX_MESSAGE_TIMEOUT_SECS) };
    }

    fn attr(&self, name: &'static str) -> Option<CFRetained<CFType>> {
        let key = CFString::from_static_str(name);
        let mut out: *const c_void = std::ptr::null();
        // SAFETY: element 与 key 在调用期间存活；成功时 out 为 Copy 规则的 +1 引用。
        let err = unsafe {
            AXUIElementCopyAttributeValue(
                self.ptr(),
                CFRetained::as_ptr(&key).as_ptr().cast::<c_void>() as *const c_void,
                &mut out,
            )
        };
        if err != AX_SUCCESS {
            return None;
        }
        let ptr = NonNull::new(out.cast_mut().cast::<CFType>())?;
        // SAFETY: 上面成功的 Copy 调用把这份引用的所有权交给了我们。
        Some(unsafe { CFRetained::from_raw(ptr) })
    }

    fn string(&self, name: &'static str) -> Option<String> {
        let value = self.attr(name)?;
        value.downcast_ref::<CFString>().map(|s| s.to_string())
    }

    fn element(&self, name: &'static str) -> Option<Self> {
        Self::from_value(self.attr(name)?)
    }

    fn elements(&self, name: &'static str) -> Vec<Self> {
        let Some(value) = self.attr(name) else {
            return Vec::new();
        };
        let Some(array) = value.downcast_ref::<CFArray>() else {
            return Vec::new();
        };
        // SAFETY: CFArray 里的元素都是 CF 对象；下面 from_value 再按类型 id 逐个过滤。
        let array: &CFArray<CFType> = unsafe { array.cast_unchecked() };
        (0..array.len())
            .filter_map(|index| array.get(index))
            .filter_map(Self::from_value)
            .collect()
    }

    /// `AXURL` 一般是 CFURL，个别实现给 CFString，两种都收。
    fn url(&self, name: &'static str) -> Option<String> {
        let value = self.attr(name)?;
        if let Some(text) = value.downcast_ref::<CFString>() {
            return Some(text.to_string());
        }
        // SAFETY: 无参数的类型 id 查询。
        if CFGetTypeID(Some(&*value)) != unsafe { CFURLGetTypeID() } {
            return None;
        }
        // SAFETY: 已确认 value 是 CFURL；Get 规则返回借用，value 在本函数内一直存活。
        let raw = unsafe {
            CFURLGetString(CFRetained::as_ptr(&value).as_ptr().cast::<c_void>() as *const c_void)
        };
        // SAFETY: 非空时是有效 CFString，借用期不超过 value。
        let text = unsafe { raw.cast::<CFString>().as_ref() }?;
        Some(text.to_string())
    }
}

/// 进程是否已获「辅助功能」授权（不弹框）。
fn ax_trusted() -> bool {
    // SAFETY: 无参数的只读查询。
    unsafe { AXIsProcessTrusted() != 0 }
}

/// 应用的前窗：焦点窗 → 主窗 → 窗口列表第一扇。
fn front_window(app: &AxElement) -> Option<AxElement> {
    app.element("AXFocusedWindow")
        .or_else(|| app.element("AXMainWindow"))
        .or_else(|| app.elements("AXWindows").into_iter().next())
}

/// AX 树里搜到的地址候选。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct AddressHits {
    /// 地址栏（`urlbar-input`）的值。
    pub urlbar: Option<String>,
    /// 第一个值像地址的文本框（Gecko 不给 DOM id 时的退路）。
    pub text_field: Option<String>,
    /// 网页区域的 `AXURL`。
    pub web_area: Option<String>,
}

impl AddressHits {
    fn is_empty(&self) -> bool {
        self.urlbar.is_none() && self.text_field.is_none() && self.web_area.is_none()
    }
}

/// 文本输入类角色（地址栏在不同 Firefox 版本里可能是其中任一种）。
fn is_text_role(role: &str) -> bool {
    matches!(
        role,
        "AXTextField" | "AXComboBox" | "AXSearchField" | "AXTextArea"
    )
}

/// 网页区域的地址是不是用户页面（排除浏览器自身界面文档）。
pub fn is_content_url(url: &str) -> bool {
    let lowered = url.trim().to_ascii_lowercase();
    !lowered.is_empty()
        && !lowered.starts_with("chrome:")
        && !lowered.starts_with("resource:")
        && !lowered.starts_with("moz-extension:")
}

/// 候选 → 最终 URL：地址栏优先（反映当前标签），再文本框，再网页区域。
pub fn pick_url(hits: &AddressHits) -> Option<String> {
    hits.urlbar
        .as_deref()
        .and_then(normalize_address)
        .or_else(|| hits.text_field.as_deref().and_then(normalize_address))
        .or_else(|| {
            hits.web_area
                .as_deref()
                .filter(|url| is_content_url(url))
                .map(|url| url.trim().to_string())
        })
}

/// 广度优先找地址候选。网页区域只取 `AXURL` 不往下钻（页面内容很大，地址栏不在里面）。
fn find_address(window: &AxElement) -> AddressHits {
    let mut hits = AddressHits::default();
    let mut queue: VecDeque<(AxElement, usize)> = VecDeque::new();
    queue.push_back((window.clone(), 0));
    let mut visited = 0usize;
    while let Some((element, depth)) = queue.pop_front() {
        visited += 1;
        if visited > MAX_NODES {
            break;
        }
        let role = element.string("AXRole").unwrap_or_default();
        if is_text_role(&role) {
            let value = element.string("AXValue");
            if element.string("AXDOMIdentifier").as_deref() == Some(URLBAR_DOM_ID) {
                hits.urlbar = value;
                // 地址栏里是正经地址就够了；是搜索词（用户正在输入）则继续找网页区域兜底。
                if hits.urlbar.as_deref().and_then(normalize_address).is_some() {
                    return hits;
                }
            } else if hits.text_field.is_none() {
                hits.text_field = value.filter(|v| normalize_address(v).is_some());
            }
            // 组合框里可能还套着真正的输入框（带 urlbar-input 的那个），要继续往下找。
            if role != "AXComboBox" {
                continue;
            }
        }
        if role == "AXWebArea" {
            if let Some(url) = element.url("AXURL").filter(|u| is_content_url(u)) {
                if hits.web_area.is_none() {
                    hits.web_area = Some(url);
                }
                continue;
            }
        }
        if depth < MAX_DEPTH {
            for child in element.elements("AXChildren") {
                queue.push_back((child, depth + 1));
            }
        }
    }
    hits
}

/// 窗口标题去掉 Firefox 后缀（`页面 — Mozilla Firefox`、`… — Firefox Nightly`、
/// 隐私窗口的 `… — Mozilla Firefox Private Browsing`）。只剩产品名时返回空。
pub fn clean_title(window_title: &str) -> String {
    let trimmed = window_title.trim();
    for sep in [" — ", " – ", " - "] {
        if let Some((head, tail)) = trimmed.rsplit_once(sep) {
            if tail.to_ascii_lowercase().contains("firefox") {
                return head.trim().to_string();
            }
        }
    }
    let lowered = trimmed.to_ascii_lowercase();
    let only_product = lowered == "mozilla firefox"
        || FIREFOX_BUNDLES
            .iter()
            .any(|(_, product)| lowered == product.to_ascii_lowercase());
    if only_product {
        return String::new();
    }
    trimmed.to_string()
}

/// 没有辅助功能授权时的标题退路：窗口列表里该进程最前面那扇普通窗口的名字。
/// 窗口名要「屏幕录制」权限才给，拿不到返回 `None`。
fn cg_window_title(pid: i32) -> Option<String> {
    use objc2_core_foundation::CFDictionary;
    use objc2_core_graphics::{
        kCGWindowLayer, kCGWindowName, kCGWindowOwnerPID, CGWindowListCopyWindowInfo,
        CGWindowListOption,
    };

    let list = CGWindowListCopyWindowInfo(
        CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements,
        0,
    )?;
    for index in 0..list.count() {
        // SAFETY: index 在 [0, count) 内；元素是窗口信息字典。
        let raw = unsafe { list.value_at_index(index) };
        // SAFETY: 窗口列表的元素都是 CFDictionary；非空才取引用。
        let Some(dict) = (unsafe { raw.cast::<CFDictionary>().as_ref() }) else {
            continue;
        };
        // SAFETY: 系统框架导出的常量键，进程生命周期内有效。
        let (owner_key, layer_key, name_key) =
            unsafe { (kCGWindowOwnerPID, kCGWindowLayer, kCGWindowName) };
        if super::macos_capture::dict_i64(dict, owner_key) != Some(i64::from(pid))
            || super::macos_capture::dict_i64(dict, layer_key) != Some(0)
        {
            continue;
        }
        // SAFETY: 键是有效 CFString；值按 Get 规则借用，字典在本轮循环内存活。
        let value = unsafe { dict.value(name_key as *const CFString as *const c_void) };
        // SAFETY: kCGWindowName 的值是 CFString（缺失时为 NULL）。
        let name = unsafe { value.cast::<CFString>().as_ref() }
            .map(|s| s.to_string())
            .filter(|s| !s.trim().is_empty());
        if name.is_some() {
            return name;
        }
    }
    None
}

/// 没授权辅助功能时附给 agent 的说明。
fn permission_guidance(product: &str) -> String {
    // 系统设置里列的是本应用的显示名（Me 档为 StablEdge Me，§98）。
    let app = crate::flavor::DISPLAY_NAME;
    format!(
        "无法读取 {product} 的页面地址：读取 Firefox 需要「辅助功能」权限。请到「系统设置 → \
隐私与安全性 → 辅助功能」勾选 {app} 后重试。当前最多只返回了窗口标题。"
    )
}

/// 读到地址后附给 agent 的说明（Firefox 不提供正文）。
fn no_text_guidance(product: &str) -> String {
    format!(
        "{product} 不提供读取页面正文的接口（没有 AppleScript 字典），当前仅返回了页面地址与\
标题；需要正文时可以 `open` 同一地址后再读取。"
    )
}

/// 没读到地址时附给 agent 的说明。
fn no_url_guidance(product: &str) -> String {
    format!(
        "未能从 {product} 读到页面地址（Firefox 的辅助功能树可能还没建好，稍后重试一次通常\
可以），当前仅返回了窗口标题。{product} 不提供读取页面正文的接口。"
    )
}

/// 读 Firefox 当前页。阻塞调用（AX 是跨进程 IPC），由上层放进 `spawn_blocking`。
pub(super) fn read_page(firefox: &Firefox) -> Result<SystemPage, AgentBrowserError> {
    let product = firefox.product;
    let page = |url: String, title: String, text: String| SystemPage {
        hwnd: firefox.pid as isize,
        browser: product.to_string(),
        url,
        title,
        text,
    };

    if !ax_trusted() {
        tracing::info!(
            target: "stabledge::agent_browser",
            browser = product,
            "firefox read: accessibility not granted, title only"
        );
        let title = cg_window_title(firefox.pid)
            .map(|t| clean_title(&t))
            .unwrap_or_default();
        return Ok(page(String::new(), title, permission_guidance(product)));
    }

    let window = AxElement::application(firefox.pid)
        .and_then(|app| front_window(&app))
        .ok_or_else(|| {
            AgentBrowserError::NoTarget(format!("{product} 正在运行但没有打开的窗口。"))
        })?;
    let title = clean_title(&window.string("AXTitle").unwrap_or_default());

    let mut hits = find_address(&window);
    if hits.is_empty() {
        std::thread::sleep(RETRY_DELAY);
        hits = find_address(&window);
    }
    match pick_url(&hits) {
        Some(url) => Ok(page(url, title, no_text_guidance(product))),
        None => {
            tracing::warn!(
                target: "stabledge::agent_browser",
                browser = product,
                "firefox read: address bar not found in AX tree"
            );
            Ok(page(String::new(), title, no_url_guidance(product)))
        }
    }
}

/// 截图路径只要标题：有辅助功能授权读 AX，没有退到窗口列表。
pub(super) fn window_title(firefox: &Firefox) -> String {
    let raw = if ax_trusted() {
        AxElement::application(firefox.pid)
            .and_then(|app| front_window(&app))
            .and_then(|window| window.string("AXTitle"))
    } else {
        None
    };
    raw.or_else(|| cg_window_title(firefox.pid))
        .map(|t| clean_title(&t))
        .unwrap_or_default()
}

#[cfg(test)]
#[path = "macos_firefox_tests.rs"]
mod tests;
