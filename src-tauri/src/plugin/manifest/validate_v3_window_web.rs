//! 网页窗口（`contributions.windows[].content`）的安装校验。
//!
//! 与 `plugin/protocol/v3/manifest.schema.json`、`scripts/validate-plugin-workspace.mjs`
//! 三处一致；地址规则与运行时共用 `plugin::window::web::policy`。错误字段名带上
//! 可以直接照改的说明。

use super::super::registry_permissions::{
    PERMISSION_UI_WINDOW_POSITION, PERMISSION_UI_WINDOW_WEB, PERMISSION_UI_WINDOW_WEB_ANY,
};
use super::super::window::web::policy;
use super::limits;
use super::surface_types::{
    PluginWindowChrome, PluginWindowContribution, PluginWindowWebContent, PluginWindowWebKind,
};
use super::ManifestError;

type WebResult = Result<(), ManifestError>;

fn invalid(field: &'static str) -> WebResult {
    Err(ManifestError::InvalidField(field))
}

/// 网页窗口的外壳、互斥项与权限。`has_permission` 查清单是否申请了该权限。
pub(super) fn validate_web_window(
    window: &PluginWindowContribution,
    web: &PluginWindowWebContent,
    has_permission: &impl Fn(&str) -> bool,
) -> WebResult {
    if window.chrome != PluginWindowChrome::System {
        return invalid(r#"contributions.windows[].chrome (网页窗口必须设置 chrome: "system")"#);
    }
    if window.always_on_top {
        return invalid(
            "contributions.windows[].always_on_top (网页窗口不能置顶，请删除 always_on_top)",
        );
    }
    if window.transparent {
        return invalid(
            "contributions.windows[].transparent (网页窗口不能透明，请删除 transparent)",
        );
    }
    match web.kind {
        PluginWindowWebKind::WebAllowlist => {
            if !has_permission(PERMISSION_UI_WINDOW_WEB) {
                return invalid(
                    "contributions.windows[].content (web_allowlist 需要申请 ui.window.web)",
                );
            }
            validate_allowlist(web)
        }
        PluginWindowWebKind::WebAny => validate_web_any(web, has_permission),
    }
}

/// L3：任意公网 https。不写白名单；与自定坐标互斥（任意网页 + 任意位置可伪装系统弹窗）。
fn validate_web_any(
    web: &PluginWindowWebContent,
    has_permission: &impl Fn(&str) -> bool,
) -> WebResult {
    if !has_permission(PERMISSION_UI_WINDOW_WEB_ANY) {
        return invalid("contributions.windows[].content (web_any 需要申请 ui.window.web_any)");
    }
    if has_permission(PERMISSION_UI_WINDOW_POSITION) {
        return invalid(
            "requested_permissions (声明 web_any 网页窗口时不能申请 ui.window.position)",
        );
    }
    if !web.allowed_origins.is_empty() {
        return invalid(
            "contributions.windows[].content.allowed_origins (web_any 不写白名单，请删除 allowed_origins)",
        );
    }
    validate_start_url(&web.url)
}

fn validate_allowlist(web: &PluginWindowWebContent) -> WebResult {
    if web.allowed_origins.is_empty() || web.allowed_origins.len() > limits::MAX_WEB_ALLOWED_ORIGINS
    {
        return invalid("contributions.windows[].content.allowed_origins (需要 1 到 16 项)");
    }
    let mut origins = Vec::with_capacity(web.allowed_origins.len());
    for raw in &web.allowed_origins {
        let Some(origin) = policy::normalize_origin(raw).filter(|origin| origin == raw) else {
            return invalid(
                "contributions.windows[].content.allowed_origins (每项写成 https://主机[:端口]，小写、不带路径和通配符)",
            );
        };
        let Some(parsed) = policy::parse_https(&origin) else {
            return invalid("contributions.windows[].content.allowed_origins");
        };
        if parsed
            .host()
            .is_some_and(|host| policy::is_public_suffix(&host))
        {
            return invalid(
                "contributions.windows[].content.allowed_origins (不能是公共后缀，如 com、co.uk、github.io)",
            );
        }
        if policy::is_private_target(&parsed) {
            return invalid(
                "contributions.windows[].content.allowed_origins (不能是本机或私网地址)",
            );
        }
        if origins.contains(&origin) {
            return invalid("contributions.windows[].content.allowed_origins (有重复项)");
        }
        origins.push(origin);
    }
    validate_start_url(&web.url)?;
    let scope = policy::WebScope::Allowlist(origins);
    if !policy::decide_navigation(&web.url, &scope).allowed() {
        return invalid(
            "contributions.windows[].content.url (url 的 origin 必须在 allowed_origins 里)",
        );
    }
    Ok(())
}

/// 起始地址：https、长度上限、非私网。
pub(super) fn validate_start_url(raw: &str) -> WebResult {
    if raw.chars().count() > limits::MAX_WEB_URL_CHARS {
        return invalid("contributions.windows[].content.url (过长，上限 2048 字符)");
    }
    let Some(url) = policy::parse_https(raw) else {
        return invalid("contributions.windows[].content.url (必须是 https:// 开头的完整地址)");
    };
    if policy::is_private_target(&url) {
        return invalid("contributions.windows[].content.url (不能是本机或私网地址)");
    }
    Ok(())
}

/// 反向：申请了网页权限却没有任何对应的网页窗口，属于死配置。
pub(super) fn validate_web_permissions(
    windows: &[PluginWindowContribution],
    has_permission: &impl Fn(&str) -> bool,
) -> WebResult {
    let has_kind = |kind: PluginWindowWebKind| {
        windows
            .iter()
            .any(|window| window.content.as_ref().is_some_and(|web| web.kind == kind))
    };
    if has_permission(PERMISSION_UI_WINDOW_WEB) && !has_kind(PluginWindowWebKind::WebAllowlist) {
        return invalid(
            "requested_permissions (ui.window.web 需要至少一个 content.kind 为 web_allowlist 的窗口)",
        );
    }
    if has_permission(PERMISSION_UI_WINDOW_WEB_ANY) && !has_kind(PluginWindowWebKind::WebAny) {
        return invalid(
            "requested_permissions (ui.window.web_any 需要至少一个 content.kind 为 web_any 的窗口)",
        );
    }
    Ok(())
}
