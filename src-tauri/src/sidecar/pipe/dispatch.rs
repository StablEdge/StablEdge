//! 读到的帧按 id 奇偶分流（见 [`super::conn`]）：自己发起的调用收回包和回包流，对端发起的调用收附件、
//! `cancel`；`credit` 加到对应窗口；`ping` 直接回 `pong`，其余通知交给会话层。

use std::sync::Arc;

use serde_json::Value;

use super::conn::{lock, CallEvent, SessionEvent, Shared, WINDOW};
use super::frame::Frame;
use super::incoming;
use super::wire::{Msg, PipeErr};
use crate::ipc::sidecar_pipe::methods;

/// 流里的一段：JSON `chunk`、二进制块、`end`。
pub(super) enum Piece {
    Chunk(Value),
    Binary(Vec<u8>),
    End,
}

pub(super) fn dispatch(shared: &Arc<Shared>, frame: Frame) -> Result<(), PipeErr> {
    let msg = match frame {
        Frame::Binary { id, seq, bytes } => return route(shared, id, seq, Piece::Binary(bytes)),
        Frame::Json(msg) => msg,
    };
    match msg {
        Msg::Res { id, ok, err } => {
            expect_owner(shared, id, true)?;
            if let Some(slot) = lock(&shared.calls).remove(&id) {
                slot.upload_credit.close();
                let result = err.map_or_else(|| Ok(ok.unwrap_or(Value::Null)), Err);
                let _ = slot.tx.send(CallEvent::Res(result));
            }
            Ok(())
        }
        Msg::Chunk { id, seq, data } => route(shared, id, seq, Piece::Chunk(data)),
        Msg::End { id, seq } => route(shared, id, seq, Piece::End),
        Msg::Credit { id, n } => credit(shared, id, n),
        Msg::Cancel { id } => {
            expect_owner(shared, id, false)?;
            incoming::cancel(shared, id);
            Ok(())
        }
        Msg::Req {
            id,
            method,
            params,
            meta,
            deadline_ms,
            blob,
        } => {
            expect_owner(shared, id, false)?;
            let request = incoming::Request {
                id,
                method,
                params,
                meta,
                deadline_ms,
                blob,
            };
            incoming::start(shared, request);
            Ok(())
        }
        Msg::Note { method, .. } if method == methods::PING => {
            shared.send_ctrl(&Msg::note(methods::PONG, Value::Null));
            Ok(())
        }
        other => {
            let _ = shared.events.send(SessionEvent::Msg(other));
            Ok(())
        }
    }
}

fn expect_owner(shared: &Shared, id: u64, mine: bool) -> Result<(), PipeErr> {
    if shared.is_mine(id) == mine {
        return Ok(());
    }
    Err(PipeErr::protocol(format!(
        "id {id} has the wrong parity for this frame"
    )))
}

pub(super) fn check_seq(id: u64, next: &mut u32, seq: u32) -> Result<(), PipeErr> {
    if seq != *next {
        return Err(PipeErr::protocol(format!(
            "stream {id}: expected seq {next}, got {seq}"
        )));
    }
    *next = next.wrapping_add(1);
    Ok(())
}

fn route(shared: &Arc<Shared>, id: u64, seq: u32, piece: Piece) -> Result<(), PipeErr> {
    if !shared.is_mine(id) {
        return incoming::route_blob(shared, id, seq, piece);
    }
    let mut calls = lock(&shared.calls);
    // 查不到：调用已取消或超时，在途的帧直接丢。
    let Some(slot) = calls.get_mut(&id) else {
        return Ok(());
    };
    check_seq(id, &mut slot.next_seq, seq)?;
    let event = match piece {
        Piece::Chunk(data) => CallEvent::Chunk(data),
        Piece::Binary(bytes) => CallEvent::Binary(bytes),
        Piece::End => {
            if let Some(slot) = calls.remove(&id) {
                slot.upload_credit.close();
                let _ = slot.tx.send(CallEvent::End);
            }
            return Ok(());
        }
    };
    let _ = slot.tx.send(event);
    Ok(())
}

fn credit(shared: &Shared, id: u64, n: u32) -> Result<(), PipeErr> {
    let window = if shared.is_mine(id) {
        lock(&shared.calls)
            .get(&id)
            .map(|slot| slot.upload_credit.clone())
    } else {
        lock(&shared.incoming)
            .get(&id)
            .map(|slot| slot.reply_credit.clone())
    };
    let Some(window) = window else {
        return Ok(());
    };
    // 诚实的对端只会还已消费的帧，窗口不可能超过初始值。
    if n == 0 || window.available_permits() + n as usize > WINDOW as usize {
        return Err(PipeErr::protocol(format!(
            "stream {id}: credit {n} overflows the window"
        )));
    }
    window.add_permits(n as usize);
    Ok(())
}
