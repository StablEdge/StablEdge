//! macOS 通知：`UNUserNotificationCenter` + delegate。
//!
//! 为什么不用 `tauri-plugin-notification`：它在桌面端没有点击回调（`ActionType`
//! 那套只在 mobile 生效），用户点了「任务完成」卡片什么都不会发生。UserNotifications
//! 框架的 delegate 能同时解决两件事：
//!
//! - `didReceiveNotificationResponse`：点击卡片 → 拉回发出通知的窗口（`userInfo` 里的
//!   [`ORIGIN_KEY`]）+ 把 target 交给它切页（macOS 点击通知本身只会激活应用，窗口若已
//!   隐藏到菜单栏并不会自己回来）；
//! - `willPresentNotification`：应用在**前台**时系统默认吞掉通知，显式要求以横幅呈现，
//!   与 Windows toast 的表现对齐。
//!
//! 前置条件：进程必须能解析出 bundle identifier（`UNUserNotificationCenter` 会读
//! `bundleProxyForCurrentProcess`，拿不到时直接抛 NSInternalInconsistencyException），
//! 因此 [`available`] 先探测，拿不到就回落到插件。`tauri dev` 的裸二进制能从内嵌
//! Info.plist 解析出正式版 bundle id、走的是本路径，但它不在 .app 里、签名身份是
//! `agent_desktop-<hash>`，系统直接拒绝授权（`granted=false`），系统设置里的开关只对
//! /Applications 下签名的正式版生效。套壳 bundle 也行不通：Tauri 在 macOS 上拒绝
//! 路径含软链的 current_exe，而拷进 bundle 又会打乱 dev 下按 exe 推导的资源路径。
//! 要验证通知只能用签名的正式包。
//!
//! 撤回（0.4.5 合并 domode 时补上，对应 Windows 的按 tag 撤回）：带 tag（或 dedupe_key）
//! 的通知以 [`super::toast::toast_identity`] 推出的 `group/tag` 作 request identifier 投递，
//! 撤回时按同一 identifier 从已投递与待投递列表里删除；同 identifier 再次投递会替换旧卡片，
//! 与 Windows toast 的 tag 语义一致。常驻（提醒样式）由 Info.plist 的
//! `NSUserNotificationAlertStyle = alert` 给默认值，UN 与旧 API 共用这个应用级设置。

use super::toast::{toast_identity, ToastIdentity};
use super::{on_activated, DesktopNotifyRequest, DesktopNotifyTarget, NotificationAuthorization};
use objc2::rc::Retained;
use objc2::runtime::{NSObject, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread, DefinedClass};
use objc2_foundation::{NSArray, NSBundle, NSDictionary, NSObjectProtocol, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNNotificationSettings, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::Mutex;
use tauri::AppHandle;

/// `userInfo` 里承载 [`DesktopNotifyTarget`] JSON 的键。
const TARGET_KEY: &str = "stabledgeTarget";
/// `userInfo` 里承载发出通知的窗口 label 的键：多窗口下点击只拉回那一个窗口。
const ORIGIN_KEY: &str = "stabledgeOrigin";

/// delegate 是否已装好。`setDelegate:` 是 weak property，只装一次并让实例活到
/// 进程退出。
static DELEGATE_INSTALLED: AtomicBool = AtomicBool::new(false);

/// 最近一次已知的授权状态，供同步的 [`show`] 判断该不该直接报失败。
///
/// [`show`] 没法等异步的授权查询回调，而「授权被拒时仍报成功」会让任务日志显示
/// 「通知已发送」、用户却什么都没收到（排查通知不弹窗时就卡在这里）。所以每次拿到
/// 授权结果都顺手缓存，让投递前至少能挡住已知被拒的情况。
static LAST_KNOWN_AUTHORIZATION: AtomicU8 = AtomicU8::new(AUTHORIZATION_UNKNOWN);

const AUTHORIZATION_UNKNOWN: u8 = 0;
const AUTHORIZATION_GRANTED: u8 = 1;
const AUTHORIZATION_DENIED: u8 = 2;

/// `UNAuthorizationStatus` → [`NotificationAuthorization`]。
///
/// `UNAuthorizationStatus` 是 newtype 而非枚举，用 `==` 比而不是 match 模式，
/// 免得将来 Apple 加了新常量时匹配语义悄悄变化。
fn map_status(status: UNAuthorizationStatus) -> NotificationAuthorization {
    if status == UNAuthorizationStatus::NotDetermined {
        NotificationAuthorization::NotDetermined
    } else if status == UNAuthorizationStatus::Denied {
        NotificationAuthorization::Denied
    } else if status == UNAuthorizationStatus::Authorized
        || status == UNAuthorizationStatus::Provisional
        || status == UNAuthorizationStatus::Ephemeral
    {
        // Provisional（静默投递）与 Ephemeral（App Clip）都投得出去，一并算已授权。
        NotificationAuthorization::Authorized
    } else {
        NotificationAuthorization::Unsupported
    }
}

/// 记下授权结果供 [`show`] 同步查询；`NotDetermined` / `Unsupported` 不覆盖已知值。
fn remember(authorization: NotificationAuthorization) -> NotificationAuthorization {
    let cached = match authorization {
        NotificationAuthorization::Authorized => AUTHORIZATION_GRANTED,
        NotificationAuthorization::Denied => AUTHORIZATION_DENIED,
        _ => return authorization,
    };
    LAST_KNOWN_AUTHORIZATION.store(cached, Ordering::SeqCst);
    authorization
}

/// 查询当前授权状态。
pub async fn authorization() -> NotificationAuthorization {
    if !available() {
        return NotificationAuthorization::Unsupported;
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    {
        // objc2 对象一律留在这个块里：它们不是 `Send`，跨 await 持有会让整个
        // command future 失去 `Send`。block 注册后由系统 copy，这里丢掉无妨。
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let sender = Mutex::new(Some(sender));
        let handler = block2::RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            let status = unsafe { settings.as_ref().authorizationStatus() };
            tracing::debug!(
                target: "desktop_notification",
                status = status.0,
                "notification authorization status"
            );
            if let Ok(mut sender) = sender.lock() {
                if let Some(sender) = sender.take() {
                    let _ = sender.send(map_status(status));
                }
            }
        });
        center.getNotificationSettingsWithCompletionHandler(&handler);
    }
    remember(
        receiver
            .await
            .unwrap_or(NotificationAuthorization::Unsupported),
    )
}

