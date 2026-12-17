//! 一次投影的输入（`view::BridgeInput`）：图形版前端从 chatStore 等 store 现读，宿主从库、
//! 流注册表、在跑的轮次（[`super::live`]）与读缓存（[`super::caches`]）拼出来。
//!
//! 对话全量进 `threads`（项目条数、`conversation.removed` 都按全部对话算），但只给投影会带上的
//! 那些读尾部段：最近更新的 50 条、置顶、在跑、有叠加内容、排着队，以及手机打开过的（读更长）。
use std::collections::HashSet;

use serde_json::Value;

use super::super::super::service::SERVICE;
use super::super::view::provider::segment_hints;
use super::super::view::{BridgeInput, ErrorNotice, Texts, ThreadInput, ThreadMeta};
use super::{extras, live, Core};
use crate::commands::storage::ThreadInfo;
use crate::tui_bridge::host_api;

/// 只算摘要的对话读多少段；手机打开着 / 跟踪着的对话读多少段（消息窗口另有条数与字节预算）。
const SUMMARY_TAIL: usize = 120;
const WINDOW_TAIL: usize = 600;
/// 与投影 `SNAPSHOT_CONVERSATION_LIMIT` 一致：最近更新的这么多条一定会被带上。
const PICK_LIMIT: usize = 50;
/// 终端 Complex 模式名（`tui_bridge::mode::names::AGENT_COMPLEX`）。
const MODE_COMPLEX: &str = "agent_complex";

/// 流注册表此刻在跑的流与对话。
pub(super) struct Running {
    pub(super) streams: HashSet<String>,
    pub(super) threads: HashSet<String>,
}

pub(super) async fn running() -> Running {
    let state = crate::host::app_state();
    let active = state.stream_abort.read().await.active_streams();
    Running {
        streams: active.iter().map(|view| view.stream_id.clone()).collect(),
        threads: active.into_iter().map(|view| view.thread_id).collect(),
    }
}

/// 这条对话此刻在注册表里的流（停止 / 插入时逐条中止）。
pub(super) async fn streams_of(thread_id: &str) -> Vec<String> {
    let state = crate::host::app_state();
    let active = state.stream_abort.read().await.active_streams();
    active
        .into_iter()
        .filter(|view| view.thread_id == thread_id)
        .map(|view| view.stream_id)
        .collect()
}

/// 这条对话此刻在跑（流注册表里有，或在跑的轮次还没收尾）。
pub(super) async fn busy(thread_id: &str) -> bool {
    running().await.threads.contains(thread_id) || live::lock().running(thread_id)
}

/// 找一条（未归档的）对话（bridgeView.ts `findThread`）；列表缓存里没有时重读一次，免得刚建的
/// 对话在缓存过期前找不到。
pub(super) async fn thread(core: &mut Core, thread_id: &str) -> Option<ThreadInfo> {
    if thread_id.is_empty() {
        return None;
    }
    let pick = |rows: Vec<ThreadInfo>| rows.into_iter().find(|row| row.id == thread_id);
    if let Some(found) = pick(core.caches.threads().await) {
        return Some(found);
    }
    core.caches.invalidate(Some(thread_id));
    pick(core.caches.threads().await)
}

/// 手机打开着的这条对话的段：库里的尾部叠上在跑的这一轮（思考全文、图片预览按它找）。
pub(super) async fn window(core: &mut Core, info: &ThreadInfo) -> Vec<serde_json::Value> {
    let tail = core.caches.tail(info, WINDOW_TAIL).await;
    live::lock().overlay(&info.id, tail)
}

/// 在线设备按上线顺序：离线的去掉，新来的接在后面。
fn refresh_online(online: &mut Vec<String>, now: Vec<String>) {
    online.retain(|id| now.contains(id));
    for id in now {
        if !online.contains(&id) {
            online.push(id);
        }
    }
}

fn meta_of(info: &ThreadInfo) -> ThreadMeta {
    ThreadMeta {
        id: info.id.clone(),
        title: info.title.clone(),
        updated_at: info.updated_at,
        is_pinned: info.is_pinned,
        workspace_uuid: info.workspace_uuid.clone(),
    }
}

