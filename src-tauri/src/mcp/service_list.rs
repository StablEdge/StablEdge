//! 设置页服务器列表（`mcp_list_servers`），带分段计时。
//!
//! 用户反馈打开「能力 › MCP」偶发要等十几秒：慢的那次按段打出取运行态、等阻塞线程、开库、读策略、
//! 读配置、工具计数、逐个摘要（合计与最慢一个）的毫秒数，日志里只有服务器个数和耗时。

use super::codes::{McpError, McpResult};
use super::config::store;
use super::constants::{
    LIST_COUNT_SERVERS, LIST_PHASE_COUNTS, LIST_PHASE_OPEN, LIST_PHASE_POLICY, LIST_PHASE_RUNTIME,
    LIST_PHASE_SPAWN, LIST_PHASE_STORE, LIST_PHASE_SUMMARIES, LIST_PHASE_SUMMARY_MAX,
    LIST_SERVERS_SLOW_WARN, LIST_TIMING_KEY,
};
use super::policy;
use super::service::McpService;
use super::service_view::{summary_with, RuntimeStates};
use super::snapshot;
use super::types::McpServerSummary;
use crate::storage::db::open_user_db;
use crate::storage::db::phase_timing::PhaseTimer;
use std::path::Path;
use std::time::{Duration, Instant};

fn list_blocking(
    user_root: &Path,
    runtime: &RuntimeStates,
    timer: &mut PhaseTimer,
) -> McpResult<Vec<McpServerSummary>> {
    let conn = open_user_db(user_root).map_err(McpError::storage)?;
    timer.lap(LIST_PHASE_OPEN);
    let policy = policy::load(&conn)?;
    timer.lap(LIST_PHASE_POLICY);
    let records = store::list(&conn)?;
    timer.count(LIST_COUNT_SERVERS, records.len());
    timer.lap(LIST_PHASE_STORE);
    let counts = snapshot::counts_by_server(&conn)?;
    timer.lap(LIST_PHASE_COUNTS);
    let mut slowest = Duration::ZERO;
    let mut out = Vec::with_capacity(records.len());
    for record in &records {
        let started = Instant::now();
        let tools = counts.get(&record.id).copied().unwrap_or_default();
        out.push(summary_with(&conn, record, &policy, runtime, tools)?);
        slowest = slowest.max(started.elapsed());
    }
    timer.lap(LIST_PHASE_SUMMARIES);
    timer.record(LIST_PHASE_SUMMARY_MAX, slowest);
    Ok(out)
}

impl McpService {
    pub async fn list_servers(&self) -> McpResult<Vec<McpServerSummary>> {
        let mut timer = PhaseTimer::start(LIST_TIMING_KEY);
        let runtime = self.runtime_states();
        timer.lap(LIST_PHASE_RUNTIME);
        let user_root = self.user_root();
        // 不走 `Self::db`：要把「等阻塞线程」和「开库」分开计时。
        crate::runtime::spawn_blocking(move || {
            timer.lap(LIST_PHASE_SPAWN);
            let result = list_blocking(&user_root, &runtime, &mut timer);
            timer.finish(LIST_SERVERS_SLOW_WARN);
            result
        })
        .await
        .map_err(McpError::storage)?
    }
}
