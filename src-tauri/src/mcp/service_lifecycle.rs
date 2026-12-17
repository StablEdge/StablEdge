//! 停止类生命周期（§8.4）：并发上限腾位、单个停止、全部停止、空闲停止。
//!
//! 「没有进行中调用」用连接 `Arc` 的引用计数判断：调用期间调用任务持有一份克隆。

use super::client::connection::shutdown_shared;
use super::client::Connection;
use super::codes::{McpError, McpResult, LOCAL_MCP_CAPACITY};
use super::constants::{IDLE_SWEEP_INTERVAL, MAX_RUNNING_SERVERS};
use super::service::McpService;
use std::sync::{Arc, Weak};
use std::time::Instant;

/// 只有运行表自己持有连接时，该服务器才算空闲。
const IDLE_STRONG_COUNT: usize = 1;

pub(super) fn is_idle(conn: &Arc<Connection>) -> bool {
    Arc::strong_count(conn) == IDLE_STRONG_COUNT
}

impl McpService {
    /// 达到并发上限时关闭最久未用、且没有进行中调用的服务器；都忙则 `LOCAL_MCP_CAPACITY`。
    pub(super) async fn make_room(&self, server_id: &str) -> McpResult<()> {
        let victim = {
            let mut runtimes = self.runtimes.lock().expect("mcp runtimes lock poisoned");
            let running = runtimes.values().filter(|rt| rt.conn.is_some()).count();
            if running < MAX_RUNNING_SERVERS {
                return Ok(());
            }
            let candidate = runtimes
                .iter()
                .filter(|(id, _)| id.as_str() != server_id)
                .filter(|(_, rt)| rt.conn.as_ref().is_some_and(is_idle))
                .min_by_key(|(_, rt)| rt.last_used)
                .map(|(id, _)| id.clone());
            candidate.and_then(|id| {
                let rt = runtimes.get_mut(&id)?;
                rt.events.stopped("closed to make room for another server");
                rt.conn.take().map(|conn| (id, conn))
            })
        };
        let Some((id, conn)) = victim else {
            return Err(McpError::new(
                LOCAL_MCP_CAPACITY,
                format!("{MAX_RUNNING_SERVERS} MCP servers are already busy; try again shortly"),
            ));
        };
        shutdown_shared(conn).await;
        self.emit_status(&id);
        Ok(())
    }

    /// 摘掉并关闭指定的那条连接（运行表里已经换成别的连接就不动）：OAuth 401 后按新令牌重连用。
    pub(super) async fn drop_connection_if(&self, server_id: &str, conn: &Arc<Connection>) {
        let taken = self.with_runtime(server_id, |rt| {
            if !rt
                .conn
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, conn))
            {
                return None;
            }
            rt.events.stopped("access token rejected; reconnecting");
            rt.conn.take()
        });
        if let Some(taken) = taken {
            shutdown_shared(taken).await;
        }
    }

    /// 停止一个服务器（进行中的调用会收到 `LOCAL_MCP_SERVER_EXITED`）；`reset` 同时清掉故障、退避
    /// 与「需要登录」（登录成功、改配置、停用、删除、设置页重连都走这里）。
    pub async fn stop(&self, server_id: &str, reset: bool) {
        self.stop_with_reason(server_id, reset, "stopped").await;
    }

    pub(super) async fn stop_with_reason(&self, server_id: &str, reset: bool, reason: &str) {
        let conn = self.with_runtime(server_id, |rt| {
            if reset {
                rt.failures = 0;
                rt.faulted = false;
                rt.backoff_until = None;
                rt.last_error = None;
                rt.needs_auth = false;
            }
            let conn = rt.conn.take();
            if conn.is_some() {
                rt.events.stopped(reason);
            }
            conn
        });
        if let Some(conn) = conn {
            shutdown_shared(conn).await;
        }
        self.emit_status(server_id);
    }

    /// 账号切换 / 登出 / 退出：关闭全部进程、作废全部票据与「本对话内允许」、中止进行中调用。
    pub async fn stop_all(&self) {
        let conns: Vec<Arc<Connection>> = {
            let mut runtimes = self.runtimes.lock().expect("mcp runtimes lock poisoned");
            runtimes.drain().filter_map(|(_, rt)| rt.conn).collect()
        };
        for (_, handle) in self.calls.lock().expect("mcp calls lock poisoned").drain() {
            handle.abort();
        }
        // 进行中的 OAuth 登录一并中止：不把 A 账号发起的登录结果写进任何账号。
        self.oauth.abort_logins();
        self.approvals.clear();
        futures_util::future::join_all(conns.into_iter().map(shutdown_shared)).await;
    }

    /// 空闲停止：定时检查，超过服务器的空闲时长且没有进行中调用就关闭。服务释放后自动退出。
    pub fn spawn_idle_sweeper(self: &Arc<Self>) {
        let weak: Weak<Self> = Arc::downgrade(self);
        crate::runtime::spawn_background(async move {
            let mut ticker = tokio::time::interval(IDLE_SWEEP_INTERVAL);
            loop {
                ticker.tick().await;
                let Some(service) = weak.upgrade() else { break };
                service.sweep_idle().await;
            }
        });
    }

    async fn sweep_idle(&self) {
        let now = Instant::now();
        let idle: Vec<String> = {
            let runtimes = self.runtimes.lock().expect("mcp runtimes lock poisoned");
            runtimes
                .iter()
                .filter(|(_, rt)| {
                    rt.conn.as_ref().is_some_and(is_idle)
                        && now.duration_since(rt.last_used) >= rt.idle_timeout
                })
                .map(|(id, _)| id.clone())
                .collect()
        };
        for id in idle {
            self.stop_with_reason(&id, false, "idle timeout").await;
        }
    }
}
