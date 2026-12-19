//! [`super`] 的 macOS 实现（保护清单 §96）：工作区窗口 WKWebView 的网页内容进程被结束后自动重载。
//!
//! 背景：WKWebView 的 WebContent 进程退出（被 WebKit 按内存等原因结束、崩溃）时，WebKit 只回调导航委托的
//! `webViewWebContentProcessDidTerminate:`，页面不会自己恢复。工作区窗口是透明的，界面进程一没就只剩一块空白
//! （12-04 实测：窗口在后台时主界面的 WebContent 被结束，空白了两天，只有浏览器标签还在画）。
//! wry 0.54 的 `WryNavigationDelegate` 实现了这个方法，但 tauri-runtime-wry 2.10 没有暴露
//! `with_on_web_content_process_terminate_handler`，处理函数恒为空。
//!
//! 做法（与 `plugin/window/web/platform_macos.rs` 换 UIDelegate 同一手法）：
//! - 只对工作区窗口的 WebView：把它的导航委托对象 isa 换成派生子类，子类只覆盖这一个方法——
//!   先调原类实现（wry 的逻辑照旧），再按 WKWebView 地址找登记的窗口 label 交给判定；
//!   浏览器标签等其它 WebView 的委托不动。
//! - WebKit 在设委托时就缓存了「是否实现该方法」，所以只在原类已实现时才换（wry 实现了）；
//!   没实现、或拿不到委托时只记 warn，不影响启动。
//! - 判定复用 `renderer_crash::CrashTracker`（与 Windows 同一状态机）：第一次 `reload`，时间窗内再来就弹
//!   `renderer_crash_notice` 的原生提示框；`reload` 返回 nil（发不出去）也按放弃处理。

use std::collections::HashMap;
use std::ffi::CString;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Instant;

use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, Imp, Sel};
use objc2::{msg_send, sel};
use tauri::{Manager, Runtime, Webview};

use crate::app_lifecycle::renderer_crash::{
    reload_detail, CrashDecision, CrashTracker, RendererFailure, CRASH_RELOAD_REASON,
};
use crate::app_lifecycle::renderer_crash_notice::give_up;
use crate::crash::{record_event, ExitReason};

const LOG_TARGET: &str = "stabledge::webview_process_watch";
/// 事件 / 提示框里的失败类型名（对应 WebView2 的 `render_process_exited`）。
pub(super) const FAILURE_KIND: &str = "web_content_process_terminated";
/// 派生子类名前缀，后接原类名。
const HOOK_CLASS_PREFIX: &str = "SEProcessWatch_";

/// 委托回调的函数签名：`- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView`。
type TerminateFn = unsafe extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject);
type GiveUpFn = Box<dyn Fn(&str) + Send + Sync>;

/// 一个工作区 WebView 的登记：窗口 label 与它自己的崩溃判定状态。
#[derive(Debug)]
struct Watched {
    label: String,
    crash: CrashTracker,
}

/// WKWebView 地址 → 登记。同地址重新登记（窗口关了又建）时整条覆盖，判定状态重新开始。
#[derive(Debug, Default)]
struct Registry {
    by_view: HashMap<usize, Watched>,
}

impl Registry {
    fn register(&mut self, view: usize, label: &str) {
        let watched = Watched {
            label: label.to_owned(),
            crash: CrashTracker::default(),
        };
        self.by_view.insert(view, watched);
    }

    /// 记一次进程退出；没登记过的 WebView 返回 None。
    fn observe(&mut self, view: usize, now: Instant) -> Option<(String, CrashDecision)> {
        let watched = self.by_view.get_mut(&view)?;
        let decision = watched
            .crash
            .observe(&watched.label, RendererFailure::RendererExited, now);
        Some((watched.label.clone(), decision))
    }
}

static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(Mutex::default);
/// 放弃重载时弹提示框（捕获 AppHandle；第一个工作区 WebView 就绪时设好）。
static GIVE_UP: OnceLock<GiveUpFn> = OnceLock::new();

fn registry() -> MutexGuard<'static, Registry> {
    REGISTRY.lock().unwrap_or_else(PoisonError::into_inner)
}

fn terminate_selector() -> Sel {
    sel!(webViewWebContentProcessDidTerminate:)
}

/// 给工作区窗口的 WebView 换上进程退出监听并登记地址。
pub(super) fn watch<R: Runtime>(webview: &Webview<R>) {
    let label = webview.label().to_owned();
    let app = webview.app_handle().clone();
    GIVE_UP.get_or_init(|| Box::new(move |label: &str| give_up(&app, FAILURE_KIND, label)));
    let task_label = label.clone();
    let scheduled = webview.with_webview(move |platform| {
        let raw = platform.inner().cast::<AnyObject>();
        // SAFETY: with_webview 的闭包在主线程执行，inner() 是该 WebView 存活的 WKWebView。
        match unsafe { hook_navigation_delegate(raw) } {
            Ok(()) => {
                registry().register(raw as usize, &task_label);
                tracing::debug!(target: LOG_TARGET, webview = %task_label, "web content process watch installed");
            }
            Err(error) => {
                tracing::warn!(target: LOG_TARGET, webview = %task_label, %error, "install web content process watch failed");
            }
        }
    });
    if let Err(error) = scheduled {
        tracing::warn!(target: LOG_TARGET, webview = %label, %error, "schedule process watch failed");
    }
}