pub(super) async fn build(core: &mut Core) -> BridgeInput {
    refresh_online(&mut core.online, SERVICE.online_ids());
    let rows = core.caches.threads().await;
    let running = running().await;
    let overlaid = {
        let mut live = live::lock();
        live.sweep(&running.streams);
        live.threads()
    };
    let wide: HashSet<String> = core
        .opened
        .iter()
        .chain(core.viewing.values())
        .cloned()
        .collect();
    core.caches.refresh_card_timeouts(false).await;
    let projects = core.caches.projects().await;
    let thread_folders = core.caches.thread_folders().clone();
    let (decision_items, workspace_root) = host_env().await;
    let locale = crate::notify::ui_locale().to_owned();
    let env = HintEnv {
        texts: Texts::for_locale(&locale),
        root: workspace_root.as_deref(),
    };
    let mut threads = Vec::with_capacity(rows.len());
    for (index, info) in rows.iter().enumerate() {
        let streaming = running.threads.contains(&info.id) || live::lock().running(&info.id);
        let mut input = ThreadInput {
            meta: meta_of(info),
            streaming,
            folder_id: thread_folders.get(&info.id).cloned(),
            ..ThreadInput::default()
        };
        let picked = index < PICK_LIMIT
            || info.is_pinned
            || streaming
            || overlaid.contains(&info.id)
            || wide.contains(&info.id)
            || core.queue.has(&info.id);
        if picked {
            fill(core, info, &mut input, wide.contains(&info.id), &env).await;
        }
        threads.push(input);
    }
    let online: HashSet<&String> = core.online.iter().collect();
    core.viewing.retain(|device, _| online.contains(device));
    BridgeInput {
        now: chrono::Utc::now().timestamp_millis(),
        online: core.online.clone(),
        threads,
        needs: Vec::new(),
        decision_items,
        locale: Some(locale),
        workspace_root,
        answered_decisions: Vec::new(),
        viewing: core.viewing.clone(),
        projects,
        card_timeouts: core.caches.card_timeouts.clone(),
        attachment_sizes: core.sizes.clone(),
        segments_unchanged: Vec::new(),
    }
}

/// 待答表原始项（算 `d:` 项）与当前项目根：图形版前端从 store 现读，这里读 `user.db`
/// （同 `host::attention_decisions` 与下载目录的取法）。宿主没装好或读库失败按空，下次投影再读。
async fn host_env() -> (Vec<Value>, Option<String>) {
    let read = crate::runtime::spawn_blocking(|| {
        let Some(state) = crate::host::try_app_state() else {
            return (Vec::new(), None);
        };
        let user_root = state.user_root();
        let items = crate::storage::db::open_user_db(&user_root)
            .ok()
            .and_then(|conn| crate::thread_question::pending::pending_all(&conn).ok())
            .map(|all| {
                all.items
                    .iter()
                    .filter_map(|item| serde_json::to_value(item).ok())
                    .collect()
            })
            .unwrap_or_default();
        let root = crate::storage::workspace_runtime::WorkspaceRuntime::load(&user_root)
            .ok()
            .and_then(|runtime| runtime.workspace_root())
            .map(|path| path.to_string_lossy().into_owned());
        (items, root)
    });
    read.await.unwrap_or_default()
}

/// 算呈现提示要的宿主环境：界面语言的文案与当前项目根（搜索摘要显示相对路径）。
struct HintEnv<'a> {
    texts: Texts,
    root: Option<&'a str>,
}

async fn fill(
    core: &mut Core,
    info: &ThreadInfo,
    input: &mut ThreadInput,
    wide: bool,
    env: &HintEnv<'_>,
) {
    let limit = if wide { WINDOW_TAIL } else { SUMMARY_TAIL };
    let tail = core.caches.tail(info, limit).await;
    let failed = {
        let live = live::lock();
        input.segments = live.overlay(&info.id, tail);
        live.failed(&info.id)
    };
    // 段的呈现提示（审批详情、工具标题、系统提示等桌面文案）在宿主侧算好；规则与投影现算同一套，
    // mobile_fixtures 守住带不带提示帧都相同。
    input.hints = segment_hints(input, env.texts, env.root);
    input.error_notice = failed.then_some(ErrorNotice { can_retry: true });
    input.queue = core.queue.items(&info.id);
    let tui = host_api::mode_from(&info.id, info.mode_signature.as_deref());
    input.setting = core.caches.setting(info, extras::mobile_mode(tui)).await;
    input.safety = extras::safety_of(&info.id);
    if tui == Some(MODE_COMPLEX) && !input.streaming {
        input.harness = core.caches.harness(info).await;
    }
    if wide {
        input.artifacts = core.caches.artifacts(info).await;
    }
}

/// 这一份输入里是否有对话在跑（在跑时每 200ms 出一次增量）。
pub(super) fn any_streaming(input: &BridgeInput) -> bool {
    input.threads.iter().any(|thread| thread.streaming)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn online_keeps_arrival_order() {
        let mut online = vec!["b".to_owned(), "a".to_owned()];
        refresh_online(&mut online, vec!["a".into(), "c".into(), "b".into()]);
        assert_eq!(online, vec!["b", "a", "c"]);
        refresh_online(&mut online, vec!["c".into()]);
        assert_eq!(online, vec!["c"]);
    }
}
