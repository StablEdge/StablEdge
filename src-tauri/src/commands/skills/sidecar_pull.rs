//! Sidecar `/api/v1/skills/*` 拉取与 reload 通知。
//!
//! 提供两类入口：
//! - [`pull_sidecar_skills_to_db`]（`pub`）：从本机 sidecar 的 skills 列表
//!   端点把全量条目合并 upsert 到 `user.db` 的 `skill_registry` 表，并清理
//!   已不在 sidecar 注册表里的 agent/local/builtin 过期条目（原 Python 侧
//!   `sync_registry_to_skills_json` 的 stale 清理语义收编到这里，Python 不
//!   再直写宿主注册表）。被 [`super::sync`] + `state::sidecar_runtime`
//!   跨模块复用。
//! - [`notify_sidecar_reload`]（`pub(super)`）：在 install / sync 完成后
//!   POST sidecar 让 manifest 立即生效，仅 skills 子模块内消费。
//!
//! HTTP path、超时、错误字符串不变；本模块**不做**任何 IPC
//! `SerializableError` 包装——所有调用方在自己的命令体里再用
//! [`super::types::sync_err`] 把 `Result<_, String>` 转为对外错误。

use crate::commands::skills::db::{
    open_skill_conn, remove_stale_sidecar_rows_with_diagnostics, upsert_skill_on, SkillRow,
};
use crate::state::AppState;
use std::path::Path;

const SIDECAR_SKILLS_HTTP_TIMEOUT_SECS: u64 = 5;
const SKILLS_RELOAD_ROUTE: &str = "/api/v1/skills/reload";
const SKILLS_LIST_ROUTE: &str = "/api/v1/skills/";
const SKILLS_DIAGNOSTICS_ROUTE: &str = "/api/v1/skills/diagnostics";

pub(super) async fn notify_sidecar_reload(state: &AppState) {
    let generation = {
        let p = state.sidecar_generation.read().await;
        match *p {
            Some(p) => p,
            None => return,
        }
    };
    let _ = reload_sidecar_skills(generation).await;
}

/// 严格 reload 入口：统一安装事务必须确认 Sidecar 已完成重载，失败时由调用方
/// 回滚目录切换；旧安装链仍通过 `notify_sidecar_reload` 保留 best-effort 语义。
///
/// reload 前先把 `skill_registry` 停用名单整批推给该端口（降级项，失败只 WARN）：
/// sidecar 在 `register` 时套用名单，reload 期间被停用的 Skill 不会短暂回到目录里。
/// 用户目录取该端口最近一次成功推送的 scope；没有记录时跳过（就绪流程会补推）。
pub async fn reload_sidecar_skills(generation: u64) -> Result<(), String> {
    if let Some(user_root) = crate::state::pushed_user_root(generation) {
        super::enabled_state::sync_disabled_to_sidecar(generation, &user_root).await;
    }
    post_sidecar_reload(generation).await
}

/// skills 请求：经私有管道钉在第 `generation` 代 sidecar，超时按请求设。
fn sidecar_skills_http(generation: u64) -> crate::sidecar::SidecarHttp {
    crate::sidecar::SidecarHttp::with_timeout(std::time::Duration::from_secs(
        SIDECAR_SKILLS_HTTP_TIMEOUT_SECS,
    ))
    .pinned(generation)
}

/// 只发 `POST /api/v1/skills/reload`，不推停用名单（调用方已推过时用）。
pub(crate) async fn post_sidecar_reload(generation: u64) -> Result<(), String> {
    let client = sidecar_skills_http(generation);
    let response = client
        .post(SKILLS_RELOAD_ROUTE)
        .send()
        .await
        .map_err(|e| format!("Failed to reload sidecar skills: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Sidecar skills reload returned HTTP {}",
            response.status()
        ));
    }
    Ok(())
}

/// Fetch the skill list from the Python sidecar and upsert into `skill_registry`.
///
/// upsert 全量成功后再做 stale 清理：`source ∈ {agent, local, builtin}` 且不在
/// 本次 sidecar 列表里的条目删除（skill 目录已被移除 / 改名的收尾）；
/// marketplace / thirdparty 条目不受影响。清理失败仅 warn——下次拉取会重试，不影响
/// upsert 主流程的返回值。
pub async fn pull_sidecar_skills_to_db(generation: u64, user_root: &Path) -> Result<u32, String> {
    pull_sidecar_skills_to_db_with_mode(generation, user_root, false).await
}

