use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

use objc2::rc::Retained;
use objc2::runtime::NSObject;
use objc2::ClassType;

use crate::app_lifecycle::renderer_crash::MAX_CRASH_AUTO_RELOADS;

#[test]
fn unregistered_view_is_ignored() {
    let mut registry = Registry::default();
    assert!(registry.observe(0x10, Instant::now()).is_none());
}

#[test]
fn workspace_view_reloads_then_gives_up() {
    let mut registry = Registry::default();
    registry.register(0x20, "main");
    let now = Instant::now();
    for _ in 0..MAX_CRASH_AUTO_RELOADS {
        assert_eq!(
            registry.observe(0x20, now),
            Some(("main".to_string(), CrashDecision::Reload))
        );
    }
    assert_eq!(
        registry.observe(0x20, now),
        Some(("main".to_string(), CrashDecision::GiveUp))
    );
}

#[test]
fn re_register_same_address_starts_over() {
    let mut registry = Registry::default();
    registry.register(0x30, "workspace-1");
    let now = Instant::now();
    for _ in 0..=MAX_CRASH_AUTO_RELOADS {
        registry.observe(0x30, now);
    }
    registry.register(0x30, "workspace-2");
    assert_eq!(
        registry.observe(0x30, now),
        Some(("workspace-2".to_string(), CrashDecision::Reload))
    );
}

#[test]
fn non_workspace_label_is_not_handled() {
    let mut registry = Registry::default();
    registry.register(0x40, "browser-tab-1");
    assert_eq!(
        registry
            .observe(0x40, Instant::now())
            .map(|(_, decision)| decision),
        Some(CrashDecision::Ignore)
    );
}

static ORIGINAL_CALLS: AtomicUsize = AtomicUsize::new(0);

extern "C-unwind" fn fake_terminate(_this: &AnyObject, _cmd: Sel, _webview: *mut AnyObject) {
    ORIGINAL_CALLS.fetch_add(1, Ordering::SeqCst);
}

/// 模拟 wry 的导航委托：只实现进程退出回调。
fn fake_delegate_class() -> &'static AnyClass {
    let name = c"SETestNavigationDelegate";
    if let Some(existing) = AnyClass::get(name) {
        return existing;
    }
    let mut builder = ClassBuilder::new(name, NSObject::class()).expect("class builder");
    // SAFETY: 签名与 `webViewWebContentProcessDidTerminate:`（v@:@）一致。
    unsafe {
        builder.add_method(
            terminate_selector(),
            fake_terminate as extern "C-unwind" fn(_, _, _),
        );
    }
    builder.register()
}

#[test]
fn hook_keeps_original_and_is_idempotent() {
    let class = fake_delegate_class();
    // SAFETY: `new` 返回 +1 的新对象。
    let delegate: Retained<AnyObject> = unsafe { msg_send![class, new] };
    let raw = Retained::as_ptr(&delegate).cast_mut();
    // SAFETY: 测试线程独占该对象；与主线程约束无关（不涉及 AppKit）。
    unsafe { hook_delegate(raw) }.expect("hook");
    assert!(is_hook_class(delegate.class()));
    let hooked = delegate.class();
    unsafe { hook_delegate(raw) }.expect("hook again");
    assert!(std::ptr::eq(delegate.class(), hooked));

    let before = ORIGINAL_CALLS.load(Ordering::SeqCst);
    // 地址未登记：只调原实现，不重载、不弹框。
    let _: () = unsafe {
        msg_send![&*delegate, webViewWebContentProcessDidTerminate: std::ptr::null_mut::<AnyObject>()]
    };
    assert_eq!(ORIGINAL_CALLS.load(Ordering::SeqCst), before + 1);
}

#[test]
fn delegate_without_terminate_method_is_rejected() {
    // SAFETY: `new` 返回 +1 的新对象。
    let plain: Retained<AnyObject> = unsafe { msg_send![NSObject::class(), new] };
    let raw = Retained::as_ptr(&plain).cast_mut();
    assert!(unsafe { hook_delegate(raw) }.is_err());
    assert!(!is_hook_class(plain.class()));
}
