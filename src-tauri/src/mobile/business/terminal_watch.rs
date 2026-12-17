//! 手机终端的进度流订阅（§6.24 §3.2、§4）：`terminal.watch` 起一个推送任务，按节流、分片、
//! 积压跳跃把新输出用 `terminal.output` 推给发起订阅的那条连接。
//!
//! - 每台设备最多一个订阅；新的 `terminal.watch` 替换旧的（代号换新，旧任务下一拍自己退出）；
//! - 订阅在以下情况结束：`terminal.unwatch`、连接断开或换了一条（按连接编号核对）、终端结束
//!   （推完最后一帧）、10 分钟没续订；
//! - 推送任务每拍最多阻塞 [`READ_CHUNK_WAIT_MAX_MS`]，所以断开、替换、到期最多晚一拍生效，
//!   不用另挂连接关闭回调。
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::json;

use super::super::protocol::{types, Frame};
use super::super::service::SERVICE;
use super::headless::ack::{code, Ack, Fail};
use super::terminal::{status_value, Target};
use crate::state::AppState;
use crate::terminal::constants::READ_CHUNK_WAIT_MAX_MS;

/// 同一订阅两帧至少相隔这么久，期间新到的输出合成一帧。
const THROTTLE: Duration = Duration::from_millis(250);
/// 每帧最多这么多原始字节（base64 后约 21.4 KiB，小于 64 KiB 帧上限）。
pub(super) const FRAME_DATA_MAX: usize = 16 * 1024;
/// 积压超过这么多就跳到最新的 [`FRAME_DATA_MAX`]，带 `truncated: true`。
pub(super) const BACKLOG_JUMP: u64 = 64 * 1024;
/// 这么久没续订就停推（手机在详情页每 3 分钟续一次）。
pub(super) const WATCH_TTL: Duration = Duration::from_secs(10 * 60);

/// 一台设备当前的订阅。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Sub {
    pub generation: u64,
    pub conn: u64,
    pub expires: Instant,
}

/// 订阅表：设备 → 订阅。纯数据，时间与在线连接由调用方传入，便于单测。
#[derive(Debug, Default)]
pub(super) struct Subs {
    by_device: HashMap<String, Sub>,
}

impl Subs {
    /// 登记（或替换）一台设备的订阅，返回新代号。
    pub(super) fn replace(&mut self, device: &str, generation: u64, conn: u64, now: Instant) {
        let sub = Sub {
            generation,
            conn,
            expires: now + WATCH_TTL,
        };
        self.by_device.insert(device.to_owned(), sub);
    }

    pub(super) fn stop(&mut self, device: &str) {
        self.by_device.remove(device);
    }

    /// 终端结束、最后一帧已推：只清自己这个代号，不碰之后换上的新订阅。
    pub(super) fn finish(&mut self, device: &str, generation: u64) {
        if self
            .by_device
            .get(device)
            .is_some_and(|sub| sub.generation == generation)
        {
            self.by_device.remove(device);
        }
    }

    /// 这个代号的订阅还该推：没被替换、没到期、那条连接还在。不该推了就顺手清掉（只清自己的代号）。
    pub(super) fn alive(
        &mut self,
        device: &str,
        generation: u64,
        online_conn: Option<u64>,
        now: Instant,
    ) -> bool {
        let Some(sub) = self.by_device.get(device).copied() else {
            return false;
        };
        if sub.generation != generation {
            return false;
        }
        let alive = sub.expires > now && online_conn == Some(sub.conn);
        if !alive {
            self.by_device.remove(device);
        }
        alive
    }
}

static SUBS: LazyLock<Mutex<Subs>> = LazyLock::new(|| Mutex::new(Subs::default()));
static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

fn subs() -> std::sync::MutexGuard<'static, Subs> {
    SUBS.lock().unwrap_or_else(|error| error.into_inner())
}

fn online_conn(device: &str) -> Option<u64> {
    SERVICE
        .online_conns()
        .into_iter()
        .find_map(|(id, conn)| (id == device).then_some(conn))
}

fn alive(device: &str, generation: u64) -> bool {
    let conn = online_conn(device);
    subs().alive(device, generation, conn, Instant::now())
}

/// `terminal.unwatch`：没有订阅也回 ok。
pub(super) fn stop(device: &str) {
    subs().stop(device);
}