/// 请求授权，等用户在系统框上作出响应。
///
/// 系统框只会在 `NotDetermined` 时弹；已经有结论的重复调用会立刻回调当前状态，
/// 因此这里不必先查一次。
pub async fn request_authorization(app: &AppHandle) -> NotificationAuthorization {
    if !available() {
        return NotificationAuthorization::Unsupported;
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    {
        let center = UNUserNotificationCenter::currentNotificationCenter();
        // 顺带把 delegate 装上：点击回调依赖它，而用户刚授权完就可能收到第一条通知。
        ensure_delegate(app, &center);
        let sender = Mutex::new(Some(sender));
        let handler = block2::RcBlock::new(
            move |granted: objc2::runtime::Bool, error: *mut objc2_foundation::NSError| {
                tracing::debug!(
                    target: "desktop_notification",
                    granted = granted.as_bool(),
                    error = %describe_error(error),
                    "notification authorization requested"
                );
                if let Ok(mut sender) = sender.lock() {
                    if let Some(sender) = sender.take() {
                        let _ = sender.send(if granted.as_bool() {
                            NotificationAuthorization::Authorized
                        } else {
                            NotificationAuthorization::Denied
                        });
                    }
                }
            },
        );
        center.requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
            &handler,
        );
    }
    remember(
        receiver
            .await
            .unwrap_or(NotificationAuthorization::Unsupported),
    )
}

struct DelegateIvars {
    app: AppHandle,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "StablEdgeNotificationDelegate"]
    #[ivars = DelegateIvars]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive_response(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            completion: &block2::DynBlock<dyn Fn()>,
        ) {
            let target = target_from_response(response);
            let origin = origin_from_response(response);
            on_activated(&self.ivars().app, &origin, target.as_ref());
            completion.call(());
        }

        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            completion: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            completion.call((UNNotificationPresentationOptions::Banner
                | UNNotificationPresentationOptions::Sound,));
        }
    }
);

/// 从点击响应里取回 target。解析失败只当作「无 target」：点击仍会拉回主窗口。
fn target_from_response(response: &UNNotificationResponse) -> Option<DesktopNotifyTarget> {
    let content = response.notification().request().content();
    let user_info = content.userInfo();
    let key = NSString::from_str(TARGET_KEY);
    let raw = user_info.objectForKey(&key)?;
    let json = raw.downcast_ref::<NSString>()?.to_string();
    match serde_json::from_str(&json) {
        Ok(target) => Some(target),
        Err(error) => {
            tracing::warn!(
                target: "desktop_notification",
                %error,
                "notification target payload was not decodable"
            );
            None
        }
    }
}

/// 取回发出通知的窗口 label。缺失时给 `main`：窗口已不在时 `on_activated` 会
/// 回落到最近聚焦的工作区窗口。
fn origin_from_response(response: &UNNotificationResponse) -> String {
    let content = response.notification().request().content();
    let key = NSString::from_str(ORIGIN_KEY);
    content
        .userInfo()
        .objectForKey(&key)
        .and_then(|raw| {
            raw.downcast_ref::<NSString>()
                .map(|label| label.to_string())
        })
        .unwrap_or_else(|| crate::ipc::constants::windows::MAIN.to_owned())
}

/// 授权回调里的 `NSError`：拒绝原因（如 `UNErrorDomain` code 1 = 本应用不允许通知）只在这里。
fn describe_error(error: *mut objc2_foundation::NSError) -> String {
    match unsafe { error.as_ref() } {
        None => "none".into(),
        Some(error) => format!(
            "{} code={} {}",
            error.domain(),
            error.code(),
            error.localizedDescription()
        ),
    }
}

