//! Windows：WebView2 `ICoreWebView2Cookie` 与 [`CookieRecord`] 的互转（`GetCookies` 退路与回写用）。

use super::CookieRecord;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2CookieList, ICoreWebView2CookieManager, COREWEBVIEW2_COOKIE_SAME_SITE_KIND,
    COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX, COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE,
    COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT,
};
use windows_core::{PCWSTR, PWSTR};

const SAME_SITE_STRICT: &str = "Strict";
const SAME_SITE_LAX: &str = "Lax";
const SAME_SITE_NONE: &str = "None";
const ROOT_PATH: &str = "/";

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// # Safety
/// `list` 必须是 `GetCookies` 完成回调交来的有效列表，在 UI 线程调用。
pub(super) unsafe fn collect_cookies(
    list: &ICoreWebView2CookieList,
) -> windows_core::Result<Vec<CookieRecord>> {
    use webview2_com::take_pwstr;

    let mut count = 0u32;
    list.Count(&mut count)?;
    let mut out = Vec::with_capacity(count as usize);
    for i in 0..count {
        let cookie = list.GetValueAtIndex(i)?;
        let mut name = PWSTR::null();
        cookie.Name(&mut name)?;
        let mut value = PWSTR::null();
        cookie.Value(&mut value)?;
        let mut domain = PWSTR::null();
        cookie.Domain(&mut domain)?;
        let mut path = PWSTR::null();
        cookie.Path(&mut path)?;
        let mut expires = 0f64;
        cookie.Expires(&mut expires)?;
        let mut http_only = windows_core::BOOL(0);
        cookie.IsHttpOnly(&mut http_only)?;
        let mut secure = windows_core::BOOL(0);
        cookie.IsSecure(&mut secure)?;
        let mut session = windows_core::BOOL(0);
        cookie.IsSession(&mut session)?;
        let mut same_site = COREWEBVIEW2_COOKIE_SAME_SITE_KIND::default();
        cookie.SameSite(&mut same_site)?;
        out.push(CookieRecord {
            name: take_pwstr(name),
            value: take_pwstr(value),
            domain: take_pwstr(domain),
            path: take_pwstr(path),
            expires: (!session.as_bool() && expires > 0.0).then_some(expires),
            http_only: http_only.as_bool(),
            secure: secure.as_bool(),
            same_site: match same_site {
                COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT => Some(SAME_SITE_STRICT.into()),
                COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX => Some(SAME_SITE_LAX.into()),
                COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE => Some(SAME_SITE_NONE.into()),
                _ => None,
            },
            partition_key: None,
        });
    }
    Ok(out)
}

/// 写入一条 Cookie。
///
/// # Safety
/// 仅可在 `with_webview` 派发的 UI 线程闭包内调用。
pub(super) unsafe fn write_one(
    manager: &ICoreWebView2CookieManager,
    record: &CookieRecord,
) -> windows_core::Result<()> {
    let name = wide(&record.name);
    let value = wide(&record.value);
    let domain = wide(&record.domain);
    let path = wide(if record.path.is_empty() {
        ROOT_PATH
    } else {
        &record.path
    });
    let cookie = manager.CreateCookie(
        PCWSTR(name.as_ptr()),
        PCWSTR(value.as_ptr()),
        PCWSTR(domain.as_ptr()),
        PCWSTR(path.as_ptr()),
    )?;
    if let Some(exp) = record.expires {
        cookie.SetExpires(exp)?;
    }
    cookie.SetIsHttpOnly(record.http_only)?;
    cookie.SetIsSecure(record.secure)?;
    match record.same_site.as_deref() {
        Some(SAME_SITE_STRICT) => cookie.SetSameSite(COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT)?,
        Some(SAME_SITE_NONE) => cookie.SetSameSite(COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE)?,
        Some(SAME_SITE_LAX) => cookie.SetSameSite(COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX)?,
        _ => {}
    }
    manager.AddOrUpdateCookie(&cookie)
}