/// # Safety
/// 只能在主线程调用；`raw` 为空或指向存活的 `WKWebView`。
unsafe fn hook_navigation_delegate(raw: *mut AnyObject) -> Result<(), String> {
    let Some(webview) = (unsafe { raw.as_ref() }) else {
        return Err("WKWebView unavailable".into());
    };
    // SAFETY: `navigationDelegate` 是 WKWebView 的属性，返回 id<WKNavigationDelegate>（可为 nil）。
    let delegate: *mut AnyObject = unsafe { msg_send![webview, navigationDelegate] };
    unsafe { hook_delegate(delegate) }
}

/// 把委托对象换成覆盖了进程退出回调的派生子类；已换过则不动。
///
/// # Safety
/// 只能在主线程调用；`delegate` 为空或指向存活的 ObjC 对象。
unsafe fn hook_delegate(delegate: *mut AnyObject) -> Result<(), String> {
    let Some(delegate_ref) = (unsafe { delegate.as_ref() }) else {
        return Err("navigationDelegate missing".into());
    };
    let original = delegate_ref.class();
    if is_hook_class(original) {
        return Ok(());
    }
    if !original.responds_to(terminate_selector()) {
        return Err(format!(
            "{} does not implement webViewWebContentProcessDidTerminate:",
            original.name().to_string_lossy()
        ));
    }
    let subclass = hook_subclass(original)?;
    // SAFETY: 子类派生自对象的当前类、不加实例变量，内存布局一致（与 KVO 的 isa-swizzle 相同）；
    // WebKit 每次回调按选择子查表，会走到子类的实现。
    unsafe {
        objc2::ffi::object_setClass(delegate, subclass);
    }
    Ok(())
}

fn is_hook_class(class: &AnyClass) -> bool {
    class
        .name()
        .to_string_lossy()
        .starts_with(HOOK_CLASS_PREFIX)
}

/// 取（必要时注册）`original` 的派生子类。只在主线程调用，不存在并发注册。
fn hook_subclass(original: &'static AnyClass) -> Result<&'static AnyClass, String> {
    let name = format!("{HOOK_CLASS_PREFIX}{}", original.name().to_string_lossy());
    let name = CString::new(name).map_err(|error| error.to_string())?;
    if let Some(existing) = AnyClass::get(&name) {
        return Ok(existing);
    }
    let mut builder = ClassBuilder::new(&name, original)
        .ok_or_else(|| "register navigation delegate subclass failed".to_string())?;
    // SAFETY: 签名与 WKNavigationDelegate 的 `webViewWebContentProcessDidTerminate:`（v@:@）一致。
    unsafe {
        builder.add_method(
            terminate_selector(),
            did_terminate as unsafe extern "C-unwind" fn(_, _, _),
        );
    }
    Ok(builder.register())
}

/// 子类的回调：先调原类实现，再交给判定。判定里的 panic 不越过 ObjC 栈帧。
unsafe extern "C-unwind" fn did_terminate(this: &AnyObject, cmd: Sel, webview: *mut AnyObject) {
    if let Some(original) = original_impl(this.class(), cmd) {
        // SAFETY: 原类实现同一选择子，签名相同；参数原样转交。
        let original = unsafe { std::mem::transmute::<Imp, TerminateFn>(original) };
        unsafe { original(this, cmd, webview) };
    }
    if catch_unwind(AssertUnwindSafe(|| on_terminated(webview))).is_err() {
        tracing::error!(target: LOG_TARGET, "web content process handler panicked");
    }
}

/// 从对象当前类往上找到本模块的子类，取其父类（原类）对该选择子的实现。
fn original_impl(class: &AnyClass, cmd: Sel) -> Option<Imp> {
    let mut current = Some(class);
    while let Some(class) = current {
        if is_hook_class(class) {
            return class
                .superclass()
                .and_then(|original| original.instance_method(cmd))
                .map(|method| method.implementation());
        }
        current = class.superclass();
    }
    None
}

/// 工作区 WebView 的进程退出：记事件，按判定重载或放弃。
fn on_terminated(webview: *mut AnyObject) {
    let Some((label, decision)) = registry().observe(webview as usize, Instant::now()) else {
        tracing::warn!(target: LOG_TARGET, "web content process terminated for an unregistered webview");
        return;
    };
    let detail = format!("{FAILURE_KIND} {label}");
    tracing::error!(target: LOG_TARGET, %detail, "webview process failed");
    record_event(ExitReason::RendererCrash, Some(&detail));
    match decision {
        CrashDecision::Ignore => {}
        CrashDecision::Reload => {
            if !reload(&label, webview) {
                notify_give_up(&label);
            }
        }
        CrashDecision::GiveUp => notify_give_up(&label),
    }
}

/// 记一条重载事件并 `reload`；返回是否发出去了。
fn reload(label: &str, webview: *mut AnyObject) -> bool {
    let detail = reload_detail(label);
    tracing::error!(target: LOG_TARGET, %detail, "auto-reloading webview");
    record_event(CRASH_RELOAD_REASON, Some(&detail));
    // SAFETY: 回调由 WebKit 在主线程派发，webview 是正在回调的 WKWebView，期间有效；
    // `reload` 会拉起新的 WebContent 进程，返回 WKNavigation（发不出去时为 nil）。
    let navigation: *mut AnyObject = unsafe { msg_send![webview, reload] };
    if navigation.is_null() {
        tracing::warn!(target: LOG_TARGET, webview = %label, "auto-reload returned no navigation");
        return false;
    }
    true
}

fn notify_give_up(label: &str) {
    match GIVE_UP.get() {
        Some(give_up) => give_up(label),
        None => tracing::error!(target: LOG_TARGET, webview = %label, "crash notice unavailable"),
    }
}

#[cfg(test)]
#[path = "webview_process_watch_macos_tests.rs"]
mod tests;
