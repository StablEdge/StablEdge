//! 工具目录同步（§8.4）：连接建立后拉全量目录写快照；`list_changed` 标脏后的下一次使用时重拉。
//! stdio 与远程共用。

use super::client::connection::ToolListing;
use super::client::Connection;
use super::codes::McpResult;
use super::events::{self, McpChange};
use super::service::McpService;
use super::snapshot::{self, SyncOutcome};
use std::sync::atomic::Ordering;

impl McpService {
    /// 拉全量目录写快照，记下服务器身份；有变化时广播 `mcp_catalog_changed`。
    pub(super) async fn sync_tools(
        &self,
        server_id: &str,
        conn: &Connection,
        auto_accept: bool,
    ) -> McpResult<()> {
        let listing = conn.list_tools().await?;
        self.store_listing(server_id, conn, listing, auto_accept)
            .await
    }

    /// [`Self::sync_tools`] 的后半段：拉到的目录写快照、记身份、有变化时广播。
    /// 冷启动分段计时要把 `tools/list` 与写快照分开，所以单独拆出。
    pub(super) async fn store_listing(
        &self,
        server_id: &str,
        conn: &Connection,
        listing: ToolListing,
        auto_accept: bool,
    ) -> McpResult<()> {
        let info = conn.info.clone();
        let id = server_id.to_owned();
        let tools = listing.tools;
        let outcome = self
            .db(move |db| {
                super::config::store::set_connection_info(
                    db,
                    &id,
                    info.protocol_version.as_deref(),
                    &info,
                )?;
                snapshot::sync(db, &id, &tools, auto_accept, super::now_ms())
            })
            .await?;
        self.announce_sync(server_id, &listing.notes, &outcome);
        Ok(())
    }

    /// 快照写库之后：记事件日志；有变化（含首次拉到目录）时经收口函数加版本号并广播（正好一次），
    /// 没变化不广播。
    pub(super) fn announce_sync(&self, server_id: &str, notes: &[String], outcome: &SyncOutcome) {
        let log = self.with_runtime(server_id, |rt| rt.events.clone());
        for note in notes {
            log.catalog(note);
        }
        if outcome.is_empty() && !outcome.initial {
            return;
        }
        log.catalog(&format!(
            "{} new, {} changed, {} removed tools",
            outcome.new.len(),
            outcome.changed.len(),
            outcome.removed.len()
        ));
        events::publish(McpChange::Catalog { server_id, outcome });
    }

    pub(super) async fn refresh_if_dirty(&self, server_id: &str, conn: &Connection) {
        let dirty = self.with_runtime(server_id, |rt| rt.tools_dirty.swap(false, Ordering::SeqCst));
        if !dirty {
            return;
        }
        let auto_accept = self
            .db(|db| Ok(super::policy::load(db)?.new_tools_auto_enabled))
            .await
            .unwrap_or(false);
        if let Err(error) = self.sync_tools(server_id, conn, auto_accept).await {
            tracing::warn!(
                server_id,
                code = error.code,
                "mcp tools refresh after list_changed failed"
            );
        }
    }
}
