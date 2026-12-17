//! 登录态共享的 Cookie 读写环节：从内嵌浏览器读取（来源见 [`cookies::source`]）、注入 agent
//! 浏览器、写回同一 Profile。只产出条数和域名的摘要，Cookie 值不进日志和工具结果。

use super::{backend_of, SharedState};
use crate::agent_browser::backend::OpenOutcome;
use crate::agent_browser::cookies::{self, cdp, notes, source, CookieRecord, CookieSource};
use crate::agent_browser::profile::DEFAULT_IDENTITY_ID;
use crate::agent_browser::settings::{self, LoginMode, SiteLoginChoice};
use crate::agent_browser::AgentBrowserError;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

/// 注入日志里的来源类型（不含 label、路径或域名）。
pub(super) const INJECT_FROM_EMBEDDED: &str = "embedded";
pub(super) const INJECT_FROM_SYSTEM_EDGE: &str = "system_edge";
/// 系统 Edge 读到 0 条时说明里的来源说法。
const SOURCE_SYSTEM_EDGE: &str = "本机系统 Edge 浏览器";

mod source_label;
#[cfg(test)]
mod tests;

use source_label::identity_name;
pub(super) use source_label::source_name;

/// `ask` 模式下等用户作答的目标 URL（thread → URL）：作答时按它确定要记住的站点，
/// 不受期间活动标签变化（新开标签、切标签）影响。
static PENDING_CHOICE: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Mutex::default);

pub(super) fn put_pending_choice(thread_id: &str, url: &str) {
    if let Ok(mut map) = PENDING_CHOICE.lock() {
        map.insert(thread_id.to_string(), url.to_string());
    }
}

pub(super) fn take_pending_choice(thread_id: &str) -> Option<String> {
    PENDING_CHOICE.lock().ok()?.remove(thread_id)
}

pub(super) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    tokio::task::spawn_blocking(f).await.ok()
}

/// `open` 前登录态处理的结果：询问信息与给模型的提示（不含 Cookie 值）。
#[derive(Debug, Default)]
pub(super) struct AgentLogin {
    pub prompt: Option<super::LoginChoicePrompt>,
    pub note: Option<String>,
    /// 本次成功注入的条数；后端重启进程后据此决定要不要重新注入。
    pub applied: usize,
}

/// 单测按 thread 预置「从内嵌浏览器读到的 Cookie」（单测没有 AppHandle，读不到真浏览器）。
#[cfg(test)]
pub(super) static TEST_EMBEDDED: LazyLock<Mutex<HashMap<String, Vec<CookieRecord>>>> =
    LazyLock::new(Mutex::default);

/// 单测按用户目录记「读过几次内嵌浏览器」（外部任务会话必须是 0）。
#[cfg(test)]
pub(super) static TEST_EMBEDDED_READS: LazyLock<Mutex<HashMap<std::path::PathBuf, usize>>> =
    LazyLock::new(Mutex::default);

/// 把登录态提示并入后端的 `notice`。
pub(super) fn merge_notice(notice: Option<String>, note: Option<String>) -> Option<String> {
    match (notice, note) {
        (Some(a), Some(b)) => Some(format!("{a}\n{b}")),
        (a, b) => a.or(b),
    }
}