/// `terminal.watch`：回执当前状态与订阅起点，之后从起点推。
pub(super) async fn start(
    state: &'static AppState,
    device: &str,
    target: Target,
    from: Option<u64>,
) -> Ack {
    let head = state
        .terminal
        .read_chunk(&target.terminal_id, u64::MAX)
        .await
        .map_err(|_| Fail::new(code::NOT_FOUND, "terminal is closed"))?;
    let conn = online_conn(device)
        .ok_or_else(|| Fail::new(code::DESKTOP_UNAVAILABLE, "device is not connected"))?;
    let cursor = from.unwrap_or(head.cursor).min(head.cursor);
    let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
    subs().replace(device, generation, conn, Instant::now());
    let device = device.to_owned();
    crate::runtime::spawn_background(pump(state, device, generation, target, cursor));
    Ok(json!({
        "status": status_value(head.status),
        "exit_code": head.exit_code,
        "cursor": cursor,
    }))
}

/// 下一帧从哪里读：积压超过 [`BACKLOG_JUMP`] 就跳到最新的 [`FRAME_DATA_MAX`]（第二项为真）。
pub(super) fn plan_from(cursor: u64, end: u64) -> (u64, bool) {
    if end.saturating_sub(cursor) > BACKLOG_JUMP {
        (end - FRAME_DATA_MAX as u64, true)
    } else {
        (cursor, false)
    }
}

/// 推送循环：等新输出 → 节流 → 把积压按帧推完；终端结束推完最后一帧就退出。
async fn pump(
    state: &'static AppState,
    device: String,
    generation: u64,
    target: Target,
    from: u64,
) {
    let terminal = &state.terminal;
    let id = target.terminal_id.as_str();
    let mut cursor = from;
    let mut last_push: Option<Instant> = None;
    while alive(&device, generation) {
        let Ok(woke) = terminal
            .wait_chunk(id, cursor, READ_CHUNK_WAIT_MAX_MS)
            .await
        else {
            break;
        };
        if woke.data_base64.is_empty() && !woke.status.is_terminal() {
            continue;
        }
        if let Some(at) = last_push {
            let wait = THROTTLE.saturating_sub(at.elapsed());
            if !wait.is_zero() {
                tokio::time::sleep(wait).await;
            }
        }
        match drain(state, &device, generation, &target, &mut cursor).await {
            Drained::More => last_push = Some(Instant::now()),
            Drained::Idle => {}
            Drained::Finished | Drained::Stopped => break,
        }
    }
    tracing::debug!(generation, "mobile terminal watch ended");
}

enum Drained {
    /// 推过帧，终端还在跑。
    More,
    /// 没有新输出可推。
    Idle,
    /// 终端已结束，最后一帧已推。
    Finished,
    /// 订阅失效或终端已清理。
    Stopped,
}

/// 把积压按 [`FRAME_DATA_MAX`] 一帧连续推完（积压过多先跳到最新）。
async fn drain(
    state: &'static AppState,
    device: &str,
    generation: u64,
    target: &Target,
    cursor: &mut u64,
) -> Drained {
    let terminal = &state.terminal;
    let id = target.terminal_id.as_str();
    let mut pushed = false;
    loop {
        if !alive(device, generation) {
            return Drained::Stopped;
        }
        let Ok(head) = terminal.read_chunk(id, u64::MAX).await else {
            return Drained::Stopped;
        };
        let (from, jumped) = plan_from(*cursor, head.cursor);
        let Ok(chunk) = terminal.read_chunk(id, from).await else {
            return Drained::Stopped;
        };
        let data = STANDARD.decode(&chunk.data_base64).unwrap_or_default();
        let start = chunk.cursor.saturating_sub(data.len() as u64);
        let bytes = &data[..data.len().min(FRAME_DATA_MAX)];
        let next = start + bytes.len() as u64;
        let end = head.cursor.max(chunk.cursor);
        let finished = chunk.status.is_terminal() && next >= end;
        if bytes.is_empty() && !finished {
            return if pushed { Drained::More } else { Drained::Idle };
        }
        let body = json!({
            "conversation_id": target.conversation_id,
            "terminal_id": target.terminal_id,
            "from": start,
            "cursor": next,
            "data": STANDARD.encode(bytes),
            "status": status_value(chunk.status),
            "exit_code": chunk.exit_code,
            "truncated": jumped || chunk.truncated,
        });
        SERVICE.push(Some(device), &Frame::new(types::TERMINAL_OUTPUT, body));
        pushed = true;
        *cursor = next;
        if finished {
            subs().finish(device, generation);
            return Drained::Finished;
        }
        if next >= end {
            return Drained::More;
        }
    }
}
