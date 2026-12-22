//! 网页窗口的宿主可见反馈：建窗时按起始地址写初始标题、导航提交与完成时写标题、
//! 拦截时标题临时加「已拦截」、广播 `plugin_window_web_navigated`、下载经宿主对话框确认。
//!
//! 标题只由这里写：页面 `document.title` 不同步（不设 title 回调），插件也不能经
//! `window.set_title` 改网页窗口标题（`ops_window::own` 拒绝网页窗口）。

use std::time::Duration;

#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter, Manager};
#[cfg(feature = "gui")]
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use url::Url;

use super::policy;
use super::title_i18n;
use super::PluginWindowWebNavigatedPayload;
use crate::ipc::constants::events::PLUGIN_WINDOW_WEB_NAVIGATED;
use crate::plugin::generated_workspace_protocol::errors as codes;
use crate::state::AppState;

/// 「已拦截」标题保留多久后恢复为当前页面的标题。
pub(super) const BLOCKED_NOTICE_DURATION: Duration = Duration::from_secs(5);
const DOWNLOAD_DIALOG_TITLE: &str = "插件网页想要下载文件";
const DOWNLOAD_CONFIRM: &str = "用系统浏览器下载";
const DOWNLOAD_CANCEL: &str = "取消";
const LOG_TARGET: &str = "stabledge::plugin_web";
/// L3 审计日志目标（只含注册域）。
const AUDIT_TARGET: &str = "stabledge::plugin_web_audit";

/// 回调里需要的窗口身份（不含 label 以外的宿主内部信息）。
#[derive(Debug, Clone)]
pub(super) struct WebContext {
    pub app: AppHandle,
    pub parent_label: String,
    pub webview_label: String,
    pub handle: String,
    pub plugin_id: String,
    pub window_id: String,
    pub plugin_name: String,
    /// L3（`web_any`）写审计日志：只记注册域，不记完整地址、路径与查询。
    pub audit_domains: bool,
}

impl WebContext {
    fn set_title(&self, title: &str) {
        if let Some(window) = self.app.get_window(&self.parent_label) {
            if let Err(error) = window.set_title(title) {
                tracing::debug!(target: LOG_TARGET, %error, "set plugin web title failed");
            }
        }
    }

    /// 按当前界面语言合成标题（每次现读，切换语言后下一次写标题即生效）。
    fn compose_title(&self, url: &Url, blocked: Option<&str>) -> String {
        let state = self.app.try_state::<AppState>();
        let locale = title_i18n::current(state.as_deref());
        policy::compose_web_title(&self.plugin_name, url, blocked, locale)
    }

    fn current_url(&self) -> Option<Url> {
        let webview = self.app.get_webview(&self.webview_label)?;
        // 不能直接 `webview.url()`：mac 上没加载过页面的 WebView 会在主线程 panic 退出（清单 §49）。
        crate::webview_url::current(&webview).filter(|url| url.scheme() == policy::WEB_SCHEME)
    }

    fn emit(&self, url: &Url, blocked: bool) {
        let host = policy::display_host(url);
        let payload = PluginWindowWebNavigatedPayload {
            handle: self.handle.clone(),
            plugin_id: self.plugin_id.clone(),
            window_id: self.window_id.clone(),
            registrable_domain: url
                .host()
                .and_then(|value| policy::registrable_domain(&value))
                .unwrap_or_else(|| host.clone()),
            host,
            blocked_code: blocked.then(|| codes::PLUGIN_WINDOW_WEB_NAVIGATION_BLOCKED.to_string()),
        };
        if let Err(error) = self.app.emit(PLUGIN_WINDOW_WEB_NAVIGATED, payload) {
            tracing::warn!(target: LOG_TARGET, %error, "emit plugin_window_web_navigated failed");
        }
    }

    /// 白名单内的 `target=_blank` / `window.open`：不开新窗口，在本窗口打开。
    pub(super) fn navigate_in_place(&self, url: Url) {
        let context = self.clone();
        crate::runtime::spawn_background(async move {
            if let Some(webview) = context.app.get_webview(&context.webview_label) {
                if let Err(error) = webview.navigate(url) {
                    tracing::debug!(target: LOG_TARGET, %error, "plugin web in-place navigation failed");
                }
            }
        });
    }

