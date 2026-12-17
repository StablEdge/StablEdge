//! 启动前准备（§8.2、§8.3、§10.3、§13.2）：配置 → 策略 → 信任 → 插值 → 启动计划
//! （stdio 子进程或远程 HTTP）。
//!
//! 每次启动都重算启动指纹：可执行文件被替换（大小 / 修改时间变化）或解析到的路径变了时自动回到
//! 「待信任」，不必等用户改配置。找命令、算指纹、起进程都用同一份 [`SearchPath`]（宿主 PATH +
//! 随包运行时）。

use super::client::launch::{self, default_work_dir, fingerprint_for, PlanInput};
use super::client::remote_plan::{plan_remote, LaunchTarget};
use super::client::search_path::SearchPath;
use super::codes::{
    McpError, McpResult, LOCAL_MCP_DISABLED, LOCAL_MCP_POLICY_BLOCKED,
    LOCAL_MCP_TRANSPORT_UNSUPPORTED, LOCAL_MCP_UNTRUSTED,
};
use super::config::interpolate::VarSource;
use super::config::remote::is_remote_transport;
use super::config::{store, validate_draft};
use super::constants_text::{APP_ENV_PREFIX, SCOPE_PROJECT_LOCAL, TRANSPORT_STDIO};
use super::policy::{self, LaunchFacts, McpPolicy};
use super::secrets::McpSecrets;
use super::service::McpService;
use super::trust;
use super::types::McpServerRecord;
use crate::storage::db::workspace_get;
use rusqlite::Connection;
use std::path::{Path, PathBuf};

pub(super) struct Prepared {
    pub record: McpServerRecord,
    pub target: LaunchTarget,
    pub policy: McpPolicy,
}

/// 插值来源：宿主环境（不含 `STABLEDGE_*`）、钥匙串、用户目录、项目根。
struct HostVars<'a> {
    secrets: &'a McpSecrets<'a>,
    server_id: &'a str,
    server_name: &'a str,
    workspace: Option<PathBuf>,
}

impl VarSource for HostVars<'_> {
    fn host_env(&self, name: &str) -> Option<String> {
        if name.to_ascii_uppercase().starts_with(APP_ENV_PREFIX) {
            return None;
        }
        std::env::var(name).ok()
    }

    fn secret(&self, name: &str) -> Option<String> {
        self.secrets.resolve(self.server_id, self.server_name, name)
    }

    fn user_home(&self) -> Option<String> {
        dirs::home_dir().map(|home| home.to_string_lossy().into_owned())
    }

    fn workspace_folder(&self) -> Option<&Path> {
        self.workspace.as_deref()
    }
}

/// 项目私有服务器的项目根；项目已删除时为配置错误。
fn workspace_root(conn: &Connection, record: &McpServerRecord) -> McpResult<Option<PathBuf>> {
    if record.draft.scope != SCOPE_PROJECT_LOCAL {
        return Ok(None);
    }
    let project = record.draft.project_id.as_deref().unwrap_or_default();
    workspace_get(conn, project)?
        .map(|row| Some(row.path))
        .ok_or_else(|| McpError::config("the project of this MCP server no longer exists"))
}

/// 启动指纹与库里不一致（可执行文件被替换、解析到别的文件）时更新指纹并暂停规则。
/// 信任记录保留旧指纹：设置页据此显示「启动配置在确认后变过」，启用开关先走确认卡。
fn refresh_fingerprint(
    conn: &Connection,
    record: &mut McpServerRecord,
    now_ms: i64,
    search: &SearchPath,
) -> McpResult<()> {
    let current = fingerprint_for(&record.draft, search);
    if record.launch_fingerprint.as_deref() == Some(current.as_str()) {
        return Ok(());
    }
    store::update_config(conn, &record.id, &record.draft, Some(&current), now_ms)?;
    trust::on_fingerprint_changed(conn, &record.id)?;
    record.launch_fingerprint = Some(current);
    Ok(())
}

pub(super) fn prepare_blocking(
    secrets: &McpSecrets<'_>,
    conn: &mut Connection,
    user_root: &Path,
    server_id: &str,
    search: &SearchPath,
) -> McpResult<Prepared> {
    let mut record = store::require(conn, server_id)?;
    if !record.enabled {
        return Err(McpError::new(
            LOCAL_MCP_DISABLED,
            format!("MCP server `{}` is disabled", record.draft.name),
        ));
    }
    let transport = record.draft.transport.as_str();
    if transport != TRANSPORT_STDIO && !is_remote_transport(transport) {
        return Err(McpError::new(
            LOCAL_MCP_TRANSPORT_UNSUPPORTED,
            "only stdio, Streamable HTTP and HTTP+SSE MCP servers are supported",
        ));
    }
    validate_draft(&record.draft)?;
    let policy = policy::load(conn)?;
    refresh_fingerprint(conn, &mut record, super::now_ms(), search)?;
    if !trust::is_trusted(conn, &record.id, record.launch_fingerprint.as_deref())? {
        return Err(McpError::new(
            LOCAL_MCP_UNTRUSTED,
            format!(
                "MCP server `{}` must be confirmed in Settings before it can start",
                record.draft.name
            ),
        ));
    }
    let workspace = workspace_root(conn, &record)?;
    let remote = is_remote_transport(&record.draft.transport);
    let default_cwd = match (&workspace, remote) {
        (Some(root), _) => root.clone(),
        // 远程不起进程，不建工作目录。
        (None, true) => PathBuf::new(),
        (None, false) => {
            let dir = default_work_dir(user_root, &record.id);
            std::fs::create_dir_all(&dir).map_err(McpError::storage)?;
            dir
        }
    };
    let vars = HostVars {
        secrets,
        server_id: &record.id,
        server_name: &record.draft.name,
        workspace,
    };
    let target = if remote {
        LaunchTarget::Remote(plan_remote(&record.draft, &vars)?)
    } else {
        LaunchTarget::Stdio(launch::plan(PlanInput {
            draft: &record.draft,
            source: &vars,
            host_env: search.child_env(std::env::vars()),
            default_cwd,
        })?)
    };
    let facts = match &target {
        LaunchTarget::Stdio(plan) => LaunchFacts {
            transport: &record.draft.transport,
            tier: &record.draft.tier,
            command: record.draft.command.as_deref().unwrap_or_default(),
            resolved: Some(&plan.resolved),
            args: &plan.args,
            url: None,
        },
        LaunchTarget::Remote(_) => LaunchFacts {
            transport: &record.draft.transport,
            tier: &record.draft.tier,
            command: "",
            resolved: None,
            args: &[],
            url: record.draft.url.as_deref(),
        },
    };
    if let Err(rule) = policy.check_server(&facts) {
        return Err(McpError::new(
            LOCAL_MCP_POLICY_BLOCKED,
            format!(
                "MCP server `{}` is blocked by organization policy ({rule})",
                record.draft.name
            ),
        ));
    }
    Ok(Prepared {
        record,
        target,
        policy,
    })
}

impl McpService {
    pub(super) async fn prepare_launch(&self, server_id: &str) -> McpResult<Prepared> {
        let user_root = self.user_root();
        let search = self.search_path();
        let id = server_id.to_owned();
        self.with_secrets(move |secrets, conn| {
            prepare_blocking(secrets, conn, &user_root, &id, &search)
        })
        .await
    }
}

#[cfg(test)]
#[path = "service_prepare_tests.rs"]
mod tests;
