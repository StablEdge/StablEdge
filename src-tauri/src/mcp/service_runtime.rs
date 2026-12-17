//! 生命周期（§8.4）：按需启动（stdio 与远程共用）、退避（1→60s ±20%，连续 5 次标故障）。
//! 冷启动（带分段计时）在 [`super::service_start`]；目录同步在 [`super::service_sync`]；
//! 停止 / 腾位 / 空闲停止在 [`super::service_lifecycle`]。
//!
//! `runtimes` 是同步锁，任何 await 前都先放开；同一服务器的启动由 `start_locks` 串行。

use super::client::{Connection, EventLog, StderrRing};
use super::codes::{
    McpError, McpResult, LOCAL_MCP_OAUTH_FAILED, LOCAL_MCP_PROTOCOL_ERROR, LOCAL_MCP_SERVER_EXITED,
    LOCAL_MCP_SERVER_FAULTED, LOCAL_MCP_START_FAILED, LOCAL_MCP_START_TIMEOUT,
};
use super::constants::{
    BACKOFF_INITIAL_SEC, BACKOFF_JITTER_RATIO, BACKOFF_MAX_SEC, ENSURE_PHASE_LOCK,
    ENSURE_PHASE_ROOM, ENSURE_TIMING_KEY, FAULT_AFTER_FAILURES,
};
use super::events::{self, McpChange};
use super::service::McpService;
use super::service_oauth_token::auth_required;
use super::service_start::finish_start_timing;
use super::types::{McpErrorView, McpServerStatus};
use crate::storage::db::phase_timing::PhaseTimer;
use rand::Rng;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// 计入退避的失败：进程起不来、握手超时、协议错误、运行中退出、OAuth 授权服务器暂时不可用（刷新没响应 / 5xx）。
/// 配置 / 信任 / 策略 / 鉴权（含需要登录）/ 出站拦截不计（重试也不会好，等用户改配置或登录）。
const BACKOFF_CODES: &[&str] = &[
    LOCAL_MCP_START_FAILED,
    LOCAL_MCP_START_TIMEOUT,
    LOCAL_MCP_PROTOCOL_ERROR,
    LOCAL_MCP_SERVER_EXITED,
    LOCAL_MCP_OAUTH_FAILED,
];

pub(super) struct Runtime {
    pub conn: Option<Arc<Connection>>,
    pub name: String,
    pub last_used: Instant,
    pub idle_timeout: Duration,
    pub failures: u32,
    pub backoff_until: Option<Instant>,
    pub faulted: bool,
    pub starting: bool,
    pub last_error: Option<McpError>,
    pub events: EventLog,
    pub stderr: StderrRing,
    pub tools_dirty: Arc<AtomicBool>,
    /// 声明了 OAuth 的远程服务器需要（重新）登录：没有令牌、刷新被拒、刷新后仍 401。
    /// 置位后不再联网，等设置页登录（`stop(reset)` 清除）。
    pub needs_auth: bool,
    /// 当前连接所用访问令牌的摘要（不存令牌本身），401 时据此判断别人是否已刷新。
    pub oauth_digest: Option<String>,
    /// 当前连接的令牌何时该主动刷新（到期时间；没有 refresh token 或主动刷新失败过时为空）。
    pub oauth_expires_at_ms: Option<i64>,
}

impl Runtime {
    fn new() -> Self {
        Self {
            conn: None,
            name: String::new(),
            last_used: Instant::now(),
            idle_timeout: Duration::ZERO,
            failures: 0,
            backoff_until: None,
            faulted: false,
            starting: false,
            last_error: None,
            events: EventLog::new(),
            stderr: StderrRing::new(),
            tools_dirty: Arc::new(AtomicBool::new(false)),
            needs_auth: false,
            oauth_digest: None,
            oauth_expires_at_ms: None,
        }
    }

    pub fn status(&self, now: Instant) -> McpServerStatus {
        if self.conn.as_ref().is_some_and(|conn| !conn.is_closed()) {
            McpServerStatus::Ready
        } else if self.starting {
            McpServerStatus::Starting
        } else if self.needs_auth {
            McpServerStatus::NeedsAuth
        } else if self.faulted {
            McpServerStatus::Faulted
        } else if self.backoff_until.is_some_and(|until| until > now) {
            McpServerStatus::Backoff
        } else {
            McpServerStatus::Idle
        }
    }
}

pub(super) fn error_view(error: &McpError) -> McpErrorView {
    McpErrorView {
        code: error.code.to_owned(),
        message: error.message.clone(),
    }
}

