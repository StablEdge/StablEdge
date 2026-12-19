//! 无界面 agent 轮次：供渠道（OA / IM）这类非 UI 触发方跑完一轮并取回文本。
//!
//! 与 [`super::stream::agent_send_message`] 共用同一条 sidecar SSE 契约，区别只在
//! 出口——不 emit `agent_stream`、不注册 abort slot（没有 UI 去点停止），而是把这条流
//! 攒成两份东西：给渠道对面的**最终文本**，和给桌面端的**完整过程**。
//!
//! # 两个出口，一条流
//!
//! 渠道那边发结论：把思考和工具输出推到 IM 里既吵又可能带项目细节。桌面端存全过程：同
//! 一条对话在侧栏里点开时，该看到和本机跑一轮一样的思考 / 工具卡片，否则只有一问一答，
//! 既不知道它做过什么，也没法复核。过程通过 `on_progress` 边跑边交给调用方落库
//! （见 [`headless_transcript`](super::headless_transcript)）。
//!
//! # 为什么强制无人值守
//!
//! 渠道对面是**远端的人**，本机没有人在看审批卡。若沿用会话档，一条 IM 消息就能触发
//! shell 或写盘审批，而审批永远等不到人点 → 要么挂死，要么被迫放行。因此 `unattended`
//! 恒为 true：一切卡点走自动裁决，不等人。
//!
//! 能做到哪一步则由**账号的权限档**决定（`channel::config::RemotePermission`，用户在接
//! 入时明确选择，缺省最小档只读）。档位由调用方传入而不是在此硬编码：这里没有"是哪个
//! 账号"这个信息，写死就等于所有账号同权。
//!
//! # 配额
//!
//! 渠道轮次同样是 agent turn，走与会话完全相同的 `begin_local_request`，否则渠道
//! 就成了绕开配额的后门。
//!
//! 一帧 SSE 怎么落进本轮过程在 [`headless_frames`](super::headless_frames)。
use std::future::Future;

use super::constants::{agent_codes, defaults, sidecar_routes};
use super::credentials::ensure_credentials_available;
use super::headless_frames::{consume_frame, FrameOutcome};
use super::headless_transcript::TurnTranscript;
use super::helpers::{sidecar_http_client, take_sse_frame};
use super::request::{require_real_model_key, PluginBindingRequest};
use crate::channel::config::RemotePermission;
use crate::commands::storage::channel_threads::TurnSegment;
use crate::plugin_worker::control::turns::TurnEndReason;
use crate::state::AppState;
use crate::thread_safety::plugin_guard::headless_safety;

/// 攒回复的上限：与 `channel::policy` 的出站 64 KiB 限制同阶，攒过头也发不出去。
const MAX_REPLY_CHARS: usize = 64 * 1024;

pub(crate) struct HeadlessTurn<'a> {
    pub thread_id: &'a str,
    /// 这一轮的流 id。由**调用方**给而不是在这里生成：轮次结束后要靠它从 `output` 表里挑出
    /// 这一轮登记的交付物（见 [`crate::channel::auto_deliver`]），生成在内部就取不回来了。
    pub stream_id: &'a str,
    pub message: &'a str,
    /// 系统生成的轮次（后台结论唤醒）：`message` 进 foot 而不是 body。
    pub system_origin: Option<super::request::SystemOrigin>,
    /// sidecar `HistoryItem` 列表；上下文只由调用方给，sidecar 不按 thread 查历史。
    pub history: Vec<serde_json::Value>,
    /// 这条对话的缓存阶段：压缩换过前缀就不再是 1（同图形版请求的 `cache_epoch`）。
    pub cache_epoch: u64,
    /// 这条对话明确选择的真实模型；缺失、空值或 `auto` 会拒绝本轮。
    pub model_key: Option<&'a str>,
    /// 这个渠道账号的权限档（sidecar `unattended_profile`）。
    pub permission: RemotePermission,
    /// 对方消息里的图片（已落盘，sidecar `ImageAttachment` 形状）：走视觉附件模型才真的看得见图，
    /// 只在正文里给路径的话它只能去猜，或者退化成"用读文件工具打开一个 png"。
    pub images: Vec<serde_json::Value>,
    /// 这一轮接入的插件，由调用方按权限档签发（见 [`super::activation`]）。
    pub plugin_bindings: Vec<PluginBindingRequest>,
}

