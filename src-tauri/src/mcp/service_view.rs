//! 设置页只读视图（§13.1）：服务器摘要、确认卡、密钥状态、日志、诊断导出。工具列表与规则见
//! `service_view_tools.rs`。
//!
//! 汇总状态优先级：停用 → 被策略禁用 → 配置错误 → 待信任 → 运行态（空闲 / 启动中 / 就绪 / 退避 / 故障）。

use super::client::launch::{fingerprint_for, fingerprint_with};
use super::client::search_path::SearchPath;
use super::codes::{McpError, McpResult};
use super::config::client_cert_meta;
use super::config::credentials::status_rows;
use super::config::secret_like::is_credential_name;
use super::config::{store, validate_draft};
use super::constants::{DIAGNOSTICS_MAX_LINES, RECENT_CALLS_LIMIT};
use super::constants_approval::{REDACTED_PLACEHOLDER, TRUST_WARNING_KEY_LOCAL};
use super::constants_launch::{ENV_TEMP, ENV_TMP};
use super::constants_remote::TRUST_WARNING_KEY_REMOTE;
use super::constants_text::{DIAGNOSTICS_DIR_SEGMENTS, TRANSPORT_STDIO, VAR_OPEN};
use super::danger;
use super::danger_remote::detect_remote;
use super::policy::{self, LaunchFacts, McpPolicy};
use super::secrets::McpSecrets;
use super::service::McpService;
use super::snapshot::{self, ToolCounts};
use super::trust;
use super::types::{
    McpErrorView, McpLogs, McpRuleView, McpSecretStatus, McpServerDetail, McpServerRecord,
    McpServerStatus, McpServerSummary, McpTrustCard,
};
use rusqlite::Connection;
use std::collections::HashMap;

/// 运行态快照：在进入阻塞线程前从运行表取出。
pub(super) type RuntimeStates = HashMap<String, (McpServerStatus, Option<McpErrorView>)>;

fn launch_facts(record: &McpServerRecord) -> LaunchFacts<'_> {
    LaunchFacts {
        transport: &record.draft.transport,
        tier: &record.draft.tier,
        command: record.draft.command.as_deref().unwrap_or_default(),
        resolved: None,
        args: &record.draft.args,
        url: record.draft.url.as_deref(),
    }
}

pub(super) fn summary(
    conn: &Connection,
    record: &McpServerRecord,
    policy: &McpPolicy,
    runtime: &RuntimeStates,
) -> McpResult<McpServerSummary> {
    let tools = snapshot::counts(conn, &record.id)?;
    summary_with(conn, record, policy, runtime, tools)
}

/// 同 [`summary`]，工具计数由调用方给（列表页一次聚合查出全部服务器的计数）。
pub(super) fn summary_with(
    conn: &Connection,
    record: &McpServerRecord,
    policy: &McpPolicy,
    runtime: &RuntimeStates,
    tools: ToolCounts,
) -> McpResult<McpServerSummary> {
    let policy_rule = policy.check_server(&launch_facts(record)).err();
    let invalid = validate_draft(&record.draft).err();
    let (status, last_error) = if !record.enabled {
        (McpServerStatus::Disabled, None)
    } else if policy_rule.is_some() {
        (McpServerStatus::PolicyBlocked, None)
    } else if let Some(error) = &invalid {
        (
            McpServerStatus::ConfigInvalid,
            Some(super::service_runtime::error_view(error)),
        )
    } else if !trust::is_trusted(conn, &record.id, record.launch_fingerprint.as_deref())? {
        (McpServerStatus::Untrusted, None)
    } else {
        runtime
            .get(&record.id)
            .cloned()
            .unwrap_or((McpServerStatus::Idle, None))
    };
    Ok(McpServerSummary {
        id: record.id.clone(),
        name: record.draft.name.clone(),
        scope: record.draft.scope.clone(),
        transport: record.draft.transport.clone(),
        tier: record.draft.tier.clone(),
        enabled: record.enabled,
        status,
        policy_rule: policy_rule.map(str::to_owned),
        tool_count: tools.total,
        new_tool_count: tools.new,
        changed_tool_count: tools.changed,
        description: record.draft.description.clone(),
        protocol_hint: record.protocol_hint.clone(),
        last_error,
    })
}