/// 第 n 次连续失败后的等待：1、2、4 … 60 秒，±20% 抖动。
pub(super) fn backoff_delay(failures: u32, jitter: f64) -> Duration {
    let exponent = failures.saturating_sub(1).min(u64::BITS - 1);
    let base = BACKOFF_INITIAL_SEC
        .saturating_mul(1u64 << exponent)
        .min(BACKOFF_MAX_SEC) as f64;
    let factor = 1.0 + jitter.clamp(-BACKOFF_JITTER_RATIO, BACKOFF_JITTER_RATIO);
    Duration::from_secs_f64(base * factor)
}

impl McpService {
    pub(super) fn with_runtime<R>(
        &self,
        server_id: &str,
        run: impl FnOnce(&mut Runtime) -> R,
    ) -> R {
        let mut runtimes = self.runtimes.lock().expect("mcp runtimes lock poisoned");
        run(runtimes
            .entry(server_id.to_owned())
            .or_insert_with(Runtime::new))
    }

    pub(super) fn runtime_status(
        &self,
        server_id: &str,
    ) -> Option<(McpServerStatus, Option<McpErrorView>)> {
        let runtimes = self.runtimes.lock().expect("mcp runtimes lock poisoned");
        let runtime = runtimes.get(server_id)?;
        Some((
            runtime.status(Instant::now()),
            runtime.last_error.as_ref().map(error_view),
        ))
    }

    /// 现在调 `ensure_connected` 会被故障门 / 退避门 / 登录门直接拒绝（不起新连接）；只看现有运行态。
    pub(super) fn start_gated(&self, server_id: &str) -> bool {
        self.runtime_status(server_id).is_some_and(|(status, _)| {
            matches!(
                status,
                McpServerStatus::Faulted | McpServerStatus::Backoff | McpServerStatus::NeedsAuth
            )
        })
    }

    /// 是否已标「需要登录」（不为未知 id 建运行态条目）。
    pub(super) fn needs_auth(&self, server_id: &str) -> bool {
        self.runtimes
            .lock()
            .expect("mcp runtimes lock poisoned")
            .get(server_id)
            .is_some_and(|rt| rt.needs_auth)
    }

    pub(super) fn emit_status(&self, server_id: &str) {
        let (name, status, error) = self.with_runtime(server_id, |rt| {
            (
                rt.name.clone(),
                rt.status(Instant::now()),
                rt.last_error.as_ref().map(error_view),
            )
        });
        events::publish(McpChange::ServerStatus {
            server_id,
            name: &name,
            status,
            last_error: error,
        });
    }

    fn start_lock(&self, server_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.start_locks
            .lock()
            .expect("mcp start locks poisoned")
            .entry(server_id.to_owned())
            .or_default()
            .clone()
    }

    /// 活着的连接；顺便把已退出的连接摘掉（计一次失败，下一次启动不等退避）。
    fn live_connection(&self, server_id: &str) -> Option<Arc<Connection>> {
        self.with_runtime(server_id, |rt| {
            let conn = rt.conn.clone()?;
            if conn.is_closed() {
                rt.conn = None;
                rt.failures += 1;
                rt.events.stopped("server process exited");
                return None;
            }
            rt.last_used = Instant::now();
            Some(conn)
        })
    }

