//! 登录态共享：按 [`LoginMode`] 与站点选择决定 agent 浏览器带不带、带哪份登录态。
//!
//! - `auto`：用户内嵌浏览器（WebView2，来源见 [`cookies::source`]）与 agent 浏览器（Edge）
//!   之间 Cookie 双向同步，读取范围是目标站点（可注册域名）及其子域；
//! - `ask`：每个站点第一次打开时不注入，[`OpenResult::login_choice`] 带回询问信息，
//!   由 sidecar 弹卡问用户，再经 [`apply_login_choice_shared`] 记住并生效。来源可以是内嵌浏览器
//!   （双向同步）或本机 Edge（[`crate::agent_browser::system_edge`]，只读导入）；
//! - `off`：不同步，agent 用独立 profile。
//!
//! 同步失败都只记 warn、不阻断浏览动作；注入摘要与来源不可用的提示（只含条数和域名）
//! 经 [`AgentLogin::note`] 并入 `browser_open` 的「注意」；读写环节见 [`super::cookie_io`]。
//!
//! 回写（agent 浏览器 → 内嵌浏览器）只写 agent 本轮真正改过的 Cookie：读取内嵌浏览器那一刻
//! 按 `(name, domain, path)` 记快照（[`cookies::snapshot`]），回写时只写快照里没有的新 Cookie，
//! 以及值或属性变了、且用户侧此刻仍等于快照的 Cookie；用户在此期间自己改过的以用户为准，
//! agent 删掉的不删用户侧，没有快照（`off`、读取失败、来源不可用）时不写。host-only 与域
//! Cookie 按 domain 是否带前导点区分，互不顶替；日志只记条数、name 与 domain，不记值。
//!
//! 外部任务会话不走这里的任何规则：入口在 [`super::external`]，先判会话来源再转到本模块。
//!
//! [`OpenResult::login_choice`]: super::OpenResult::login_choice

use super::cookie_io::{
    self, blocking, inject, read_embedded, AgentLogin, INJECT_FROM_EMBEDDED,
    INJECT_FROM_SYSTEM_EDGE,
};
use super::SharedState;
use crate::agent_browser::cookies::{self, notes};
use crate::agent_browser::settings::{self, LoginMode, SiteLoginChoice};
use crate::agent_browser::system_edge::{self, EdgeAvailability, EdgeCookieError};
use crate::agent_browser::AgentBrowserError;
use std::path::{Path, PathBuf};

mod writeback;
#[cfg(test)]
mod writeback_tests;

/// `ask` 模式下需要用户为某站点选择登录态来源。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoginChoicePrompt {
    /// 记忆用的站点键（见 [`settings::site_key`]）。
    pub site: String,
    /// 内嵌浏览器里有该站点的 Cookie。
    pub embedded: bool,
    /// 本机 Edge 能否提供该站点的登录态。
    pub system_edge: EdgeAvailability,
}

/// 本次打开时登录态的处理方式。
#[derive(Debug, Clone, PartialEq, Eq)]
enum LoginPlan {
    Skip,
    Embedded,
    SystemEdge,
    Ask(String),
    /// 后端不支持同步（回落内嵌 WebView2）；带上当前模式，判断要不要提示。
    Unsupported(LoginMode),
}

async fn sync_root(state: &SharedState) -> Option<PathBuf> {
    let guard = state.read().await;
    if !guard.backend().supports_cookie_sync() {
        return None;
    }
    guard.user_root().map(Path::to_path_buf)
}

async fn plan_for(state: &SharedState, host: &str) -> LoginPlan {
    let Some(root) = sync_root(state).await else {
        let Some(root) = state.read().await.user_root().map(Path::to_path_buf) else {
            return LoginPlan::Skip;
        };
        return blocking(move || LoginPlan::Unsupported(settings::read_login_mode(&root)))
            .await
            .unwrap_or(LoginPlan::Skip);
    };
    let host = host.to_string();
    blocking(move || match settings::read_login_mode(&root) {
        LoginMode::Off => LoginPlan::Skip,
        LoginMode::Auto => LoginPlan::Embedded,
        LoginMode::Ask => match settings::site_choice(&root, &host) {
            Some(SiteLoginChoice::Embedded) => LoginPlan::Embedded,
            Some(SiteLoginChoice::SystemEdge) => LoginPlan::SystemEdge,
            Some(SiteLoginChoice::None) => LoginPlan::Skip,
            None => LoginPlan::Ask(settings::site_key(&host)),
        },
    })
    .await
    .unwrap_or(LoginPlan::Skip)
}

async fn import_edge(host: &str) -> Result<system_edge::EdgeImport, EdgeCookieError> {
    let owned = host.to_string();
    blocking(move || system_edge::import_for_host(&owned))
        .await
        .unwrap_or_else(|| Err(EdgeCookieError::Unreadable("import task failed".into())))
}