fn problems_of(draft: &super::types::McpServerDraft) -> Vec<String> {
    validate_draft(draft)
        .err()
        .map(|e| e.message)
        .into_iter()
        .collect()
}

/// 远程确认卡（§8.3）：完整 URL、请求头名（不含值）、代理 / 内网开关与风险项。
fn remote_trust_card(draft: &super::types::McpServerDraft, search: &SearchPath) -> McpTrustCard {
    let url = draft.url.clone().unwrap_or_default();
    let mut dangers = detect_remote(&url, draft.no_system_proxy, draft.allow_private_network);
    dangers.extend(client_cert_meta::danger(draft));
    McpTrustCard {
        transport: draft.transport.clone(),
        tier: draft.tier.clone(),
        resolved_command: None,
        args: Vec::new(),
        cwd: None,
        env_names: Vec::new(),
        dangers,
        url: draft.url.clone(),
        header_names: draft.headers.keys().cloned().collect(),
        no_system_proxy: draft.no_system_proxy,
        allow_private_network: draft.allow_private_network,
        warning_key: TRUST_WARNING_KEY_REMOTE.to_owned(),
        fingerprint: Some(fingerprint_for(draft, search)),
        problems: problems_of(draft),
    }
}

/// 确认卡（§10.2）：完整命令、参数、工作目录、环境变量名、危险模式。不展开密钥。
/// 命令按与启动计划、启动指纹同一份 [`SearchPath`] 解析，而且只解析一次：扫 PATH 要逐个目录
/// 试扩展名，网络盘目录下慢。
pub(super) fn trust_card(record: &McpServerRecord, search: &SearchPath) -> McpTrustCard {
    let draft = &record.draft;
    if draft.transport != TRANSPORT_STDIO {
        return remote_trust_card(draft, search);
    }
    let command = draft.command.clone().unwrap_or_default();
    let resolved = (!command.contains(VAR_OPEN))
        .then(|| search.resolve(&command))
        .flatten();
    let temp_dirs: Vec<String> = [ENV_TEMP, ENV_TMP]
        .iter()
        .filter_map(|key| std::env::var(key).ok())
        .collect();
    McpTrustCard {
        transport: draft.transport.clone(),
        tier: draft.tier.clone(),
        resolved_command: resolved
            .as_ref()
            .map(|path| path.to_string_lossy().into_owned()),
        args: draft.args.clone(),
        cwd: draft.cwd.clone(),
        env_names: draft.env.keys().cloned().collect(),
        url: draft.url.clone(),
        header_names: Vec::new(),
        no_system_proxy: false,
        allow_private_network: false,
        dangers: danger::detect(&command, resolved.as_deref(), &draft.args, &temp_dirs),
        warning_key: TRUST_WARNING_KEY_LOCAL.to_owned(),
        // 没配命令时 fingerprint_for 不计可执行文件（卡片却会拿空串去解析），按它的口径取。
        fingerprint: Some(fingerprint_with(
            draft,
            draft.command.as_ref().and(resolved.as_deref()),
        )),
        problems: problems_of(draft),
    }
}

/// 配置里引用的本服务器专用密钥（`${secret:mcp/<name>/<KEY>}`）+ 钥匙串里已有的，
/// 每条带名称、类型、来源、是否已保存（§11.1.1）。不含值。
pub(super) fn secret_status(
    secrets: &McpSecrets<'_>,
    record: &McpServerRecord,
) -> McpResult<Vec<McpSecretStatus>> {
    let set = secrets.set_keys(&record.id)?;
    Ok(status_rows(&record.draft, &set, |key| {
        secrets.has_bearer_value(&record.id, key)
    }))
}

