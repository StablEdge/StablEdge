//! 打开网页窗口：运行时兜底校验 → 授权 → 建窗。调用方（`ops::open_declared`）已核对
//! 插件启用、`ui.window` 授权与单实例复用。

#[cfg(feature = "gui")]
use tauri::AppHandle;

use super::super::codes;
use super::super::gesture::UserGesture;
use super::super::ops::{granted, launch};
use super::super::types::PluginWindowOpenResult;
use super::super::WindowEntry;
use super::builder::{self, WebBuild};
use super::notice::WebContext;
use super::policy::{self, WebScope};
use super::{webview_label, WebWindowState};
use crate::commands::error::SerializableError;
use crate::plugin::layout;
use crate::plugin::manifest::{
    PluginWindowChrome, PluginWindowContribution, PluginWindowWebContent, PluginWindowWebKind,
};
use crate::plugin::registry_permissions::{PERMISSION_UI_WINDOW_WEB, PERMISSION_UI_WINDOW_WEB_ANY};
use crate::state::AppState;

/// 开发者设置里的 L3 总开关（UI 偏好表）；与前端 `PREF_KEY_PLUGIN_WINDOW_WEB_ANY` 一致。
pub(crate) const PREF_KEY_WEB_ANY_ENABLED: &str = "plugin_window.web_any_enabled";
/// 开关打开时写入的值；其他值或未写一律视为关闭（默认关）。
pub(crate) const PREF_VALUE_ENABLED: &str = "true";

fn web_any_enabled(state: &AppState) -> bool {
    crate::commands::ui_preferences::read_preference(&state.user_root(), PREF_KEY_WEB_ANY_ENABLED)
        .is_some_and(|value| value == PREF_VALUE_ENABLED)
}

/// 运行时兜底：与安装校验同一套规则；不合规直接拒绝打开（防旧库 / 手改清单）。
pub(crate) fn runtime_scope(
    declared: &PluginWindowContribution,
    web: &PluginWindowWebContent,
) -> Result<(WebScope, url::Url), SerializableError> {
    if declared.chrome != PluginWindowChrome::System {
        return Err(codes::web_content_invalid(
            r#"网页窗口必须设置 chrome: "system""#,
        ));
    }
    if declared.always_on_top || declared.transparent {
        return Err(codes::web_content_invalid("网页窗口不能置顶或透明"));
    }
    let start = policy::parse_https(&web.url)
        .filter(|url| !policy::is_private_target(url))
        .ok_or_else(|| codes::web_content_invalid("起始地址必须是公网 https 地址"))?;
    let scope = match web.kind {
        PluginWindowWebKind::WebAllowlist => {
            let origins = web
                .allowed_origins
                .iter()
                .map(|raw| policy::normalize_origin(raw))
                .collect::<Option<Vec<_>>>()
                .filter(|origins| !origins.is_empty())
                .ok_or_else(|| codes::web_content_invalid("allowed_origins 无效"))?;
            WebScope::Allowlist(origins)
        }
        PluginWindowWebKind::WebAny => {
            if !web.allowed_origins.is_empty() {
                return Err(codes::web_content_invalid("web_any 不写 allowed_origins"));
            }
            WebScope::Any
        }
    };
    if !policy::decide_navigation(start.as_str(), &scope).allowed() {
        return Err(codes::web_content_invalid(
            "起始地址不在 allowed_origins 里",
        ));
    }
    Ok((scope, start))
}

fn required_permission(kind: PluginWindowWebKind) -> &'static str {
    match kind {
        PluginWindowWebKind::WebAllowlist => PERMISSION_UI_WINDOW_WEB,
        PluginWindowWebKind::WebAny => PERMISSION_UI_WINDOW_WEB_ANY,
    }
}

/// L3 额外门槛的纯判定：先看开发者总开关，再看本次打开有没有用户手势。只认显式的
/// 手势标记、不看 `focus`：抢焦点的入口不等于用户点了。
fn web_any_gate(enabled: bool, gesture: UserGesture) -> Result<(), SerializableError> {
    if !enabled {
        return Err(codes::web_any_disabled());
    }
    if gesture != UserGesture::Confirmed {
        return Err(codes::activation_required());
    }
    Ok(())
}

fn check_web_any(state: &AppState, gesture: UserGesture) -> Result<(), SerializableError> {
    web_any_gate(web_any_enabled(state), gesture)
}