/// 打开 `url` 前按计划注入登录态；`ask` 模式下遇到没选过的站点返回询问信息（不注入），
/// 并记下目标 URL 供 [`apply_login_choice_shared`] 确定站点。
pub(super) async fn sync_cookies_to_agent(
    state: &SharedState,
    thread_id: &str,
    url: &str,
) -> AgentLogin {
    let Some(host) = cookies::host_of(url) else {
        return AgentLogin::default();
    };
    match plan_for(state, &host).await {
        LoginPlan::Skip => AgentLogin::default(),
        LoginPlan::Unsupported(mode) => {
            let last_used = state.read().await.last_used_browser_profile();
            AgentLogin {
                note: cookie_io::unsupported_backend_note(mode, last_used.as_deref()),
                ..AgentLogin::default()
            }
        }
        LoginPlan::Embedded => {
            let (records, note) = read_embedded(state, thread_id, url).await;
            let (summary, applied) =
                inject(state, thread_id, records, 0, INJECT_FROM_EMBEDDED).await;
            AgentLogin {
                prompt: None,
                note: note.or(summary),
                applied,
            }
        }
        LoginPlan::SystemEdge => match import_edge(&host).await {
            Ok(imported) => {
                let (note, applied) = inject(
                    state,
                    thread_id,
                    imported.cookies,
                    imported.skipped,
                    INJECT_FROM_SYSTEM_EDGE,
                )
                .await;
                AgentLogin {
                    prompt: None,
                    note,
                    applied,
                }
            }
            Err(e) => {
                tracing::warn!(target: "stabledge::agent_browser", thread = thread_id, error = %e, "import system Edge cookies failed");
                AgentLogin {
                    note: Some(notes::tagged(
                        notes::CODE_SYSTEM_EDGE_FAILED,
                        notes::NOTE_SYSTEM_EDGE_FAILED,
                    )),
                    ..AgentLogin::default()
                }
            }
        },
        LoginPlan::Ask(site) => {
            // 内嵌浏览器读取失败 / 来源不可用的提示原样带回；读到 0 条不出提示。
            let (records, read_note) = read_embedded(state, thread_id, url).await;
            let embedded = !records.is_empty();
            let probe_host = host.clone();
            let system_edge = blocking(move || system_edge::probe(&probe_host))
                .await
                .unwrap_or(EdgeAvailability::Unavailable);
            let ask = embedded || system_edge != EdgeAvailability::Unavailable;
            if ask {
                cookie_io::put_pending_choice(thread_id, url);
            }
            AgentLogin {
                prompt: ask.then_some(LoginChoicePrompt {
                    site,
                    embedded,
                    system_edge,
                }),
                note: read_note,
                applied: 0,
            }
        }
    }
}

/// 允许回写到内嵌浏览器的主机：`auto` 全部，`ask` 只限选了内嵌浏览器的站点。
async fn write_back_hosts(state: &SharedState, touched: Vec<String>) -> Vec<String> {
    let Some(root) = sync_root(state).await else {
        return Vec::new();
    };
    blocking(move || match settings::read_login_mode(&root) {
        LoginMode::Off => Vec::new(),
        LoginMode::Auto => touched,
        LoginMode::Ask => {
            let choices = settings::read_site_choices(&root);
            touched
                .into_iter()
                .filter(|h| choices.get(&settings::site_key(h)) == Some(&SiteLoginChoice::Embedded))
                .collect()
        }
    })
    .await
    .unwrap_or_default()
}

/// 把 agent 浏览器里**本会话触达过、且允许回写的站点**中、agent 本轮真正改过的 Cookie 写回
/// 用户内嵌浏览器（和注入快照比对，规则见 [`cookies::snapshot`]，编排见 [`writeback`]）：
/// 写回本 thread 上次读取用的同一个 Profile；没有快照（从没读成功过）时不写。
/// 返回回写条数；失败只记 warn（返回 0）。系统 Edge 永远不回写。
/// 对外入口是 [`super::external::sync_cookies_back`]（外部任务会话返回 0）。
pub(super) async fn write_back_cookies(state: &SharedState, thread_id: &str) -> usize {
    let touched = match state.read().await.session_for_thread(thread_id) {
        Some(s) => s.touched_hosts,
        None => return 0,
    };
    let hosts = write_back_hosts(state, touched).await;
    if hosts.is_empty() {
        return 0;
    }
    writeback::write_back_changed(state, thread_id, hosts).await
}

