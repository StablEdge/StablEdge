//! Terminal 原始字节增量读取、阻塞等待与 IPC 编码。

use super::constants::{READ_CHUNK_MAX_BYTES, READ_CHUNK_WAIT_MAX_MS, READ_TAIL_MAX_BYTES};
use super::outcome::wait_failure::failure_line;
use super::output::{terminal_text_for_agent, without_echoed_inputs};
use super::session::{SessionShared, SessionState};
use super::types::{TerminalChunk, TerminalStatus};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::time::Duration;
use tokio::time::Instant;

struct RawTerminalChunk {
    status: TerminalStatus,
    exit_code: Option<i32>,
    data: Vec<u8>,
    cursor: u64,
    truncated: bool,
}

pub(super) async fn snapshot(
    shared: &SessionShared,
    shell_id: &str,
    from_cursor: u64,
) -> TerminalChunk {
    encode(shell_id, snapshot_raw(shared, from_cursor).await)
}

pub(super) async fn wait(
    shared: &SessionShared,
    shell_id: &str,
    from_cursor: u64,
    timeout_ms: u64,
) -> TerminalChunk {
    encode(shell_id, wait_raw(shared, from_cursor, timeout_ms).await)
}

async fn snapshot_raw(shared: &SessionShared, from_cursor: u64) -> RawTerminalChunk {
    let state = shared.state.lock().await;
    snapshot_from_state(&state, from_cursor)
}

async fn wait_raw(shared: &SessionShared, from_cursor: u64, timeout_ms: u64) -> RawTerminalChunk {
    let deadline =
        Instant::now() + Duration::from_millis(timeout_ms.clamp(1, READ_CHUNK_WAIT_MAX_MS));
    loop {
        let notified = shared.notify.notified();
        let snapshot = snapshot_raw(shared, from_cursor).await;
        if !snapshot.data.is_empty() || snapshot.status.is_terminal() {
            return snapshot;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() || tokio::time::timeout(remaining, notified).await.is_err() {
            return snapshot_raw(shared, from_cursor).await;
        }
    }
}

fn snapshot_from_state(state: &SessionState, from_cursor: u64) -> RawTerminalChunk {
    let buffer_start = state.cursor.saturating_sub(state.buffer.len() as u64);
    let truncated = from_cursor < buffer_start;
    let from = from_cursor.max(buffer_start).min(state.cursor);
    let offset = ((from - buffer_start) as usize).min(state.buffer.len());
    let end = (offset + READ_CHUNK_MAX_BYTES).min(state.buffer.len());
    let data = state.buffer[offset..end].to_vec();
    RawTerminalChunk {
        status: state.status,
        exit_code: state.exit_code,
        cursor: from.saturating_add(data.len() as u64),
        data,
        truncated,
    }
}

fn encode(shell_id: &str, chunk: RawTerminalChunk) -> TerminalChunk {
    TerminalChunk {
        shell_id: shell_id.to_string(),
        status: chunk.status,
        exit_code: chunk.exit_code,
        data_base64: STANDARD.encode(chunk.data),
        cursor: chunk.cursor,
        truncated: chunk.truncated,
    }
}

/// wait 每一拍对 `from_cursor` 之后新输出的判定。
pub(super) struct WaitEval {
    pub status: TerminalStatus,
    pub exit_code: Option<i32>,
    pub cursor: u64,
    pub delta: String,
    pub matched: bool,
    /// `wake_on_failure` 时新输出里达到唤醒门槛的失败行（见 `outcome::wait_failure`）。
    pub failure_line: Option<String>,
}

pub(super) async fn evaluate_wait(
    shared: &SessionShared,
    from_cursor: u64,
    pattern: Option<&str>,
    wake_on_failure: bool,
) -> WaitEval {
    let state = shared.state.lock().await;
    let new_bytes = state.cursor.saturating_sub(from_cursor) as usize;
    let take = new_bytes.min(state.buffer.len()).min(READ_TAIL_MAX_BYTES);
    let delta_slice = &state.buffer[state.buffer.len() - take..];
    let delta = terminal_text_for_agent(delta_slice);
    let has_pattern = pattern.is_some_and(|value| !value.is_empty());
    let unechoed =
        (has_pattern || wake_on_failure).then(|| without_echoed_inputs(&delta, &state.echo_inputs));
    let matched = match (pattern, unechoed.as_deref()) {
        (Some(value), Some(text)) if has_pattern => text.contains(value),
        _ => false,
    };
    let failure_line = unechoed
        .as_deref()
        .filter(|_| wake_on_failure)
        .and_then(failure_line);
    WaitEval {
        status: state.status,
        exit_code: state.exit_code,
        cursor: state.cursor,
        delta,
        matched,
        failure_line,
    }
}

#[cfg(test)]
mod tests {
    use super::super::types::{TerminalKind, TerminalOwner, TerminalShellKind};
    use super::*;
    use std::path::PathBuf;
    use tokio::sync::{Mutex, Notify};

    #[test]
    fn raw_chunk_is_bounded_and_advances_only_by_returned_bytes() {
        let state = SessionState {
            buffer: vec![7; READ_CHUNK_MAX_BYTES * 2 + 11],
            cursor: (READ_CHUNK_MAX_BYTES * 2 + 11) as u64,
            ..SessionState::new_running()
        };
        let first = snapshot_from_state(&state, 0);
        assert_eq!(first.data.len(), READ_CHUNK_MAX_BYTES);
        assert_eq!(first.cursor, READ_CHUNK_MAX_BYTES as u64);
        let second = snapshot_from_state(&state, first.cursor);
        assert_eq!(second.data.len(), READ_CHUNK_MAX_BYTES);
    }

    #[test]
    fn raw_chunk_reports_truncation_and_clamps_future_cursor() {
        let state = SessionState {
            buffer: vec![9; 128],
            cursor: 256,
            ..SessionState::new_running()
        };
        assert!(snapshot_from_state(&state, 0).truncated);
        let future = snapshot_from_state(&state, u64::MAX);
        assert!(future.data.is_empty());
        assert_eq!(future.cursor, state.cursor);
    }

    #[tokio::test]
    async fn wait_raw_wakes_on_notify() {
        let shared = SessionShared {
            owner: TerminalOwner::User,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::PowerShell,
            command: String::new(),
            cwd: String::new(),
            created_at_ms: 0,
            process_id: None,
            log_path: PathBuf::new(),
            state: Mutex::new(SessionState::new_running()),
            notify: Notify::new(),
            log_writer: None,
            command_markers: true,
        };
        let (chunk, ()) = tokio::join!(wait_raw(&shared, 0, 1_000), async {
            tokio::time::sleep(Duration::from_millis(20)).await;
            let mut state = shared.state.lock().await;
            state.buffer.extend_from_slice(b"wake");
            state.cursor += 4;
            drop(state);
            shared.notify.notify_waiters();
        });
        assert_eq!(chunk.data, b"wake");
        assert_eq!(chunk.cursor, 4);
    }
}
