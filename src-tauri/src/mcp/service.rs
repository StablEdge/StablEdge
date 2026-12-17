//! 本地 MCP 服务：宿主里唯一持有子进程、审批票据、调用表的对象（与 `AppState` / `SecurityState`
//! 共享同一 `Arc`）。
//!
//! - 网关只读面（index / search / describe / cancel）在本文件；
//! - 生命周期（按需启动、退避、容量、空闲停止）在 [`super::service_runtime`]；
//! - 启动前准备（策略、信任、插值、启动计划）在 [`super::service_prepare`]；
//! - 调用链路（规则判定、票据、参数校验、执行、审计）在 [`super::service_call`]；
//! - 设置页命令在 [`super::service_admin`] / [`super::service_view`]。
//!
//! 数据库与钥匙串都是阻塞 IO，一律放进 `spawn_blocking`；`runtimes` 是同步锁，不跨 await 持有。

use super::approval::ApprovalStore;
use super::catalog::{self, Catalog};
use super::catalog_query;
use super::client::progress::ProgressSlot;
use super::client::search_path::SearchPath;
use super::codes::{McpError, McpResult};
use super::gateway_types::{
    CancelRequest, CancelResponse, DescribeRequest, DescribeResponse, IndexRequest, IndexResponse,
    ProgressRequest, ProgressResponse, SearchRequest, SearchResponse,
};
use super::policy::{self, McpPolicy};
use super::secrets::McpSecrets;
use super::service_oauth_token::OAuthState;
use super::service_runtime::Runtime;
use crate::security::keyring::ApiKeyStore;
use crate::state::AccountScope;
use crate::storage::db::{open_user_db, thread_workspace_binding, ThreadBinding};
use futures_util::future::AbortHandle;
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

pub struct McpService {
    pub(super) keyring: Arc<ApiKeyStore>,
    pub(super) account_scope: Arc<AccountScope>,
    pub(super) approvals: ApprovalStore,
    pub(super) runtimes: Mutex<HashMap<String, Runtime>>,
    /// 每个服务器一把启动锁：并发的首次调用只启动一个进程。
    pub(super) start_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// 进行中的调用：`call_id` → 取消句柄（sidecar 的 `request_id` 每次重试都换，不作键）。
    pub(super) calls: Mutex<HashMap<String, AbortHandle>>,
    /// 进行中调用的最新进度：`call_id` → 槽位（与 `calls` 同进同出，sidecar 经 `/secure/mcp/progress` 轮询）。
    pub(super) progress: Mutex<HashMap<String, ProgressSlot>>,
    /// 安装包资源目录（内置 python / node / git）；`None` 时找命令只用宿主 PATH。
    pub(super) resource_dir: Option<PathBuf>,
    /// 远程 OAuth：刷新单飞锁与进行中的登录（[`super::service_oauth_token`]）。
    pub(super) oauth: OAuthState,
}

/// 对话绑定的项目（`project_local` 服务器按它过滤）；全局对话或未知对话为 `None`。
pub(super) fn project_of(conn: &Connection, thread_id: Option<&str>) -> McpResult<Option<String>> {
    let Some(thread_id) = thread_id.filter(|id| !id.trim().is_empty()) else {
        return Ok(None);
    };
    Ok(match thread_workspace_binding(conn, thread_id)? {
        ThreadBinding::Workspace(uuid) => Some(uuid),
        ThreadBinding::Global | ThreadBinding::Missing => None,
    })
}

impl McpService {
    pub fn new(keyring: Arc<ApiKeyStore>, account_scope: Arc<AccountScope>) -> Self {
        Self {
            keyring,
            account_scope,
            approvals: ApprovalStore::new(),
            runtimes: Mutex::new(HashMap::new()),
            start_locks: Mutex::new(HashMap::new()),
            calls: Mutex::new(HashMap::new()),
            progress: Mutex::new(HashMap::new()),
            resource_dir: None,
            oauth: OAuthState::default(),
        }
    }

    /// 注入安装包资源目录：本地 stdio MCP 找命令、算指纹、起进程时把随包运行时追加到 PATH。
    pub fn with_resource_dir(mut self, resource_dir: PathBuf) -> Self {
        self.resource_dir = Some(resource_dir);
        self
    }

    pub(super) fn user_root(&self) -> PathBuf {
        self.account_scope.user_root()
    }

    /// 当前账号下 MCP 用的搜索环境（确认卡、启动指纹、启动计划共用）。
    pub(super) fn search_path(&self) -> SearchPath {
        SearchPath::for_host(self.resource_dir.as_deref(), &self.user_root())
    }

