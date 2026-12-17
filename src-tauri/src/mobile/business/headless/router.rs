//! 入站分发（mobileBridge.ts `handleInbound` + bridgeRoutes.ts `handleMore`）：按帧类型交给各模块，
//! 处理完回执给发来的那台手机。宿主没有的能力（侧栏分组、移入分组）在进到这里之前
//! 已由 `refusal.rs` 回 `unsupported`。
use serde_json::{json, Value};

use super::super::super::events::MobileInboundPayload;
use super::super::view::{self, Outgoing};
use super::ack::{self, code, fail, ok, Ack};
use super::{
    capability, edit, fork, inputs, kb, kb_download, manage, needs, preview, project_manage,
    resume, send,
};

/// 只读的请求：处理完不必马上再投影一次（其余同 TS `withFlush`）。
const READ_ONLY: &[&str] = &[
    "models.list",
    "capabilities.list",
    "message.thinking",
    "attachment.preview",
    "artifact.list",
];

pub(super) async fn handle(payload: MobileInboundPayload) {
    let MobileInboundPayload {
        device_id,
        frame_id,
        kind,
        body,
    } = payload;
    let body = if body.is_object() { body } else { json!({}) };
    let ack = route(&device_id, &kind, &body).await;
    ack::reply(&device_id, &frame_id, &kind, ack);
    if forces_flush(&kind) {
        super::core().await.dirty = true;
        super::kick();
    }
}

async fn route(device_id: &str, kind: &str, body: &Value) -> Ack {
    match kind {
        "sync" => sync(device_id).await,
        "conversation.open" => open(device_id, body).await,
        "conversation.close" => close(device_id, body).await,
        "message.send" => send::message(body).await,
        "turn.stop" => send::stop(body).await,
        "queue.insert" | "queue.edit" | "queue.remove" => send::queue(kind, body).await,
        "conversation.resume" => resume::resume(body).await,
        "conversation.abandon" => resume::abandon(body).await,
        "need.resolve" => needs::resolve(body).await,
        "models.list" => manage::models(body).await,
        "capabilities.list" => capability::list(body).await,
        "plugin.toggle" => capability::toggle(body).await,
        "message.thinking" => preview::thinking(body).await,
        "attachment.preview" => preview::attachment(body).await,
        "artifact.list" => manage::artifacts(body).await,
        "card_timeout.set" => manage::card_timeout(body).await,
        "conversation.rename" | "conversation.pin" | "conversation.delete" => {
            manage::conversation(kind, body).await
        }
        "project.pin" | "project.rename" => manage::project(kind, body).await,
        "conversation.fork" => fork::from_reply(body).await,
        "conversation.fork_worktree" => fork::whole(body, true).await,
        "message.edit" => edit::edit(body).await,
        "project.delete" => project_manage::delete(body).await,
        "project.convert_candidates" => project_manage::candidates(body).await,
        "project.convert_coordination" => project_manage::convert(body).await,
        _ if kb::is_kb(kind) => kb::handle(kind, body).await,
        _ if kb_download::is_download(kind) => kb_download::handle(device_id, kind, body).await,
        _ => fail(code::BAD_REQUEST, "unsupported"),
    }
}

/// 改了对话状态的请求处理完马上再投影一次（TS `withFlush`）。知识库与云盘下载在图形版也不走
/// `withFlush`（bridgeRoutes.ts `handleMore`）。
fn forces_flush(kind: &str) -> bool {
    !(READ_ONLY.contains(&kind) || kb::is_kb(kind) || kb_download::is_download(kind))
}

/// mobileBridge.ts `sendSnapshot`：先把积压的增量推给所有人，再以当前视图为基线给这一台发全量。
/// 刚上线的设备投影时已经各得一份快照，不再重发。
async fn sync(device_id: &str) -> Ack {
    let mut core = super::core().await;
    let known = core.online.iter().any(|id| id == device_id);
    let input = inputs::build(&mut core).await;
    let mut out = view::project(&mut core.bridge, &input);
    if known || !input.online.iter().any(|id| id == device_id) {
        let frame = view::snapshot(&mut core.bridge, &input);
        out.push(Outgoing {
            device: Some(device_id.to_owned()),
            frame,
        });
    }
    drop(core);
    ack::send(out);
    ok()
}

/// mobileBridge.ts `handleOpen`：记下这台在看哪条，回给它整窗消息并开始跟踪。带 `paged: true`（§6.26）的
/// 不回整窗，手机自己取目录与正文，之后收 `conversation.turn`。
async fn open(device_id: &str, body: &Value) -> Ack {
    let thread_id = ack::str_of(body, "conversation_id");
    let mut core = super::core().await;
    if inputs::thread(&mut core, thread_id).await.is_none() {
        return fail(code::NOT_FOUND, "");
    }
    core.viewing
        .insert(device_id.to_owned(), thread_id.to_owned());
    core.open(thread_id);
    if body.get("paged") == Some(&Value::Bool(true)) {
        core.paged.open(device_id, thread_id);
        view::watch(&mut core.bridge, thread_id);
        return ok();
    }
    core.paged.close(device_id, Some(thread_id));
    let input = inputs::build(&mut core).await;
    let Some(frame) = view::conversation_messages(&mut core.bridge, &input, thread_id) else {
        return fail(code::NOT_FOUND, "");
    };
    drop(core);
    ack::send(vec![Outgoing {
        device: Some(device_id.to_owned()),
        frame,
    }]);
    ok()
}

/// mobileBridge.ts `clearViewing`：只清这台正在看的那条。
async fn close(device_id: &str, body: &Value) -> Ack {
    let thread_id = ack::str_of(body, "conversation_id");
    let mut core = super::core().await;
    if core
        .viewing
        .get(device_id)
        .is_some_and(|id| id == thread_id)
    {
        core.viewing.remove(device_id);
    }
    core.paged.close(device_id, Some(thread_id));
    ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_only_requests_do_not_force_a_projection() {
        assert!(READ_ONLY.contains(&"models.list"));
        assert!(!READ_ONLY.contains(&"message.send"));
        assert!(!READ_ONLY.contains(&"conversation.close"));
    }

    #[test]
    fn kb_and_cloud_downloads_skip_the_flush_like_the_window() {
        for kind in [
            "kb.list",
            "kb.folder.create",
            "file.download.chunk",
            "models.list",
        ] {
            assert!(!forces_flush(kind), "{kind}");
        }
        for kind in [
            "message.edit",
            "project.delete",
            "project.convert_coordination",
        ] {
            assert!(forces_flush(kind), "{kind}");
        }
    }
}