/// 安装事务使用的严格同步：任一 SQLite upsert / stale cleanup 失败都上抛，
/// 使调用方能够回滚目录并再次同步旧状态。启动与历史同步入口继续使用上面的
/// best-effort 版本，避免改变既有降级语义。
pub async fn pull_sidecar_skills_to_db_strict(
    generation: u64,
    user_root: &Path,
) -> Result<u32, String> {
    pull_sidecar_skills_to_db_with_mode(generation, user_root, true).await
}

async fn pull_sidecar_skills_to_db_with_mode(
    generation: u64,
    user_root: &Path,
    strict: bool,
) -> Result<u32, String> {
    let client = sidecar_skills_http(generation);

    let resp = client
        .get(SKILLS_LIST_ROUTE)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch skills list: {}", e))?;

    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse skills response: {}", e))?;

    let skills = body
        .get("data")
        .and_then(|d| d.as_array())
        .ok_or_else(|| "Skills response has no data array".to_string())?;

    let now = chrono::Utc::now().timestamp_millis();
    let mut rows: Vec<SkillRow> = Vec::with_capacity(skills.len());
    let mut sidecar_names: std::collections::HashSet<String> = std::collections::HashSet::new();

    for skill in skills {
        let name = skill.get("name").and_then(|v| v.as_str()).unwrap_or("");
        if name.is_empty() {
            continue;
        }
        // 企业 managed（metadata-only）条目的事实源是 `enterprise_skill_*` 表，不进 skill_registry；
        // 也不能计入 sidecar 名单，否则会掩盖同名本地 Skill 的孤儿清理。
        if skill
            .get("content_delivery")
            .and_then(|v| v.as_str())
            .is_some_and(|delivery| delivery == "dab_protected")
        {
            continue;
        }
        sidecar_names.insert(name.to_string());
        let desc = skill
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let version = skill.get("version").and_then(|v| v.as_str()).unwrap_or("");
        let enabled = skill
            .get("enabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        let is_builtin = skill
            .get("is_builtin")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let sidecar_source = skill
            .get("source")
            .and_then(|v| v.as_str())
            .unwrap_or("agent");
        let source_path = skill
            .get("source_path")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let uid = skill.get("uid").and_then(|v| v.as_str()).unwrap_or("");
        let slug = skill.get("slug").and_then(|v| v.as_str()).unwrap_or("");
        let scope_type = skill
            .get("scope_type")
            .and_then(|v| v.as_str())
            .unwrap_or("official");
        let scope_id = skill
            .get("scope_id")
            .and_then(|v| v.as_str())
            .unwrap_or("0");
        let category = skill
            .get("category")
            .and_then(|v| v.as_str())
            .unwrap_or("general");
        let tags = skill
            .get("tags")
            .map(|v| v.to_string())
            .unwrap_or_else(|| "[]".to_string());
        // sidecar 侧算好的内容 hash（算法与宿主 `compute_dir_hash` 一致）。
        // 宿主 upsert 时优先用自己读 `source_path` 算出的 hash（权威），读不到
        // 时（打包后 embedded builtin 落在 sidecar bundle 内）回退用这里的值，
        // 保证装载的 skill 在 `skill_registry` 里也有 `dir_hash`。
        let dir_hash = skill.get("dir_hash").and_then(|v| v.as_str()).unwrap_or("");

        let row = SkillRow {
            name: name.to_string(),
            description: desc.to_string(),
            version: version.to_string(),
            enabled,
            is_builtin,
            source_path: source_path.to_string(),
            dir_hash: dir_hash.to_string(),
            // 仅首次录入生效；已有行的安装时间由 upsert 合并规则保留。
            installed_at: now,
            last_used_at: None,
            use_count: 0,
            uid: uid.to_string(),
            slug: slug.to_string(),
            scope_type: scope_type.to_string(),
            scope_id: scope_id.to_string(),
            owner_name: String::new(),
            category: category.to_string(),
            tags,
            icon_url: String::new(),
            latest_hash: String::new(),
            synced_hash: String::new(),
            pinned_hash: String::new(),
            forked_from: String::new(),
            fork_depth: 0,
            visibility: "public".to_string(),
            status: "active".to_string(),
            package_url: String::new(),
            // Sidecar 能明确识别插件挂载目录；用户目录只负责报告 agent，
            // 由宿主持久化的 sticky source 继续区分用户上传、市场和第三方安装。
            source: if is_builtin {
                "builtin".to_string()
            } else if sidecar_source == "plugin" {
                "plugin".to_string()
            } else {
                "agent".to_string()
            },
            last_synced_at: None,
            ..Default::default()
        };

        rows.push(row);
    }

    // sidecar 对 user/ 目录的解析诊断（目录 → 原因）。拿不到就当空表：目录仍在的行
    // 照样只标 `sync_error`（缺省码）不删，只是少了具体原因。
    let diagnostics = fetch_skill_diagnostics(&client).await;

    // 写库部分（含目录 hash 的文件 IO 与 BUSY 退避的线程休眠）放到阻塞线程，不占 async worker。
    let user_root = user_root.to_path_buf();
    tokio::task::spawn_blocking(move || {
        apply_pulled_rows(&user_root, rows, &sidecar_names, &diagnostics, strict)
    })
    .await
    .map_err(|e| format!("pull_sidecar_skills_to_db: blocking task failed: {e}"))?
}

/// 逐条 upsert（每条一个 IMMEDIATE 短事务；内容未变的条目不写库），再做 stale 清理。
/// 返回本轮 sidecar 列出且成功合并的条数（与旧语义一致，含未变化而跳过写入的）。
fn apply_pulled_rows(
    user_root: &Path,
    rows: Vec<SkillRow>,
    sidecar_names: &std::collections::HashSet<String>,
    diagnostics: &std::collections::HashMap<String, String>,
    strict: bool,
) -> Result<u32, String> {
    let conn = open_skill_conn(user_root)?;
    let mut synced = 0u32;
    let mut written = 0u32;
    for row in rows {
        let name = row.name.clone();
        match upsert_skill_on(&conn, user_root, row) {
            Ok(outcome) => {
                synced += 1;
                written += u32::from(outcome.written);
            }
            Err(e) if strict => return Err(format!("Failed to upsert skill '{name}': {e}")),
            Err(e) => tracing::warn!("Failed to upsert skill '{}': {}", name, e),
        }
    }
    tracing::debug!(synced, written, "pull_sidecar_skills_to_db: upsert done");
    drop(conn);

    // stale 清理：keep 集合来自响应 data 数组（sidecar 注册表的全量 live
    // 视图），单行 upsert 失败只影响该行写入、不影响集合完整性，故照常清理。
    // 目录仍在的行不删（见 `remove_stale_sidecar_rows_with_diagnostics`）。
    match remove_stale_sidecar_rows_with_diagnostics(user_root, sidecar_names, diagnostics) {
        Ok(0) => {}
        Ok(n) => tracing::info!("pull_sidecar_skills_to_db: removed {} stale rows", n),
        Err(e) if strict => {
            return Err(format!(
                "pull_sidecar_skills_to_db: stale cleanup failed: {e}"
            ));
        }
        Err(e) => tracing::warn!("pull_sidecar_skills_to_db: stale cleanup failed: {}", e),
    }

    Ok(synced)
}

/// `GET /api/v1/skills/diagnostics` → `目录路径 → "<code>: <message>"`。任何失败返回空表
/// （best-effort：诊断只影响 `sync_error` 文案，不影响同步主流程）。
async fn fetch_skill_diagnostics(
    client: &crate::sidecar::SidecarHttp,
) -> std::collections::HashMap<String, String> {
    let mut out = std::collections::HashMap::new();
    let response = match client.get(SKILLS_DIAGNOSTICS_ROUTE).send().await {
        Ok(response) => response,
        Err(e) => {
            tracing::debug!("skill diagnostics fetch failed: {e}");
            return out;
        }
    };
    let body: serde_json::Value = match response.json().await {
        Ok(body) => body,
        Err(e) => {
            tracing::debug!("skill diagnostics parse failed: {e}");
            return out;
        }
    };
    let Some(items) = body.get("data").and_then(|d| d.as_array()) else {
        return out;
    };
    for item in items {
        let path = item.get("path").and_then(|v| v.as_str()).unwrap_or("");
        if path.is_empty() {
            continue;
        }
        let code = item.get("code").and_then(|v| v.as_str()).unwrap_or("");
        let message = item.get("message").and_then(|v| v.as_str()).unwrap_or("");
        let reason = match (code.is_empty(), message.is_empty()) {
            (false, false) => format!("{code}: {message}"),
            (false, true) => code.to_string(),
            (true, false) => message.to_string(),
            (true, true) => continue,
        };
        out.insert(path.to_string(), reason);
    }
    out
}
