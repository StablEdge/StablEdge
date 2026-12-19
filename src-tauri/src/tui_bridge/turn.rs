//! 跑一轮：和图形版点发送走同一个宿主命令 `agent_send_message`。
//!
//! 所以配额、凭据租约、安全确认、中断记录、插件签发都和图形版一模一样，终端这边只多做
//! 两件图形版前端在做的事：
//! - 把这一轮的帧转给发起它的连接（经宿主订阅 `agent_stream`，按 stream id 挑出来，见 [`super::host_feed`]）；
//! - 把这一轮落库：用户消息先写，助手的思考、工具卡片、回复边跑边整轮重写（与渠道轮次
//!   同一套 `ChannelThreads` 写法），图形版打开就是普通历史。
//!
//! 默认不是无人值守轮：审批卡、提问照常发出来，由终端里的人回答（审批 / 回答 / 中止在
//! [`super::turn_hitl`]）。命令行带 `unattended: true` 时按设置档代答（见 [`super::turn_unattended`]）。

use std::sync::Arc;

use serde_json::{json, Value};

use super::connection::Connection;
use super::host_feed::{drain_frames, next_frame};
use super::protocol::{codes, required_str, BridgeResult};
use super::text::{keys, localized};
use super::threads::{ensure_logged_in, notify_thread, validate_thread_id};
use super::turn_changes::{turn_changes, Baseline};
use super::turn_mode::{self, SendPlan};
use super::turn_sink::{error_frame_code, TurnEnd, TurnSink};
use super::turn_slot::TurnSlot;
use super::turn_task_graph::{self, TaskGraphTurn};
use super::turn_unattended as unattended;
use crate::commands::agent::headless_frames::{consume_event, FrameOutcome};
use crate::commands::agent::headless_plan;
use crate::commands::agent::headless_transcript::TurnTranscript;
use crate::commands::agent::request::SendMessageRequest;
use crate::commands::agent::stream::agent_send_message_inner;
use crate::commands::storage::channel_threads::ChannelThreads;
use crate::commands::storage::tui_threads;

/// 新对话标题、整轮落库与跨轮方案标记。
#[path = "turn_store.rs"]
mod store;
use store::{mark_other_turns, persist};
/// 发一轮前的公共准备（拆在 `turn_prepare.rs`，行数护栏）。
#[path = "turn_prepare.rs"]
mod prepare;
pub(super) use prepare::{prepare_turn, PreparedTurn};
/// 发一轮前等 sidecar 就绪（冷启动时有端口、还没过 `/health` 的那几秒）。
#[path = "turn_sidecar_ready.rs"]
mod sidecar_ready;

/// `turn.send`。`attachments`（GUI 壳协议 v1）与 `unattended`（命令行，1.9.0）先校验完，不过就什么都不写。
/// 无人值守轮的生效档回显在应答的 `unattended_profile` 里。
pub(super) async fn send(conn: &Arc<Connection>, params: &Value) -> BridgeResult {
    let images = super::turn_attachments::image_attachments(params)?;
    let profile = match unattended::parse(params)? {
        Some(wanted) => {
            let state = crate::host::app_state();
            ensure_logged_in(state).await?;
            Some(unattended::resolve(state, wanted).await)
        }
        None => None,
    };
    let mut reply = send_with(conn.clone(), params, false, move |request| {
        if !images.is_empty() {
            request.image_attachments = Some(images);
        }
        if let Some(profile) = profile {
            unattended::apply(request, profile);
        }
    })
    .await?;
    if let (Some(profile), Some(object)) = (profile, reply.as_object_mut()) {
        object.insert(
            unattended::PARAM_PROFILE.to_owned(),
            json!(profile.profile()),
        );
    }
    Ok(reply)
}

/// [`send`] 的本体，帧交给 `sink`。`skip_inbound` 为真时不写用户消息（模型失败续跑，同图形版
/// `resume: true`）；`extra` 在模式字段之后补请求字段（手机随行的技能、图片、插件，见 [`super::host_api`]）。
pub(super) async fn send_with(
    sink: Arc<dyn TurnSink>,
    params: &Value,
    skip_inbound: bool,
    extra: impl FnOnce(&mut SendMessageRequest) + Send,
) -> BridgeResult {
    let thread_id = validate_thread_id(required_str(params, "thread_id")?)?.to_owned();
    let text = params
        .get("text")
        .and_then(Value::as_str)
        .filter(|t| !t.trim().is_empty())
        .ok_or_else(|| localized(codes::BAD_REQUEST, keys::EMPTY_MESSAGE, &[]))?
        .to_owned();
    let state = crate::host::app_state();
    // 先查登录：没登录时不管模式对不对都先报 NOT_READY。
    ensure_logged_in(state).await?;
    // 写任何东西之前等 sidecar 能接请求：发流失败时用户消息已经落库，重发会多一条。
    sidecar_ready::wait_sidecar_ready(state).await;
    // 再定模式：正在专注就跳过模式校验；否则被拒的一轮不建对话、不写用户消息（见 `turn_mode.rs`）。
    let focusing = super::focus::is_active(&thread_id);
    // 办公室对话（绑了团队）按团队模式发，模式与成员在这里同步校验（见 `team::office_turn`，
    // 经登记点 `account_gate`；StablEdge Me 没有办公室）。
    let office = if focusing {
        None
    } else {
        super::account_gate::office_turn(state, &thread_id, params).await?
    };
    let signature = if focusing || office.is_some() {
        None
    } else {
        tui_threads::mode_signature(state, &thread_id).await?
    };
    let (plan, office_model) = match office {
        Some((options, model)) => (SendPlan::Mode(options), model),
        None => (
            SendPlan::decide(focusing, params, signature.as_deref())?,
            None,
        ),
    };
    let PreparedTurn {
        mut request,
        before,
        model,
        effort,
        slot,
        ..
    } = prepare_turn(
        &thread_id,
        &text,
        if skip_inbound {
            Some("")
        } else {
            plan.inbound(&text)
        },
        super::protocol::optional_str(params, "model").or(office_model.as_deref()),
        super::protocol::optional_str(params, "effort"),
        None,
    )
    .await?;
    // 用户自己发了一句：宿主投递环在这条对话上的连续开轮计数清零。
    crate::host::delivery::note_user_turn(&thread_id);
    plan.apply(&mut request);
    // 专注中用户自己发的一句也带上 focus head（模式签名 `agent:focus`）。
    super::focus::apply_manual_focus(&thread_id, &mut request);
    extra(&mut request);
    if request.task_builder == Some(true) {
        request.task_builder_context =
            Some(turn_task_graph::builder_context(&thread_id, &model).await);
    }
    let stream_id = request.stream_id.clone();
    sink.owned(&stream_id);
    notify_thread(&thread_id, true);
    crate::runtime::spawn_background(async move {
        run_turn(sink, request, before, slot).await;
    });
    Ok(turn_mode::reply(
        &stream_id, &thread_id, &model, effort, &plan,
    ))
}