pub(in super::super) fn open(
    app: &AppHandle,
    state: &AppState,
    base: WindowEntry,
    declared: &PluginWindowContribution,
    web: &PluginWindowWebContent,
    focus: bool,
    gesture: UserGesture,
) -> Result<PluginWindowOpenResult, SerializableError> {
    if web.kind == PluginWindowWebKind::WebAny {
        check_web_any(state, gesture)?;
    }
    let permission = required_permission(web.kind);
    if !granted(state, &base.plugin_id, &base.workspace_id, permission) {
        return Err(codes::permission_denied(permission));
    }
    let (scope, start_url) = runtime_scope(declared, web)?;
    let data_dir = layout::plugin_web_data_dir(&state.plugin_data_dir(), &base.plugin_id)
        .map_err(|error| codes::open_failed("data_dir", error))?;
    let mut entry = base;
    // 网页窗口没有壳页：不置顶、不透明、不能自定坐标、没有布局。
    entry.spec.always_on_top = false;
    entry.spec.transparent = false;
    entry.spec.position_granted = false;
    entry.spec.layouts.clear();
    entry.web = Some(WebWindowState { kind: web.kind });
    let plugin_name = entry.spec.plugin_name.clone();
    launch(app, state, entry, focus, move |placement, entry| {
        let context = WebContext {
            app: app.clone(),
            parent_label: entry.label.clone(),
            webview_label: webview_label(&entry.label),
            handle: entry.handle.clone(),
            plugin_id: entry.plugin_id.clone(),
            window_id: entry.window_id.clone(),
            plugin_name,
            audit_domains: web.kind == PluginWindowWebKind::WebAny,
        };
        builder::build(WebBuild {
            context,
            spec: &entry.spec,
            placement,
            scope,
            start_url,
            data_dir,
        })
        .map(|_| ())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::generated_workspace_protocol::errors;

    fn declared(chrome: &str, url: &str, origins: &[&str]) -> PluginWindowContribution {
        serde_json::from_value(serde_json::json!({
            "id": "docs",
            "title": "文档",
            "workspace": "main",
            "chrome": chrome,
            "size": { "width": 800, "height": 600 },
            "content": { "kind": "web_allowlist", "url": url, "allowed_origins": origins }
        }))
        .unwrap()
    }

    fn scope_of(
        window: &PluginWindowContribution,
    ) -> Result<(WebScope, url::Url), SerializableError> {
        runtime_scope(window, window.content.as_ref().unwrap())
    }

    #[test]
    fn runtime_rejects_non_system_chrome() {
        let window = declared(
            "app",
            "https://docs.example.com/",
            &["https://docs.example.com"],
        );
        assert!(scope_of(&window).is_err());
        let window = declared(
            "system",
            "https://docs.example.com/",
            &["https://docs.example.com"],
        );
        let (scope, start) = scope_of(&window).unwrap();
        assert_eq!(start.as_str(), "https://docs.example.com/");
        assert_eq!(
            scope,
            WebScope::Allowlist(vec!["https://docs.example.com".to_string()])
        );
    }

    #[test]
    fn runtime_accepts_any_public_https_for_web_any() {
        let window: PluginWindowContribution = serde_json::from_value(serde_json::json!({
            "id": "browse",
            "title": "浏览",
            "workspace": "main",
            "chrome": "system",
            "size": { "width": 800, "height": 600 },
            "content": { "kind": "web_any", "url": "https://news.example.org/" }
        }))
        .unwrap();
        let (scope, _) = scope_of(&window).unwrap();
        assert_eq!(scope, WebScope::Any);
        let mut private = window.clone();
        private.content.as_mut().unwrap().url = "https://10.0.0.1/".into();
        assert!(scope_of(&private).is_err());
        let mut with_origins = window;
        with_origins.content.as_mut().unwrap().allowed_origins =
            vec!["https://news.example.org".into()];
        assert!(scope_of(&with_origins).is_err());
        assert_eq!(
            required_permission(PluginWindowWebKind::WebAny),
            PERMISSION_UI_WINDOW_WEB_ANY
        );
    }

    #[test]
    fn runtime_rejects_out_of_scope_or_private_start() {
        let window = declared(
            "system",
            "https://other.example.com/",
            &["https://docs.example.com"],
        );
        assert!(scope_of(&window).is_err());
        let window = declared("system", "https://127.0.0.1/", &["https://127.0.0.1"]);
        assert!(scope_of(&window).is_err());
        let mut window = declared(
            "system",
            "https://docs.example.com/",
            &["https://docs.example.com"],
        );
        window.always_on_top = true;
        assert!(scope_of(&window).is_err());
    }

    fn gate_code(enabled: bool, gesture: UserGesture) -> Option<String> {
        web_any_gate(enabled, gesture).err().map(|err| err.code)
    }

    /// 总开关关着时一律报未开启（不论手势）；开着时只有显式手势才放行。
    #[test]
    fn web_any_gate_checks_switch_then_gesture() {
        assert_eq!(gate_code(true, UserGesture::Confirmed), None);
        assert_eq!(
            gate_code(true, UserGesture::Absent).as_deref(),
            Some(errors::PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED)
        );
        assert_eq!(
            gate_code(false, UserGesture::Confirmed).as_deref(),
            Some(errors::PLUGIN_WINDOW_WEB_ANY_DISABLED)
        );
        assert_eq!(
            gate_code(false, UserGesture::Absent).as_deref(),
            Some(errors::PLUGIN_WINDOW_WEB_ANY_DISABLED)
        );
    }
}