    /// 取（必要时启动）连接；目录被标脏时顺带重拉。
    pub(super) async fn ensure_connected(&self, server_id: &str) -> McpResult<Arc<Connection>> {
        // 登录门：已知需要登录就不再联网。
        if self.needs_auth(server_id) {
            return Err(auth_required());
        }
        // 令牌 5 分钟内到期且连接空闲：先刷新，成功就摘掉连接走下面的冷启动（按新令牌连）。
        self.refresh_before_expiry(server_id).await;
        if let Some(conn) = self.live_connection(server_id) {
            self.refresh_if_dirty(server_id, &conn).await;
            return Ok(conn);
        }
        // 冷启动分段计时；等锁时另一路已启动好、被故障 / 退避拦下时不打日志。
        let mut timer = PhaseTimer::start(ENSURE_TIMING_KEY);
        let lock = self.start_lock(server_id);
        let _guard = lock.lock().await;
        timer.lap(ENSURE_PHASE_LOCK);
        if let Some(conn) = self.live_connection(server_id) {
            return Ok(conn);
        }
        let gate = self.with_runtime(server_id, |rt| {
            if rt.needs_auth {
                return Err(auth_required());
            }
            if rt.faulted {
                return Err(McpError::new(
                    LOCAL_MCP_SERVER_FAULTED,
                    "MCP server failed repeatedly; reconnect it in Settings",
                ));
            }
            match rt.backoff_until {
                Some(until) if until > Instant::now() => Err(McpError::new(
                    rt.last_error
                        .as_ref()
                        .map_or(LOCAL_MCP_START_FAILED, |e| e.code),
                    format!(
                        "MCP server is retrying in {}s",
                        until.duration_since(Instant::now()).as_secs() + 1
                    ),
                )),
                _ => Ok(()),
            }
        });
        gate?;
        self.make_room(server_id).await?;
        timer.lap(ENSURE_PHASE_ROOM);
        let result = self.start(server_id, &mut timer).await;
        finish_start_timing(timer, result.is_ok());
        self.with_runtime(server_id, |rt| {
            rt.starting = false;
            match &result {
                Ok(_) => {
                    rt.failures = 0;
                    rt.backoff_until = None;
                    rt.last_error = None;
                    rt.needs_auth = false;
                }
                Err(error) => {
                    rt.last_error = Some(error.clone());
                    rt.events.failed(&error.to_string());
                    if BACKOFF_CODES.contains(&error.code) {
                        rt.failures += 1;
                        if rt.failures >= FAULT_AFTER_FAILURES {
                            rt.faulted = true;
                        } else {
                            let jitter = rand::thread_rng()
                                .gen_range(-BACKOFF_JITTER_RATIO..=BACKOFF_JITTER_RATIO);
                            rt.backoff_until =
                                Some(Instant::now() + backoff_delay(rt.failures, jitter));
                        }
                    }
                }
            }
        });
        self.emit_status(server_id);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_grows_and_caps_with_bounded_jitter() {
        assert_eq!(backoff_delay(1, 0.0), Duration::from_secs(1));
        assert_eq!(backoff_delay(3, 0.0), Duration::from_secs(4));
        assert_eq!(backoff_delay(30, 0.0), Duration::from_secs(BACKOFF_MAX_SEC));
        let high = backoff_delay(1, 5.0);
        assert!(high <= Duration::from_secs_f64(1.0 + BACKOFF_JITTER_RATIO + f64::EPSILON));
    }

    #[test]
    fn runtime_status_follows_state() {
        let now = Instant::now();
        let mut rt = Runtime::new();
        assert_eq!(rt.status(now), McpServerStatus::Idle);
        rt.backoff_until = Some(now + Duration::from_secs(5));
        assert_eq!(rt.status(now), McpServerStatus::Backoff);
        rt.faulted = true;
        assert_eq!(rt.status(now), McpServerStatus::Faulted);
        rt.needs_auth = true;
        assert_eq!(rt.status(now), McpServerStatus::NeedsAuth);
        rt.starting = true;
        assert_eq!(rt.status(now), McpServerStatus::Starting);
    }

    #[test]
    fn only_faulted_or_backoff_servers_are_gated() {
        use crate::security::keyring::ApiKeyStore;
        use crate::state::{AccountScope, AccountScopeSnapshot};
        let keyring = Arc::new(ApiKeyStore::in_memory());
        let scope = Arc::new(AccountScope::new(AccountScopeSnapshot::default()));
        let service = McpService::new(keyring, scope);
        assert!(!service.start_gated("s1"));
        let later = Instant::now() + Duration::from_secs(30);
        service.with_runtime("s1", |rt| rt.backoff_until = Some(later));
        assert!(service.start_gated("s1"));
        service.with_runtime("s1", |rt| {
            rt.backoff_until = None;
            rt.faulted = true;
        });
        assert!(service.start_gated("s1"));
        service.with_runtime("s1", |rt| rt.faulted = false);
        assert!(!service.start_gated("s1"));
        assert!(!service.needs_auth("s1"));
        service.with_runtime("s1", |rt| rt.needs_auth = true);
        assert!(service.start_gated("s1"));
        assert!(service.needs_auth("s1"));
        assert!(!service.needs_auth("unknown"), "unknown ids are not gated");
    }

    #[tokio::test]
    async fn needs_auth_gate_refuses_without_network() {
        use super::super::codes::LOCAL_MCP_AUTH_REQUIRED;
        use crate::security::keyring::ApiKeyStore;
        use crate::state::{AccountScope, AccountScopeSnapshot};
        let keyring = Arc::new(ApiKeyStore::in_memory());
        let scope = Arc::new(AccountScope::new(AccountScopeSnapshot::default()));
        let service = McpService::new(keyring, scope);
        service.with_runtime("s1", |rt| rt.needs_auth = true);
        let error = service.ensure_connected("s1").await.err().unwrap(); // Connection 没有 Debug
        assert_eq!(error.code, LOCAL_MCP_AUTH_REQUIRED);
    }

    #[test]
    fn only_transient_failures_count_toward_backoff() {
        assert!(BACKOFF_CODES.contains(&LOCAL_MCP_START_TIMEOUT));
        assert!(!BACKOFF_CODES.contains(&super::super::codes::LOCAL_MCP_UNTRUSTED));
        assert!(BACKOFF_CODES.contains(&LOCAL_MCP_OAUTH_FAILED));
        assert!(!BACKOFF_CODES.contains(&super::super::codes::LOCAL_MCP_AUTH_REQUIRED));
    }
}