/// 从内嵌浏览器读取目标站点的 Cookie（来源顺序与标签失败回退见 [`source`]）。来源不可用或
/// 读取失败时返回空和提示；读到 0 条也给一行说明，附来源身份（[`source_name`]）。只认标签的平台上
/// 「没有开着的标签」那句提示每个对话只带一次（[`cookies::tab_only::once_per_thread`]）。
pub(super) async fn read_embedded(
    state: &SharedState,
    thread_id: &str,
    url: &str,
) -> (Vec<CookieRecord>, Option<String>) {
    #[cfg(test)]
    {
        if let Some(root) = state.read().await.user_root() {
            *TEST_EMBEDDED_READS
                .lock()
                .unwrap()
                .entry(root.to_path_buf())
                .or_default() += 1;
        }
        let preset = TEST_EMBEDDED.lock().unwrap().get(thread_id).cloned();
        if let Some(records) = preset {
            cookies::snapshot::record(thread_id, &cookies::snapshot::test_source(), &records);
            return (records, None);
        }
    }
    let hints = state.read().await.cookie_source_hints();
    let user_root = state.read().await.user_root().map(Path::to_path_buf);
    let (owned, thread) = (url.to_string(), thread_id.to_string());
    let read = blocking(move || {
        let outcome = source::read_with_fallback(source::resolve(&hints), |src| {
            cookies::read_site_cookies(src, &owned)
        });
        if let Some(used) = outcome.used.as_ref() {
            source::remember(&thread, used);
            cookies::snapshot::record(&thread, used, &outcome.records);
        }
        let note = match outcome.note {
            None if outcome.records.is_empty() => {
                let name_of = |id: &str| identity_name(user_root.as_deref(), id);
                let from = source_name(outcome.used.as_ref(), name_of);
                Some(notes::not_imported(&notes::reason_none_read(&from)))
            }
            note => note,
        };
        (
            outcome.records,
            cookies::tab_only::once_per_thread(&thread, note),
        )
    });
    read.await.unwrap_or_else(|| {
        let note = notes::tagged(notes::CODE_SOURCE_FAILED, notes::NOTE_SOURCE_FAILED);
        (Vec::new(), Some(note))
    })
}

/// 登录态整体跳过时的 0 条说明：`off`，或 `ask` 下该站选过「不使用」；其余情况 `None`。
/// 后端不支持 Cookie 同步（回落内嵌 WebView2，本来就和默认身份共用 Profile）、没有用户目录或
/// URL 没有主机名时不说。由 [`super::external::sync_cookies_to_agent`] 在共享规则没给任何说明时调用。
pub(super) async fn skipped_note(state: &SharedState, url: &str) -> Option<String> {
    let root = {
        let guard = state.read().await;
        if !guard.backend().supports_cookie_sync() {
            return None;
        }
        guard.user_root().map(Path::to_path_buf)?
    };
    let host = cookies::host_of(url)?;
    blocking(move || skip_reason(&root, &host)).await.flatten()
}

/// 按登录模式与站点选择判定「整体跳过」的原因（须在阻塞线程调用）。
fn skip_reason(root: &Path, host: &str) -> Option<String> {
    match settings::read_login_mode(root) {
        LoginMode::Off => Some(notes::not_imported(notes::REASON_MODE_OFF)),
        LoginMode::Ask => {
            let declined = settings::site_choice(root, host) == Some(SiteLoginChoice::None);
            let reason = notes::reason_site_declined(&settings::site_key(host));
            declined.then(|| notes::not_imported(&reason))
        }
        LoginMode::Auto => None,
    }
}

/// 后端不支持 Cookie 同步（回落内嵌 WebView2）时是否要提示：回落标签本来就和默认身份共用
/// Profile，只有模式不是 `off`、且最近一次使用的标签属于自建身份时才带不过去。
pub(super) fn unsupported_backend_note(
    mode: LoginMode,
    last_used_profile: Option<&Path>,
) -> Option<String> {
    let identity = last_used_profile?.file_name()?.to_str()?;
    (mode != LoginMode::Off && identity != DEFAULT_IDENTITY_ID).then(|| {
        notes::tagged(
            notes::CODE_IDENTITY_NOT_SHARED,
            notes::NOTE_IDENTITY_NOT_SHARED,
        )
    })
}

