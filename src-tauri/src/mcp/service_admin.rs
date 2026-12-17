//! 设置页写操作（§7、§11.1）：增删改、启停、导入、信任、测试与重连。工具 / 规则 / 密钥见
//! `service_admin_tools.rs`。
//!
//! 启动指纹变化（命令 / 参数 / 工作目录 / 环境变量 / 可执行文件）→ 停旧进程、暂停规则、清
//! 「本对话内允许」，服务器回到「待信任」；只改超时、工具开关、描述等 → 即时生效不重启。

use super::client::{launch::fingerprint_for, search_path::SearchPath};
use super::codes::{McpError, McpResult};
use super::config::import::parse_import;
use super::config::{store, validate_draft};
use super::constants_text::{SCOPE_ACCOUNT, SOURCE_IMPORT, SOURCE_MANUAL};
use super::events::{self, McpChange};
use super::service::McpService;
use super::service_view::summary;
use super::snapshot;
use super::trust;
use super::types::{
    McpImportPreview, McpServerDetail, McpServerDraft, McpServerRecord, McpServerSummary,
    McpTestResult,
};
use std::{collections::HashSet, time::Instant};

/// 新建（表单）与导入的服务器一律以停用落库（§7.1 / §13.1「默认安全」）：启用必须由用户
/// 单独打开开关并过确认卡，导入不继承任何启用状态或信任。编辑已有服务器不经过这里，
/// 原来的 `enabled` 保持不变。
const NEW_SERVER_ENABLED: bool = false;

fn new_record(draft: McpServerDraft, source: &str, search: &SearchPath) -> McpServerRecord {
    let now = super::now_ms();
    McpServerRecord {
        id: uuid::Uuid::new_v4().to_string(),
        launch_fingerprint: Some(fingerprint_for(&draft, search)),
        draft,
        enabled: NEW_SERVER_ENABLED,
        source: source.to_owned(),
        protocol_hint: None,
        server_info: None,
        created_at_ms: now,
        updated_at_ms: now,
    }
}

fn account_names(conn: &rusqlite::Connection) -> McpResult<HashSet<String>> {
    Ok(store::list(conn)?
        .into_iter()
        .filter(|record| record.draft.scope == SCOPE_ACCOUNT)
        .map(|record| record.draft.name)
        .collect())
}

/// 不经过停进程的变化点（新增、导入、启用、只改非启动配置）写库后经收口函数加一次版本号。
fn announce(view: &McpServerSummary) {
    events::publish(McpChange::ServerStatus {
        server_id: &view.id,
        name: &view.name,
        status: view.status,
        last_error: view.last_error.clone(),
    });
}

impl McpService {
    /// 指纹变化后的收尾：停进程、清临时允许。
    pub(super) async fn after_fingerprint_change(&self, server_id: &str) {
        self.approvals.forget_server(server_id);
        self.stop_with_reason(
            server_id,
            true,
            "configuration changed; waiting for confirmation",
        )
        .await;
    }

    /// `server_id = None` 新建（停用、待信任）；否则更新配置，`enabled` 保持原值。指纹要扫 PATH，在阻塞线程里算。
    pub async fn upsert_server(
        &self,
        server_id: Option<String>,
        draft: McpServerDraft,
    ) -> McpResult<McpServerDetail> {
        validate_draft(&draft)?;
        let search = self.search_path();
        let (id, changed) = self
            .db(move |conn| {
                if store::name_taken(conn, &draft, server_id.as_deref())? {
                    return Err(McpError::config(format!(
                        "an MCP server named `{}` already exists",
                        draft.name
                    )));
                }
                match server_id {
                    None => {
                        let record = new_record(draft, SOURCE_MANUAL, &search);
                        store::insert(conn, &record)?;
                        Ok((record.id, false))
                    }
                    Some(id) => {
                        let fingerprint = fingerprint_for(&draft, &search);
                        let old = store::require(conn, &id)?;
                        let changed =
                            old.launch_fingerprint.as_deref() != Some(fingerprint.as_str());
                        store::update_config(
                            conn,
                            &id,
                            &draft,
                            Some(&fingerprint),
                            super::now_ms(),
                        )?;
                        if changed {
                            trust::on_fingerprint_changed(conn, &id)?;
                        }
                        Ok((id, changed))
                    }
                }
            })
            .await?;
        if changed {
            self.after_fingerprint_change(&id).await;
        }
        let detail = self.get_server(id).await?;
        if !changed {
            announce(&detail.summary);
        }
        Ok(detail)
    }

    /// 删除服务器：删专用密钥、删配置 / 信任 / 快照 / 规则（审计保留到过期），写库成功后再停进程。
    /// 先写库：网关在此之后读目录就看不到它，停进程时 `emit_status` 的那次加版本号是唯一一次。
    /// 写库失败直接返回错误，不停进程、不加版本号；本来就不存在的 id 也不加。
    pub async fn delete_server(&self, server_id: String) -> McpResult<bool> {
        self.approvals.forget_server(&server_id);
        // 进行中的 OAuth 登录先中止，免得删完又把令牌写回来；`delete_all` 连 `oauth:*` 一起删。
        // 拿着刷新锁删：进行中的刷新不会在删除之后把新令牌写回来。
        self.oauth.abort_login(&server_id);
        let refresh_guard = self.oauth.refresh.lock(&server_id).await;
        let id = server_id.clone();
        let removed = self
            .with_secrets(move |secrets, conn| {
                secrets.delete_all(&id)?;
                store::delete(conn, &id)
            })
            .await;
        drop(refresh_guard);
        let removed = removed?;
        if removed {
            self.oauth.refresh.forget(&server_id);
            self.stop(&server_id, true).await;
            // stop 会为缺失的 id 补一条运行时记录；行已删除，不留残项。
            self.runtimes
                .lock()
                .expect("mcp runtimes lock poisoned")
                .remove(&server_id);
        }
        Ok(removed)
    }