/// 跑一轮：帧与收尾交给 `sink`（终端连接、桥外调用方或投递轮的观看者），跑完回 [`TurnEnd`]。
pub(super) async fn run_turn(
    sink: Arc<dyn TurnSink>,
    request: SendMessageRequest,
    before: Baseline,
    slot: TurnSlot,
) -> TurnEnd {
    let stream_id = request.stream_id.clone();
    let thread_id = request.thread_id.clone();
    // 先订阅再发送：这一轮的帧一条不漏。
    let mut frames = crate::host::subscribe(crate::ipc::constants::events::AGENT_STREAM);
    // 任务档的改图帧在桥里执行（图形版在前端），见 `turn_task_graph`。
    let mut graph = TaskGraphTurn::start(&request);
    let mut send = crate::runtime::spawn_background(async move {
        let mut request = request;
        agent_send_message_inner(crate::host::app_state(), &mut request).await
    });

    let state = crate::host::app_state();
    let threads = ChannelThreads::from(state);
    let mut transcript = TurnTranscript::default();
    let mut stream_error: Option<String> = None;
    let mut stream_code: Option<String> = None;
    let mut aborted = false;
    let mut absorb = |frame: Value, transcript: &mut TurnTranscript| {
        if let FrameOutcome::Failed(message) = consume_event(&frame, transcript) {
            stream_error = Some(message);
        }
        if let Some(code) = error_frame_code(&frame) {
            stream_code = Some(code.to_owned());
        }
        aborted |= headless_plan::aborted_done(&frame);
        sink.observe(&stream_id, &thread_id, &frame);
        // 进程级登记处（手机确认转发卡时在这里找卡，见 `confirm_cards::shared`）。
        crate::confirm_cards::shared::observe_frame(&stream_id, &thread_id, &frame);
        sink.frame(frame);
    };
    // 命令返回即本轮结束；之后只把订阅里剩下的帧收干净，不再等新帧。
    let outcome = loop {
        tokio::select! {
            frame = next_frame(&mut frames, &stream_id, &thread_id) => match frame {
                Some(frame) => {
                    if graph.intercept(&frame) {
                        continue;
                    }
                    absorb(frame, &mut transcript);
                    if transcript.should_flush() {
                        persist(&threads, &thread_id, &stream_id, &transcript).await;
                        transcript.mark_flushed();
                    }
                }
                None => break (&mut send).await,
            },
            draft = graph.next_update() => {
                turn_task_graph::apply(&mut transcript, draft);
                persist(&threads, &thread_id, &stream_id, &transcript).await;
                transcript.mark_flushed();
            }
            result = &mut send => break result,
        }
    };
    for frame in drain_frames(&mut frames, &stream_id, &thread_id) {
        if !graph.intercept(&frame) {
            absorb(frame, &mut transcript);
        }
    }
    drop(frames);
    graph.finish(&mut transcript).await;
    let (command_code, command_error) = match outcome {
        Ok(Ok(())) => (None, None),
        Ok(Err(error)) => (
            Some(error.code.to_string()),
            Some(format!("{}: {}", error.code, error.message)),
        ),
        Err(error) => (None, Some(error.to_string())),
    };
    // 方案收尾与图形版同口径：正常结束写 `handed_off`，中止 / 出错回退待确认。
    let succeeded = command_error.is_none() && stream_error.is_none() && !aborted;
    headless_plan::settle(&mut transcript, succeeded);
    if !transcript.is_empty() {
        persist(&threads, &thread_id, &stream_id, &transcript).await;
    }
    mark_other_turns(state, &thread_id, &stream_id, &transcript, succeeded).await;
    notify_thread(&thread_id, false);
    let changed = turn_changes(&state.user_root(), &thread_id, &before);
    sink.released(&stream_id);
    crate::confirm_cards::shared::forget_stream(&stream_id);
    // 先放占位再推 `turn_end`：客户端收到就会发排队的下一句，不能撞上自己还没放的位。
    drop(slot);
    let error = command_error.or(stream_error);
    let end = TurnEnd::new(command_code, error, stream_code, aborted, &transcript);
    // `outcome` / `code`（1.9.0 起，能力 `turn.outcome`）让无界面调用方不用解析 `error` 文字。
    sink.ended(json!({
        "stream_id": stream_id,
        "thread_id": thread_id,
        "error": end.error,
        "outcome": end.outcome(),
        "code": end.code(),
        "changed": changed,
    }));
    end
}

#[cfg(test)]
#[path = "turn_tests.rs"]
mod tests;