    /// 建窗时的标题：按起始地址合成，与导航后的标题同一格式。不用清单里的窗口标题：
    /// 那是插件作者随意写的文字，首次加载完成前会一直占着域名提示的位置。
    pub(super) fn initial_title(&self, start: &Url) -> String {
        self.compose_title(start, None)
    }

    /// 主框架导航已提交（WebView2 `ContentLoading`）：按 WebView 当前地址写标题，不广播、不记审计。
    ///
    /// 不等导航完成：页面可以用挂起的子资源拖住 onload，内容已换成新页而标题还是上一页。
    /// 也不提前到 `on_navigation`（导航尚未提交）写目标地址：页面可以发起一个永远不提交的
    /// 导航，让标题显示别人的域名而内容还是自己的。
    pub(super) fn on_page_started(&self, url: &Url) {
        if policy::is_titled_page(url) {
            self.set_title(&self.compose_title(url, None));
        }
    }

    /// 主框架导航完成：按实际落地地址写标题并广播。
    pub(super) fn on_page_finished(&self, url: &Url) {
        if url.scheme() != policy::WEB_SCHEME {
            return;
        }
        self.set_title(&self.compose_title(url, None));
        self.emit(url, false);
        if self.audit_domains {
            let domain = url
                .host()
                .and_then(|host| policy::registrable_domain(&host))
                .unwrap_or_else(|| policy::display_host(url));
            tracing::info!(
                target: AUDIT_TARGET,
                plugin_id = %self.plugin_id, window_id = %self.window_id, domain = %domain,
                "plugin web_any navigation audit"
            );
        }
    }

    /// 导航 / 弹窗 / 子框架 / 证书错误被拦截：标题临时加「已拦截 {注册域}」，到时恢复。
    ///
    /// 拦截发生在 WebView2 的 UI 线程回调里；读当前地址、改标题换到异步任务里做，
    /// 不在回调内同步等待 UI 线程。
    pub(super) fn on_blocked(&self, target: String) {
        let context = self.clone();
        crate::runtime::spawn_background(async move { context.show_blocked(&target).await });
    }

    async fn show_blocked(&self, target: &str) {
        let label = policy::blocked_label(target);
        tracing::info!(
            target: LOG_TARGET,
            plugin_id = %self.plugin_id, window_id = %self.window_id, blocked = %label,
            "plugin web navigation blocked"
        );
        let Some(current) = self.current_url() else {
            return;
        };
        self.set_title(&self.compose_title(&current, Some(&label)));
        if let Ok(blocked) = Url::parse(target) {
            if blocked.host().is_some() {
                self.emit(&blocked, true);
            }
        }
        tokio::time::sleep(BLOCKED_NOTICE_DURATION).await;
        if let Some(url) = self.current_url() {
            self.set_title(&self.compose_title(&url, None));
        }
    }

    /// 页面触发下载：WebView 内一律取消，由宿主对话框确认后交给系统浏览器。
    /// 非 https / 私网地址直接拦截，不弹确认。下载回调在 UI 线程，对话框换到异步任务里弹。
    pub(super) fn request_download(&self, url: Url) {
        let context = self.clone();
        crate::runtime::spawn_background(async move { context.confirm_download(&url) });
    }

    fn confirm_download(&self, url: &Url) {
        let downloadable = url.scheme() == policy::WEB_SCHEME && !policy::is_private_target(url);
        if !downloadable {
            self.on_blocked(url.to_string());
            return;
        }
        let Some(parent) = self.app.get_window(&self.parent_label) else {
            return;
        };
        let message = format!(
            "「{}」的网页窗口想从 {} 下载文件。\n\n确认后将交给系统浏览器下载。",
            self.plugin_name.trim(),
            policy::display_host(url)
        );
        let target = url.to_string();
        self.app
            .dialog()
            .message(message)
            .title(DOWNLOAD_DIALOG_TITLE)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                DOWNLOAD_CONFIRM.to_string(),
                DOWNLOAD_CANCEL.to_string(),
            ))
            .parent(&parent)
            .show(move |confirmed| {
                if confirmed {
                    if let Err(error) = crate::security::open_url_str(&target) {
                        tracing::warn!(target: LOG_TARGET, %error, "open download in system browser failed");
                    }
                }
            });
    }
}