    pub async fn set_enabled(
        &self,
        server_id: String,
        enabled: bool,
    ) -> McpResult<McpServerSummary> {
        // 先写库再停：停用后的摘要恒为 Disabled，不依赖停进程之后的运行时状态。
        let runtime = self.runtime_states();
        let id = server_id.clone();
        let view = self
            .db(move |conn| {
                store::set_enabled(conn, &id, enabled, super::now_ms())?;
                let record = store::require(conn, &id)?;
                summary(conn, &record, &super::policy::load(conn)?, &runtime)
            })
            .await?;
        if enabled {
            // 启用不启动进程（按需启动），这里是这个变化点唯一的一次加版本号。
            announce(&view);
        } else {
            self.stop(&server_id, true).await;
        }
        Ok(view)
    }

    pub async fn preview_import(&self, text: String) -> McpResult<McpImportPreview> {
        self.db(move |conn| Ok(parse_import(&text, &account_names(conn)?).preview()))
            .await
    }

    /// 写入选中的导入项（`names = None` 全部）；任一项校验失败则整体不写。明文密钥移入钥匙串。
    pub async fn commit_import(
        &self,
        text: String,
        names: Option<Vec<String>>,
    ) -> McpResult<Vec<McpServerSummary>> {
        let (runtime, search) = (self.runtime_states(), self.search_path());
        self.with_secrets(move |secrets, conn| {
            let parsed = parse_import(&text, &account_names(conn)?);
            let selected: Vec<_> = parsed
                .items
                .into_iter()
                .filter(|item| {
                    names
                        .as_ref()
                        .is_none_or(|names| names.contains(&item.item.name))
                })
                .collect();
            for item in &selected {
                validate_draft(&item.item.draft).map_err(|e| {
                    McpError::new(e.code, format!("`{}`: {}", item.item.name, e.message))
                })?;
            }
            let policy = super::policy::load(conn)?;
            let mut out = Vec::new();
            for item in selected {
                let record = new_record(item.item.draft, SOURCE_IMPORT, &search);
                store::insert(conn, &record)?;
                for (slot, value) in &item.secrets {
                    if let Err(error) = secrets.set(&record.id, slot, value) {
                        secrets.delete_all(&record.id).ok();
                        store::delete(conn, &record.id)?;
                        return Err(error);
                    }
                }
                out.push(summary(conn, &record, &policy, &runtime)?);
            }
            Ok(out)
        })
        .await
        .inspect(|imported| imported.iter().for_each(announce))
    }

    /// 确认卡点「启用」。`expected_fingerprint` 是卡片上显示的指纹：配置在此期间又变了就拒绝，需重新确认。
    pub async fn trust_server(
        &self,
        server_id: String,
        expected_fingerprint: Option<String>,
    ) -> McpResult<McpServerDetail> {
        let (id, search) = (server_id.clone(), self.search_path());
        self.db(move |conn| {
            let record = store::require(conn, &id)?;
            validate_draft(&record.draft)?;
            let current = fingerprint_for(&record.draft, &search);
            if expected_fingerprint
                .as_deref()
                .is_some_and(|expected| expected != current)
            {
                return Err(McpError::config(
                    "the server configuration changed; review the confirmation card again",
                ));
            }
            if record.launch_fingerprint.as_deref() != Some(current.as_str()) {
                store::update_config(conn, &id, &record.draft, Some(&current), super::now_ms())?;
            }
            trust::trust(
                conn,
                &id,
                &current,
                record.draft.project_id.as_deref(),
                super::now_ms(),
            )
        })
        .await?;
        self.stop(&server_id, true).await;
        self.get_server(server_id).await
    }

    pub async fn revoke_trust(&self, server_id: String) -> McpResult<bool> {
        let id = server_id.clone();
        let revoked = self.db(move |conn| trust::revoke(conn, &id)).await?;
        self.after_fingerprint_change(&server_id).await;
        Ok(revoked)
    }

    /// 测试连接：清掉故障与退避，重新启动并拉一次目录。
    pub async fn test_connection(&self, server_id: String) -> McpTestResult {
        self.stop(&server_id, true).await;
        let started = Instant::now();
        let result = self.ensure_connected(&server_id).await;
        let elapsed_ms = i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX);
        match result {
            Ok(conn) => {
                let id = server_id.clone();
                let tool_count = self
                    .db(move |db| Ok(snapshot::list(db, &id)?.len()))
                    .await
                    .map_or(0, |n| u32::try_from(n).unwrap_or(u32::MAX));
                McpTestResult {
                    ok: true,
                    elapsed_ms,
                    protocol_version: conn.info.protocol_version.clone(),
                    tool_count,
                    server_info: Some(conn.info.clone()),
                    error: None,
                }
            }
            Err(error) => McpTestResult {
                ok: false,
                elapsed_ms,
                protocol_version: None,
                tool_count: 0,
                server_info: None,
                error: Some(super::service_runtime::error_view(&error)),
            },
        }
    }

    /// 「重新连接」：清掉故障状态后立即启动。
    pub async fn restart(&self, server_id: String) -> McpResult<McpServerSummary> {
        self.stop(&server_id, true).await;
        if let Err(error) = self.ensure_connected(&server_id).await {
            tracing::info!(server_id = %server_id, code = error.code, "mcp restart failed");
        }
        let runtime = self.runtime_states();
        self.db(move |conn| {
            let record = store::require(conn, &server_id)?;
            summary(conn, &record, &super::policy::load(conn)?, &runtime)
        })
        .await
    }
}

#[cfg(test)]
#[path = "service_admin_tests.rs"]
mod tests;