/// 用户在询问卡上做了选择：按弹卡时的目标 URL（不是此刻的活动标签）确定站点，
/// 记住并重新打开该 URL 生效；没有待答记录时退回活动标签的 URL。
///
/// 选「系统 Edge」但读不到（Edge 在运行 / 没有可用 Cookie）时**不记住**，下次打开该站点
/// 会再问；返回给 agent 的说明里写明原因。对外入口是 [`super::external::apply_login_choice`]。
pub(super) async fn apply_login_choice_shared(
    state: &SharedState,
    thread_id: &str,
    choice: SiteLoginChoice,
) -> Result<String, AgentBrowserError> {
    let current = state
        .read()
        .await
        .session_for_thread(thread_id)
        .map(|s| s.url().to_string())
        .ok_or_else(super::no_target)?;
    let url = cookie_io::take_pending_choice(thread_id).unwrap_or(current);
    if url.is_empty() {
        return Err(super::no_target());
    }
    let host = cookies::host_of(&url).ok_or_else(|| {
        AgentBrowserError::Validation("当前页面没有主机名，无需选择登录态".into())
    })?;
    // 先于后端能力判断：macOS 上「本机 Edge」入口要给出明确原因，而不是笼统的
    // 「后端不支持」或去读一个不存在的路径后静默失败（M3）。
    if choice == SiteLoginChoice::SystemEdge && !system_edge::supported_on_this_platform() {
        return Err(AgentBrowserError::Unsupported(
            EdgeCookieError::Unsupported.to_string(),
        ));
    }
    let root = sync_root(state).await.ok_or_else(|| {
        AgentBrowserError::Unsupported("当前 agent 浏览器后端不支持导入登录态".into())
    })?;
    let site = settings::site_key(&host);

    let note = match choice {
        SiteLoginChoice::None => format!("已记住：{site} 以未登录身份访问"),
        SiteLoginChoice::Embedded => format!("已记住：{site} 使用内置浏览器的登录态"),
        SiteLoginChoice::SystemEdge => match import_edge(&host).await {
            Ok(imported) if !imported.cookies.is_empty() => format!(
                "已记住：{site} 使用系统 Edge 的登录态（读到 {} 条 Cookie{}）",
                imported.cookies.len(),
                notes::edge_skipped(imported.skipped)
            ),
            Ok(imported) => {
                return Ok(format!(
                "系统 Edge 里没有 {site} 可用的登录态{}；未记住选择，可在 Edge 登录后重新打开页面",
                notes::edge_skipped(imported.skipped)
            ))
            }
            Err(e) => {
                return Ok(format!(
                    "{e}。未记住选择，关闭 Edge 后重新打开 {site} 会再次询问"
                ))
            }
        },
    };
    let record_root = root.clone();
    let record_host = host.clone();
    blocking(move || settings::write_site_choice(&record_root, &record_host, choice))
        .await
        .unwrap_or_else(|| Err("write task failed".into()))
        .map_err(AgentBrowserError::Internal)?;
    if choice == SiteLoginChoice::None {
        return Ok(note);
    }
    let reopened = super::open(state, thread_id, &url, false, false).await?;
    Ok(match reopened.notice {
        Some(notice) => format!("{note}，页面已重新加载\n注意：{notice}"),
        None => format!("{note}，页面已重新加载"),
    })
}

/// 切换登录态模式：回写 Cookie、关停全部 agent 浏览器进程、写设置，切到 `ask` / `off`
/// 时清掉共享 profile（`ask` 从干净状态开始逐站询问）。返回给调用方的说明文案。
pub async fn set_login_mode(
    state: &SharedState,
    mode: LoginMode,
) -> Result<String, AgentBrowserError> {
    let (backend, root) = {
        let guard = state.read().await;
        (guard.backend(), guard.user_root().map(Path::to_path_buf))
    };
    let root = root.ok_or_else(|| {
        AgentBrowserError::Internal("agent browser user root not bound".to_string())
    })?;
    let read_root = root.clone();
    let previous = blocking(move || settings::read_login_mode(&read_root))
        .await
        .unwrap_or(LoginMode::Auto);
    if previous.shares_profile() && previous != mode && backend.supports_cookie_sync() {
        let threads: Vec<String> = state.read().await.session_threads();
        for thread in threads {
            super::external::sync_cookies_back(state, &thread).await;
        }
    }
    backend.shutdown_all().await?;
    state.write().await.clear_sessions();
    let write_root = root.clone();
    blocking(move || settings::write_login_mode(&write_root, mode))
        .await
        .ok_or_else(|| AgentBrowserError::Internal("write task failed".into()))?
        .map_err(AgentBrowserError::Internal)?;
    if mode != LoginMode::Auto && previous != mode {
        let purge_root = root.clone();
        blocking(move || crate::agent_browser::profile::purge_shared_profile(&purge_root))
            .await
            .ok_or_else(|| AgentBrowserError::Internal("purge task failed".into()))?
            .map_err(|e| {
                AgentBrowserError::Internal(format!("purge shared profile failed: {e}"))
            })?;
    }
    Ok(match mode {
        LoginMode::Auto => "已切换为自动共享：agent 浏览器沿用内置浏览器的登录态".to_string(),
        LoginMode::Ask => "已切换为询问：agent 第一次打开每个站点时询问用哪个登录态".to_string(),
        LoginMode::Off => {
            "已关闭登录态共享：agent 浏览器改用独立身份，共享 profile 已清理".to_string()
        }
    })
}

/// 旧入口（agent 的 `set_login_sharing` 动作）：开 = `auto`，关 = `off`。
pub async fn set_login_sharing(
    state: &SharedState,
    enabled: bool,
) -> Result<String, AgentBrowserError> {
    set_login_mode(
        state,
        if enabled {
            LoginMode::Auto
        } else {
            LoginMode::Off
        },
    )
    .await
}
