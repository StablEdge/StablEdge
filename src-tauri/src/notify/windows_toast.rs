//! WinRT toast 的发送与撤回。
//!
//! `tauri-winrt-notification` 0.7 有 scenario 与按钮，但不能设 tag / group，按钮也只能是
//! 前台激活（做不出系统 dismiss），历史记录也不能按 tag 移除；所以 XML 自己拼（[`super::toast`]），
//! 这里只直接调 `windows` crate（与该 crate 同一个 0.61 版本，不引入新依赖树）。

use super::toast::{ToastIdentity, ToastSpec, TOAST_ARG_DISMISS};
use std::time::Duration;
use windows::core::{IInspectable, Interface, Ref, HSTRING};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{
    ToastActivatedEventArgs, ToastNotification, ToastNotificationManager,
};

const TOAST_SHOW_SETTLE: Duration = Duration::from_millis(10);

/// 点击正文或「查看」时调用；系统「关闭」动作不触发激活。纯终端宿主传空回调（点了不做事）。
pub(crate) fn show_toast<F>(app_id: &str, spec: &ToastSpec, on_view: F) -> windows::core::Result<()>
where
    F: Fn() + Send + 'static,
{
    let document = XmlDocument::new()?;
    document.LoadXml(&HSTRING::from(spec.xml.as_str()))?;
    let toast = ToastNotification::CreateToastNotification(&document)?;
    if let Some(identity) = &spec.identity {
        toast.SetTag(&HSTRING::from(identity.tag.as_str()))?;
        toast.SetGroup(&HSTRING::from(identity.group.as_str()))?;
    }
    if spec.suppress_popup {
        // 只进通知中心（同 tag 时原地替换那一条），不弹横幅。
        toast.SetSuppressPopup(true)?;
    }
    let handler: TypedEventHandler<ToastNotification, IInspectable> = TypedEventHandler::new(
        move |_sender: Ref<'_, ToastNotification>, args: Ref<'_, IInspectable>| {
            if activation_argument(args.as_ref()).as_deref() != Some(TOAST_ARG_DISMISS) {
                on_view();
            }
            Ok(())
        },
    );
    toast.Activated(&handler)?;
    let shown =
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))?.Show(&toast);
    // 沿用 tauri-winrt-notification 的做法：Show 返回后稍等再释放本地引用，免得激活回调注册未落定。
    std::thread::sleep(TOAST_SHOW_SETTLE);
    shown
}

fn activation_argument(args: Option<&IInspectable>) -> Option<String> {
    let args = args?.cast::<ToastActivatedEventArgs>().ok()?;
    args.Arguments().ok().map(|value| value.to_string())
}

/// 从屏幕与通知中心移除一条 toast。通知已不存在时系统返回错误，由调用方当作「没有可撤回的」。
pub(crate) fn remove_toast(app_id: &str, identity: &ToastIdentity) -> windows::core::Result<()> {
    ToastNotificationManager::History()?.RemoveGroupedTagWithId(
        &HSTRING::from(identity.tag.as_str()),
        &HSTRING::from(identity.group.as_str()),
        &HSTRING::from(app_id),
    )
}