/// 本进程能否使用 UserNotifications：要求有 .app bundle。
pub fn available() -> bool {
    NSBundle::mainBundle().bundleIdentifier().is_some()
}

/// 首次调用时装 delegate 并请求通知授权（系统只会真正弹一次）。
fn ensure_delegate(app: &AppHandle, center: &UNUserNotificationCenter) {
    if DELEGATE_INSTALLED.swap(true, Ordering::SeqCst) {
        return;
    }
    let delegate = Delegate::alloc().set_ivars(DelegateIvars { app: app.clone() });
    let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // weak property：实例必须活过本函数，否则 center 拿到的是悬垂弱引用。
    // 应用级单例，生命周期本就等于进程，故意泄漏而不做回收。
    std::mem::forget(delegate);

    let handler = block2::RcBlock::new(
        |granted: objc2::runtime::Bool, error: *mut objc2_foundation::NSError| {
            tracing::debug!(
                target: "desktop_notification",
                granted = granted.as_bool(),
                error = %describe_error(error),
                "notification authorization resolved"
            );
            remember(if granted.as_bool() {
                NotificationAuthorization::Authorized
            } else {
                NotificationAuthorization::Denied
            });
        },
    );
    center.requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
        &handler,
    );
}

pub fn show(app: &AppHandle, origin: &str, request: &DesktopNotifyRequest) -> Result<(), String> {
    // 已知被拒就别再投递了：系统会静默丢弃，而返回 Ok 会让调用方把「通知已发送」
    // 写进任务日志，用户收不到通知却查不出原因。
    if LAST_KNOWN_AUTHORIZATION.load(Ordering::SeqCst) == AUTHORIZATION_DENIED {
        // 系统设置的通知列表里是本应用的显示名（Me 档为 StablEdge Me，§98）。
        return Err(format!(
            "系统通知授权被拒绝；请在「系统设置 → 通知」里允许 {} 发送通知",
            crate::flavor::DISPLAY_NAME
        ));
    }

    let center = UNUserNotificationCenter::currentNotificationCenter();
    ensure_delegate(app, &center);

    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(&request.title));
    content.setBody(&NSString::from_str(&request.body));
    let mut keys = vec![NSString::from_str(ORIGIN_KEY)];
    let mut values = vec![NSString::from_str(origin)];
    if let Some(target) = &request.target {
        let json = serde_json::to_string(target)
            .map_err(|error| format!("encode notification target failed: {error}"))?;
        keys.push(NSString::from_str(TARGET_KEY));
        values.push(NSString::from_str(&json));
    }
    let key_refs: Vec<&NSString> = keys.iter().map(|key| &**key).collect();
    let value_refs: Vec<&NSString> = values.iter().map(|value| &**value).collect();
    let info = NSDictionary::from_slices(&key_refs, &value_refs);
    // `setUserInfo:` 的入参是擦除了泛型的 `NSDictionary<AnyObject, AnyObject>`；
    // 运行期是同一个 NSDictionary，键值都是 NSString，擦除是安全的。
    let erased: Retained<NSDictionary> = unsafe { Retained::cast_unchecked(info) };
    unsafe { content.setUserInfo(&erased) };

    // trigger 为 None：立即投递。有 tag 时 identifier = group/tag（可撤回、同 tag 替换）；
    // 没有 tag 用随机 uuid，避免同标题通知互相顶替。
    let tag = request
        .tag
        .as_deref()
        .filter(|tag| !tag.trim().is_empty())
        .or(request.dedupe_key.as_deref());
    let id = match toast_identity(tag, request.target.as_ref()) {
        Some(identity) => NSString::from_str(&request_identifier(&identity)),
        None => NSString::from_str(&uuid::Uuid::new_v4().to_string()),
    };
    let un_request =
        UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None);
    center.addNotificationRequest_withCompletionHandler(&un_request, None);
    Ok(())
}

/// 通知请求的 identifier：`<group>/<tag>`，与 Windows toast 的 tag + group 一一对应。
pub(super) fn request_identifier(identity: &ToastIdentity) -> String {
    format!("{}/{}", identity.group, identity.tag)
}

/// 按 identifier 撤回：已投递的从通知中心删掉，还没投递的一并取消。通知中心不回报
/// 是否真的删到了，按「已交给系统」返回 true（与 Windows `remove_toast` 成功一致）。
pub fn retract(identity: &ToastIdentity) -> bool {
    let center = UNUserNotificationCenter::currentNotificationCenter();
    let id = NSString::from_str(&request_identifier(identity));
    let ids = NSArray::from_retained_slice(&[id]);
    center.removeDeliveredNotificationsWithIdentifiers(&ids);
    center.removePendingNotificationRequestsWithIdentifiers(&ids);
    true
}