/// 跑完一轮并返回 assistant 文本；错误串形如 `"<step>: <e>"`，由调用方决定如何回渠道。
///
/// `on_progress` 在过程长出新内容时被调用（新工具卡片立刻、文本按段），拿到的是**这一轮
/// 到此刻为止的全部 segment**；调用方按整轮覆盖写即可。失败时也会先给一次快照——跑了一半
/// 的过程比空白更有诊断价值。
pub(crate) async fn run_headless_turn<F, Fut>(
    state: &AppState,
    turn: HeadlessTurn<'_>,
    on_progress: F,
) -> Result<String, String>
where
    F: Fn(Vec<TurnSegment>) -> Fut,
    Fut: Future<Output = ()>,
{
    let model_key = require_real_model_key(turn.model_key)
        .map_err(|error| format!("{}: {}", error.code, error.message))?;
    let generation = {
        let slot = state.sidecar_generation.read().await;
        slot.ok_or_else(|| format!("{}: sidecar not ready", agent_codes::OP_FAILED))?
    };
    let quota_request_id = super::stream_quota::begin_turn_quota(state, None)
        .await
        .map_err(|error| format!("quota: {}", error.message))?;
    ensure_credentials_available(state)
        .await
        .map_err(|error| format!("ensure_credentials: {error}"))?;
    let safety_confirmation = headless_safety(turn.thread_id, &turn.plugin_bindings).await;
    // Q319：渠道轮次同样通知本轮调用过的插件 Worker；中途 `?` 早退时 Drop 按 error 兆底。
    let turn_end = super::turn_registry::headless_turn_end(state, &turn, safety_confirmation);
    let response = sidecar_http_client(generation, None)
        .post(sidecar_routes::AGENT_STREAM)
        .json(&serde_json::json!({
            "thread_id": turn.thread_id,
            "stream_id": turn.stream_id,
            "quota_request_id": quota_request_id,
            "content": turn.message,
            "system_origin": turn.system_origin,
            "history": turn.history,
            "cache_epoch": turn.cache_epoch.max(1),
            "model_key": model_key,
            "explicit_skills": [],
            "image_attachments": turn.images,
            "chat_mode": defaults::DEFAULT_CHAT_MODE,
            "harness": false,
            "mention_users": [],
            "plan_context": serde_json::Value::Null,
            "code_references": [],
            "office_references": [],
            "enable_thinking": true,
            "unattended": true,
            "unattended_profile": turn.permission.profile(),
            // 渠道回路在每轮之后认领后台子代理结论并唤醒下一轮（`channel::background_wake`），
            // sidecar 才允许这一轮把子代理放到后台。
            "host_background_wake": true,
            "task_builder": false,
            // 远端会话面。**只影响提示词**（sidecar 据此在上下文最前插一条场景说明：对面看不
            // 到磁盘、看不到中间过程、没人能替它点确认），工具面与桌面端完全一致。
            //
            // 这里不再给 `allowed_tools`：它是"显式白名单 > 权限档基线"里的白名单，进去的工具
            // 等于绕过档位。曾经用它放行 4 个远端专属工具，那些能力现在由用户敲 `!` 命令直接
            // 由宿主执行（见 `crate::channel::cli`），交付物由宿主自动送达，模型这边不需要任何
            // 额外放行——于是这一轮能做什么完全由账号的权限档决定，没有例外。
            "surface": "remote",
            "plugin_bindings": (!turn.plugin_bindings.is_empty()).then_some(&turn.plugin_bindings),
            "safety_confirmation": safety_confirmation,
        }))
        .send()
        .await
        .map_err(|error| format!("request: {error}"))?
        .error_for_status()
        .map_err(|error| format!("status: {error}"))?;

    // 断流时向 sidecar 查本条流的轮中送达账本，补上没收到的送达段（`headless_midround`）。
    let recover =
        move || super::stream_midround::fetch_ledger(state, turn.thread_id, turn.stream_id);
    let reply = collect_reply(response.bytes_stream(), on_progress, recover).await;
    turn_end.fire(if reply.is_ok() {
        TurnEndReason::Completed
    } else {
        TurnEndReason::Error
    });
    reply
}