/// 注入并返回不含值的摘要（条数 + 可注册域名）与成功条数。导入 0 条也给说明：读到了但写不进去、
/// 系统 Edge 读到 0 条；内嵌浏览器读到 0 条的说明由 [`read_embedded`] 给（带来源身份），这里不重复。
/// `from` 是来源类型（[`INJECT_FROM_EMBEDDED`] / [`INJECT_FROM_SYSTEM_EDGE`]）。
pub(super) async fn inject(
    state: &SharedState,
    thread_id: &str,
    records: Vec<CookieRecord>,
    edge_skipped: usize,
    from: &'static str,
) -> (Option<String>, usize) {
    let domains = cdp::site_domains(&records);
    let read = records.len();
    let report = if records.is_empty() {
        cdp::InjectReport::default()
    } else {
        let backend = backend_of(state).await;
        backend.set_cookies(thread_id, records).await.unwrap_or_else(|e| {
            tracing::warn!(target: "stabledge::agent_browser", thread = thread_id, error = %e, "import cookies into agent browser failed");
            cdp::InjectReport::default()
        })
    };
    if report.applied + report.failed > 0 {
        tracing::info!(target: "stabledge::agent_browser", thread = thread_id, applied = report.applied, failed = report.failed, edge_skipped, source = from, "cookies imported into agent browser");
    }
    let note = if report.applied + report.failed + edge_skipped > 0 {
        Some(notes::injected(
            report.applied,
            &domains,
            report.failed,
            edge_skipped,
        ))
    } else if read > 0 {
        Some(notes::not_imported(&notes::reason_inject_failed(read)))
    } else if from == INJECT_FROM_SYSTEM_EDGE {
        Some(notes::not_imported(&notes::reason_none_read(
            SOURCE_SYSTEM_EDGE,
        )))
    } else {
        None
    };
    (note, report.applied)
}

/// 在后端打开 `url`；后端为了反爬升级重启了进程（`session_restarted`，见
/// `edge::actions::escalate_to_window`）且本次注入成功过时，新进程里没有那些会话 Cookie，
/// 重新执行一次同步注入并在新标签里重新打开，让登录态生效。
pub(super) async fn open_then_reinject(
    state: &SharedState,
    thread_id: &str,
    url: &str,
    reuse: Option<String>,
    login: &AgentLogin,
) -> Result<OpenOutcome, AgentBrowserError> {
    let backend = backend_of(state).await;
    let mut outcome = backend.open(thread_id, url, reuse.as_deref()).await?;
    if outcome.session_restarted && login.applied > 0 {
        let reload = reinject_after_restart(state, thread_id, url, &outcome.tab_id).await;
        outcome.notice = merge_notice(outcome.notice, reload);
    }
    Ok(outcome)
}

/// 重新注入并重新打开；返回重新打开时后端给的附加说明。
async fn reinject_after_restart(
    state: &SharedState,
    thread_id: &str,
    url: &str,
    tab_id: &str,
) -> Option<String> {
    let login = super::external::sync_cookies_to_agent(state, thread_id, url).await;
    tracing::info!(target: "stabledge::agent_browser", thread = thread_id, applied = login.applied, "cookies re-imported after agent browser restart");
    if login.applied == 0 {
        return None;
    }
    match backend_of(state)
        .await
        .open(thread_id, url, Some(tab_id))
        .await
    {
        Ok(outcome) => outcome.notice,
        Err(e) => {
            tracing::warn!(target: "stabledge::agent_browser", thread = thread_id, error = %e, "reload after cookie re-import failed");
            None
        }
    }
}

/// 写回本 thread 上次读取用的同一个 Profile；没有记录时按当前规则重新选择，来源不可用
/// 时不写。返回写入条数，失败只记 warn。
pub(super) async fn write_embedded(
    state: &SharedState,
    thread_id: &str,
    records: Vec<CookieRecord>,
) -> usize {
    let hints = state.read().await.cookie_source_hints();
    let thread = thread_id.to_string();
    let written = blocking(move || {
        let src = source::recall(&thread).unwrap_or_else(|| source::resolve(&hints));
        if matches!(src, CookieSource::Unavailable { .. }) {
            return Ok((0, 0));
        }
        match (
            cookies::write_cookies(&src, records.clone()),
            src.fallback(),
        ) {
            // 标签已销毁或写入失败：写回同一身份的 Profile。
            (Err(_), Some(fallback)) => cookies::write_cookies(&fallback, records),
            (result, _) => result,
        }
    });
    match written.await {
        Some(Ok((n, failed))) => {
            tracing::debug!(target: "stabledge::agent_browser", thread = thread_id, count = n, failed, "cookies written back to embedded browser");
            n
        }
        Some(Err(e)) => {
            tracing::warn!(target: "stabledge::agent_browser", thread = thread_id, error = %e, "write cookies back to embedded browser failed");
            0
        }
        None => 0,
    }
}
