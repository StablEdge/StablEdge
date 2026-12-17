//! 补拉调度的运行时：生产用的 [`BackfillPort`]（经 `AppState` 上的 channel）与常驻循环。
//! 账号作用域每一步从 `AppState` 取，切换账号后自然换库；调度状态随之重置。

use super::channel_backfill::{publish, BackfillPort, Scheduler};
use super::channel_constants::{
    BACKFILL_CHAT_GAP_MS, BACKFILL_RESULT_TIMEOUT_MS, BACKFILL_WATCH_MS,
};
use super::gate::team_edition;
use crate::channel::account_inbound;
use crate::channel::config::ConnectorProvider;
use crate::channel::generated_backfill_request::ChannelBackfillRequest;
use crate::channel::generated_backfill_result::ChannelBackfillResult;
use futures_util::future::BoxFuture;
use std::time::Duration;

#[derive(Debug, Default)]
pub struct AppBackfillPort;

impl BackfillPort for AppBackfillPort {
    /// 进程活着（healthy / degraded）且这个飞书账号不在降级账本里：别的账号掉线把整进程
    /// 标成 degraded 时，这个账号的群照常补拉。
    fn account_connected(&self, account_id: &str) -> BoxFuture<'_, bool> {
        let account_id = account_id.to_owned();
        Box::pin(async move {
            let state = crate::host::app_state();
            let health = state.channel.lifecycle.health().await;
            account_inbound::reachable(&health, ConnectorProvider::Lark.slug(), &account_id)
        })
    }

    fn backfill(
        &self,
        request: ChannelBackfillRequest,
    ) -> BoxFuture<'_, Result<ChannelBackfillResult, &'static str>> {
        Box::pin(async move {
            let state = crate::host::app_state();
            let config = state.user_config.read().await.channel_config.clone();
            let wait = Duration::from_millis(BACKFILL_RESULT_TIMEOUT_MS);
            crate::channel::backfill::request(
                &state.channel,
                &config,
                ConnectorProvider::Lark,
                &request,
                wait,
            )
            .await
        })
    }
}

/// 在 `host::startup::spawn_background_services` 里调用（`AppState` 已注册之后）。
pub fn spawn() {
    crate::runtime::spawn_background(async move {
        let port = AppBackfillPort;
        let mut scheduler = Scheduler::default();
        let mut scope = None;
        loop {
            let state = crate::host::app_state();
            let root = state.user_root();
            if scope.as_ref() != Some(&root) {
                scheduler = Scheduler::default();
                scope = Some(root.clone());
            }
            let team = team_edition(&state.tenant_id());
            let now = crate::issues::store::now_ms();
            let gap = Duration::from_millis(BACKFILL_CHAT_GAP_MS);
            match scheduler.step(&port, &root, team, now, gap).await {
                // 补到的已经经钩子入列：研判不必等下一轮 60 秒。
                Ok(true) => super::runtime::poll_now(),
                Ok(false) => {}
                Err(error) => tracing::warn!(code = error.code, "issues intake: backfill failed"),
            }
            publish(scheduler.status());
            tokio::time::sleep(Duration::from_millis(BACKFILL_WATCH_MS)).await;
        }
    });
}