/// `recover`：流在收尾帧之前断掉（读流出错 / EOF）时取回本条流的送达清单，只调一次。
async fn collect_reply<S, B, E, F, Fut, R, RFut>(
    stream: S,
    on_progress: F,
    recover: R,
) -> Result<String, String>
where
    S: futures_util::Stream<Item = Result<B, E>>,
    B: AsRef<[u8]>,
    E: std::fmt::Display,
    F: Fn(Vec<TurnSegment>) -> Fut,
    Fut: Future<Output = ()>,
    R: FnOnce() -> RFut,
    RFut: Future<Output = Vec<serde_json::Value>>,
{
    use futures_util::StreamExt;

    let mut stream = std::pin::pin!(stream);
    // 按字节缓冲：块边界会劈开多字节字符，逐块解码会把它变成 U+FFFD。
    let mut buffer: Vec<u8> = Vec::new();
    let mut transcript = TurnTranscript::default();
    let mut outcome = Ok(());
    let mut terminal = false;
    let mut aborted = false;
    'read: while let Some(chunk) = stream.next().await {
        let bytes = match chunk {
            Ok(bytes) => bytes,
            Err(error) => {
                outcome = Err(format!("stream: {error}"));
                break 'read;
            }
        };
        buffer.extend_from_slice(bytes.as_ref());
        // SSE 按空行分帧；末段可能是半帧，留在 buffer 里等下一个 chunk。
        while let Some(frame) = take_sse_frame(&mut buffer) {
            match consume_frame(&frame, &mut transcript) {
                FrameOutcome::Continue => {}
                FrameOutcome::Done => {
                    terminal = true;
                    break 'read;
                }
                FrameOutcome::Aborted => {
                    terminal = true;
                    aborted = true;
                    break 'read;
                }
                FrameOutcome::Failed(message) => {
                    terminal = true;
                    outcome = Err(format!("sidecar: {message}"));
                    break 'read;
                }
            }
        }
        // 落库放在读帧的间隙、且 await 住：让它跑在后台会与"整轮覆盖写"抢同一条对话，
        // 后到的旧快照能把新内容盖掉。写一次是几毫秒，慢不过模型出字。
        if transcript.should_flush() {
            on_progress(transcript.segments().to_vec()).await;
            transcript.mark_flushed();
        }
    }
    if !terminal {
        super::headless_midround::absorb_all(&mut transcript, &recover().await);
    }
    // 执行轮的方案卡定终态（同前端 `settlePlanExecution`）：与 TUI `run_turn` 同口径，
    // 正常收尾且没出错、没被中止才算成功；中止 / 出错 / 断流都回退待确认。
    let succeeded = terminal && outcome.is_ok() && !aborted;
    super::headless_plan::settle(&mut transcript, succeeded);
    // 收尾快照：最后一段文本通常没攒够阈值，不补这一次就永远缺一截。
    if !transcript.is_empty() {
        on_progress(transcript.segments().to_vec()).await;
    }
    outcome.map(|()| transcript.reply(MAX_REPLY_CHARS))
}

#[cfg(test)]
#[path = "headless_tests.rs"]
mod tests;