pub(super) fn detail(
    secrets: &McpSecrets<'_>,
    conn: &Connection,
    server_id: &str,
    runtime: &RuntimeStates,
    search: &SearchPath,
) -> McpResult<McpServerDetail> {
    let record = store::require(conn, server_id)?;
    let policy = policy::load(conn)?;
    Ok(McpServerDetail {
        summary: summary(conn, &record, &policy, runtime)?,
        trust_card: trust_card(&record, search),
        trusted_fingerprint: trust::trusted_fingerprint(conn, server_id)?,
        secrets: secret_status(secrets, &record)?,
        record,
    })
}

/// 诊断导出用的配置：凭据类环境变量 / 请求头一律替换为占位（引用原文也不导出）。
fn redacted_draft(record: &McpServerRecord) -> serde_json::Value {
    let mut draft = record.draft.clone();
    for (key, value) in draft.env.iter_mut().chain(draft.headers.iter_mut()) {
        if is_credential_name(key) || value.contains(VAR_OPEN) {
            *value = REDACTED_PLACEHOLDER.to_owned();
        }
    }
    serde_json::to_value(draft).unwrap_or_default()
}

impl McpService {
    pub(super) fn runtime_states(&self) -> RuntimeStates {
        let ids: Vec<String> = self
            .runtimes
            .lock()
            .expect("mcp runtimes lock poisoned")
            .keys()
            .cloned()
            .collect();
        ids.into_iter()
            .filter_map(|id| self.runtime_status(&id).map(|state| (id, state)))
            .collect()
    }

    pub async fn get_server(&self, server_id: String) -> McpResult<McpServerDetail> {
        let (runtime, search) = (self.runtime_states(), self.search_path());
        self.with_secrets(move |secrets, conn| detail(secrets, conn, &server_id, &runtime, &search))
            .await
    }

    pub async fn secret_status_of(&self, server_id: String) -> McpResult<Vec<McpSecretStatus>> {
        self.with_secrets(move |secrets, conn| {
            secret_status(secrets, &store::require(conn, &server_id)?)
        })
        .await
    }

    pub async fn list_rules(&self) -> McpResult<Vec<McpRuleView>> {
        self.db(|conn| super::service_view_tools::rule_views(conn))
            .await
    }

    pub async fn logs(&self, server_id: String) -> McpResult<McpLogs> {
        let (stderr, events) = self.with_runtime(&server_id, |rt| {
            (rt.stderr.tail(DIAGNOSTICS_MAX_LINES), rt.events.snapshot())
        });
        let recent_calls = self
            .db(move |conn| super::audit::recent(conn, &server_id, RECENT_CALLS_LIMIT))
            .await?;
        Ok(McpLogs {
            stderr,
            events,
            recent_calls,
        })
    }

    /// 写 `<user_root>/mcp/diagnostics/<name>-<ms>.json`，返回文件路径。stderr 已在入缓冲时打码。
    pub async fn export_diagnostics(&self, server_id: String) -> McpResult<String> {
        let logs = self.logs(server_id.clone()).await?;
        let runtime = self.runtime_states();
        let dir = DIAGNOSTICS_DIR_SEGMENTS
            .iter()
            .fold(self.user_root(), |dir, seg| dir.join(seg));
        self.db(move |conn| {
            let record = store::require(conn, &server_id)?;
            let policy = policy::load(conn)?;
            let report = serde_json::json!({
                "exportedAtMs": super::now_ms(),
                "appVersion": env!("CARGO_PKG_VERSION"),
                "summary": summary(conn, &record, &policy, &runtime)?,
                "config": redacted_draft(&record),
                "serverInfo": record.server_info,
                "logs": logs,
            });
            std::fs::create_dir_all(&dir).map_err(McpError::storage)?;
            let path = dir.join(format!("{}-{}.json", record.draft.name, super::now_ms()));
            let text = serde_json::to_string_pretty(&report).map_err(McpError::storage)?;
            std::fs::write(&path, text).map_err(McpError::storage)?;
            Ok(path.to_string_lossy().into_owned())
        })
        .await
    }
}

#[cfg(test)]
#[path = "service_view_tests.rs"]
mod tests;