    /// 在阻塞线程里打开当前账号的 user.db 执行 `run`。
    pub(super) async fn db<T: Send + 'static>(
        &self,
        run: impl FnOnce(&mut Connection) -> McpResult<T> + Send + 'static,
    ) -> McpResult<T> {
        let user_root = self.user_root();
        crate::runtime::spawn_blocking(move || {
            let mut conn = open_user_db(&user_root).map_err(McpError::storage)?;
            run(&mut conn)
        })
        .await
        .map_err(McpError::storage)?
    }

    /// 同 [`Self::db`]，额外给出当前账号作用域下的钥匙串访问。
    pub(super) async fn with_secrets<T: Send + 'static>(
        &self,
        run: impl FnOnce(&McpSecrets<'_>, &mut Connection) -> McpResult<T> + Send + 'static,
    ) -> McpResult<T> {
        let keyring = self.keyring.clone();
        let snapshot = self.account_scope.snapshot();
        let user_root = snapshot.user_root.clone();
        crate::runtime::spawn_blocking(move || {
            let secrets = McpSecrets::new(&keyring, &snapshot)?;
            let mut conn = open_user_db(&user_root).map_err(McpError::storage)?;
            run(&secrets, &mut conn)
        })
        .await
        .map_err(McpError::storage)?
    }

    /// 当前对话可见的目录（只读 user.db，不启动进程）。
    pub(super) async fn catalog(
        &self,
        thread_id: Option<String>,
    ) -> McpResult<(McpPolicy, Catalog)> {
        self.db(move |conn| {
            let policy = policy::load(conn)?;
            let project = project_of(conn, thread_id.as_deref())?;
            let catalog = catalog::load(conn, &policy, project.as_deref())?;
            Ok((policy, catalog))
        })
        .await
    }

    /// 目录；`hide_identity`（外部会话）时去掉带本人身份的服务器（0.4.7 P3，§3.2）。
    async fn visible_catalog(
        &self,
        thread_id: Option<String>,
        hide_identity: bool,
    ) -> McpResult<Catalog> {
        let (_, catalog) = self.catalog(thread_id).await?;
        Ok(if hide_identity {
            catalog.without_identity_bearing()
        } else {
            catalog
        })
    }

    /// 还没有工具快照的服务器先启动一次拉目录（§8.4「首次需要工具目录」），再重读目录。
    /// 启动失败只记日志：索引照常返回其余服务器。调用前已是故障 / 退避的服务器会被故障门、
    /// 退避门直接拒绝（没有新的启动），只打 DEBUG，免得索引轮询时每次刷一条 INFO。
    /// `hide_identity` 先过滤再冷启动：外部会话不会把带本人身份的服务器拉起来。
    async fn warm_catalog(
        &self,
        thread_id: Option<String>,
        hide_identity: bool,
    ) -> McpResult<Catalog> {
        let catalog = self
            .visible_catalog(thread_id.clone(), hide_identity)
            .await?;
        let cold: Vec<String> = catalog
            .servers
            .iter()
            .filter(|server| !server.has_snapshot)
            .map(|server| server.record.id.clone())
            .collect();
        if cold.is_empty() {
            return Ok(catalog);
        }
        let gated: Vec<bool> = cold.iter().map(|id| self.start_gated(id)).collect();
        let starts = cold.iter().map(|id| self.ensure_connected(id));
        let results = futures_util::future::join_all(starts).await;
        for ((id, result), gated) in cold.iter().zip(results).zip(gated) {
            let Err(error) = result else { continue };
            if gated {
                tracing::debug!(server_id = %id, code = error.code, "mcp server gated for catalog");
            } else {
                tracing::info!(server_id = %id, code = error.code, "mcp server not started for catalog");
            }
        }
        self.visible_catalog(thread_id, hide_identity).await
    }

    /// 索引 + 没进索引的服务器的运行态（sidecar 安装后等可用时据此提前结束）。
    /// `hide_identity`：外部会话为 `true`，带本人身份的服务器不进索引、不进运行态列表。
    pub async fn index(
        &self,
        request: IndexRequest,
        hide_identity: bool,
    ) -> McpResult<IndexResponse> {
        let catalog = self.warm_catalog(request.thread_id, hide_identity).await?;
        let mut response = catalog.index();
        response.unavailable = catalog.unavailable(&response.servers, |id| self.runtime_status(id));
        Ok(response)
    }

    pub async fn search(
        &self,
        request: SearchRequest,
        hide_identity: bool,
    ) -> McpResult<SearchResponse> {
        let catalog = self
            .warm_catalog(request.thread_id.clone(), hide_identity)
            .await?;
        Ok(catalog_query::search(&catalog, &request))
    }

    pub async fn describe(
        &self,
        request: DescribeRequest,
        hide_identity: bool,
    ) -> McpResult<DescribeResponse> {
        let catalog = self
            .visible_catalog(request.thread_id.clone(), hide_identity)
            .await?;
        catalog_query::describe(&catalog, &request)
    }

    /// 规范名 `name` 的工具是否属于带本人身份的服务器（调用前的外部会话闸用；只读 user.db）。
    pub async fn tool_identity_bearing(
        &self,
        thread_id: Option<String>,
        name: &str,
    ) -> McpResult<bool> {
        let (_, catalog) = self.catalog(thread_id).await?;
        Ok(catalog.tool_identity_bearing(name))
    }

    /// 按 `call_id` 取消进行中的调用；`request_id` / `thread_id` / `reason` 只进日志。
    pub fn cancel(&self, request: &CancelRequest) -> CancelResponse {
        let handle = self
            .calls
            .lock()
            .expect("mcp calls lock poisoned")
            .remove(&request.call_id);
        let cancelled = handle.is_some();
        if let Some(handle) = handle {
            handle.abort();
        }
        tracing::info!(
            call_id = %request.call_id,
            request_id = request.request_id.as_deref().unwrap_or_default(),
            thread_id = request.thread_id.as_deref().unwrap_or_default(),
            reason = request.reason.as_deref().unwrap_or_default(),
            cancelled,
            "mcp call cancel requested"
        );
        CancelResponse { cancelled }
    }

    /// 按 `call_id` 取比 `after_seq` 新的最新进度；调用不在进行中时 `running=false`。
    pub fn progress(&self, request: &ProgressRequest) -> ProgressResponse {
        let slot = self
            .progress
            .lock()
            .expect("mcp progress lock poisoned")
            .get(&request.call_id)
            .cloned();
        let update = slot.and_then(|slot| {
            slot.lock()
                .expect("mcp progress slot poisoned")
                .newer_than(request.after_seq)
        });
        let running = self
            .calls
            .lock()
            .expect("mcp calls lock poisoned")
            .contains_key(&request.call_id);
        ProgressResponse { update, running }
    }
}
