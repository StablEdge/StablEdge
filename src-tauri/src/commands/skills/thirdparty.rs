//! `skill_thirdparty_*` 域命令实现：`skills.sh` 第三方库通道 + 通道内
//! skill 搜索 / 安装 / 卸载。
//!
//! 产品语义：
//! - 应用只**内置支持** `skills.sh`，不预装、不默认启用第三方库。
//! - 用户点击"安装第三方库"后，仅写入本地通道状态；随后才允许搜索
//!   `skills.sh`、按搜索结果安装单个 skill。
//! - 用户可卸载 `skills.sh` 通道；卸载通道时清理所有 `source = "thirdparty"`
//!   的本地 skill 记录与文件目录。
//!
//! 安装单个 skill 的输入来自 `skills.sh/api/search` 返回的 `source`
//! (`owner/repo`) + `skillName`（通常是 API 的 `id` / slug）。实现上直接下载
//! GitHub zipball 并在仓库内查找匹配的 `SKILL.md`，最终落盘到
//! `skills/user/<name>/`，元数据写入 `user.db.skill_registry`。

use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::commands::skills::db::{delete_skill_by_name, list_skills, upsert_skill, SkillRow};
use crate::commands::skills::install::map_install_error;
use crate::commands::skills::remote_archive::{run_blocking, TempArchive};
use crate::commands::skills::sidecar_pull::notify_sidecar_reload;
use crate::commands::skills::thirdparty_extract::install_from_archive;
use crate::commands::skills::thirdparty_github;
use crate::commands::skills::types::thirdparty_err;
use crate::forge::store::AccountStore;
use crate::security::skill_install::{SkillUninstallRequest, StagingLimits};
use crate::state::{AccountScopeToken, AppState};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::State;

const SKILLS_SH_API_BASE: &str = "https://skills.sh";
const SKILLS_SH_PROVIDER_ID: &str = "skills.sh";
const THIRDPARTY_SOURCE: &str = "thirdparty";
const HTTP_TIMEOUT_SECS: u64 = 60;

#[derive(Serialize, specta::Type)]
pub struct ThirdpartyProviderStatus {
    pub id: String,
    pub name: String,
    pub installed: bool,
    pub installed_at: Option<i64>,
}

#[derive(Serialize, specta::Type)]
pub struct ThirdpartySkillItem {
    pub id: String,
    pub name: String,
    pub source: String,
    pub installs: i64,
    pub url: String,
}

#[derive(Serialize, specta::Type)]
pub struct ThirdpartySearchResult {
    pub items: Vec<ThirdpartySkillItem>,
}

#[derive(Deserialize)]
struct SkillsShSearchResponse {
    #[serde(default)]
    skills: Vec<SkillsShSearchItem>,
}

#[derive(Deserialize)]
struct SkillsShSearchItem {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    installs: i64,
    #[serde(default)]
    source: String,
}

#[derive(Serialize, Deserialize)]
struct ProviderState {
    installed_at: i64,
}

#[tauri::command]
#[specta::specta]
pub async fn skill_thirdparty_provider_status(
    state: State<'_, AppState>,
) -> CommandResult<ThirdpartyProviderStatus> {
    Ok(provider_status(&state))
}

/// 安装 / 启用 `skills.sh` 第三方库通道。
///
/// 这一步**不安装任何第三方 skill**，只记录用户已主动启用该通道。后续搜索、
/// 推荐和单个 skill 安装都以这个状态为前置条件。
#[tauri::command]
#[specta::specta]
pub async fn skill_thirdparty_provider_install(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<ThirdpartyProviderStatus> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "skill_thirdparty_provider_install").await?;
    let path = provider_state_path(&state);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| thirdparty_err("skill_thirdparty_provider_install.mkdir", e))?;
    }
    let state_json = ProviderState {
        installed_at: chrono::Utc::now().timestamp_millis(),
    };
    let body = serde_json::to_string_pretty(&state_json)
        .map_err(|e| thirdparty_err("skill_thirdparty_provider_install.serialize", e))?;
    std::fs::write(&path, body)
        .map_err(|e| thirdparty_err("skill_thirdparty_provider_install.write", e))?;
    Ok(provider_status(&state))
}

/// 卸载 / 关闭 `skills.sh` 第三方库通道。
///
/// 只移除通道状态标记（关闭搜索 / 单个 skill 安装入口），**保留**此前经该通道
/// 安装到本地的 skills——它们已是独立的本地能力，通道只是"安装来源"，关闭来源
/// 不应连带删除已装载的技能（否则用户会意外丢失在用能力）。需要清理具体某个第
/// 三方 skill 时，走该 skill 卡片的「卸载」（`skill_thirdparty_uninstall`）。
#[tauri::command]
#[specta::specta]
pub async fn skill_thirdparty_provider_uninstall(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<ThirdpartyProviderStatus> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "skill_thirdparty_provider_uninstall").await?;
    let path = provider_state_path(&state);
    if path.exists() {
        std::fs::remove_file(&path)
            .map_err(|e| thirdparty_err("skill_thirdparty_provider_uninstall.remove_state", e))?;
    }

    Ok(provider_status(&state))
}

/// 搜索 `skills.sh`。必须先安装 / 启用第三方库通道。
#[tauri::command]
#[specta::specta]
pub async fn skill_thirdparty_search(
    state: State<'_, AppState>,
    query: String,
    limit: Option<u32>,
) -> CommandResult<ThirdpartySearchResult> {
    ensure_provider_installed(&state, "skill_thirdparty_search.provider")?;

    let q = query.trim();
    // skills.sh API 硬约束：query 至少 2 个字符，否则 400
    // （"Query must be at least 2 characters"）。榜单/推荐端点
    // （/api/v1/skills、/curated）要求 Vercel OIDC 鉴权，桌面端不可用，
    // 故空查询返回内置推荐清单（取自 skills.sh 排行榜的高安装量技能）。
    if q.chars().count() < 2 {
        return Ok(ThirdpartySearchResult {
            items: recommended_items(),
        });
    }
    let limit = limit.unwrap_or(20).clamp(1, 50);
    let client = http_client().map_err(|e| thirdparty_err("skill_thirdparty_search.client", e))?;
    let resp = client
        .get(format!("{SKILLS_SH_API_BASE}/api/search"))
        .query(&[("q", q), ("limit", &limit.to_string())])
        .header(reqwest::header::USER_AGENT, "stabledge-desktop")
        .send()
        .await
        .map_err(|e| thirdparty_err("skill_thirdparty_search.request", e))?;

    if !resp.status().is_success() {
        return Err(thirdparty_err(
            "skill_thirdparty_search.status",
            format!("skills.sh 返回 HTTP {}", resp.status()),
        ));
    }

    let body = resp
        .json::<SkillsShSearchResponse>()
        .await
        .map_err(|e| thirdparty_err("skill_thirdparty_search.parse", e))?;
    let items = body
        .skills
        .into_iter()
        .filter(|item| !item.source.trim().is_empty())
        .map(|item| {
            let id = item.id.trim().to_string();
            let name = if item.name.trim().is_empty() {
                id.clone()
            } else {
                item.name.trim().to_string()
            };
            let url_slug = if id.is_empty() {
                name.clone()
            } else {
                id.clone()
            };
            ThirdpartySkillItem {
                id,
                name,
                source: item.source.trim().to_string(),
                installs: item.installs,
                url: format!("{SKILLS_SH_API_BASE}/{}", urlencoding::encode(&url_slug)),
            }
        })
        .collect();
    Ok(ThirdpartySearchResult { items })
}

/// 从已启用的 `skills.sh` 通道安装一个搜索结果里的 skill。
///
/// `source` 来自 `skills.sh/api/search` 的 `source` 字段（通常为 `owner/repo`），
/// `skill_name` 来自 `id`（优先）或 `name`。命令会下载仓库 zipball、查找
/// `SKILL.md` frontmatter name / 目录名与 `skill_name` 匹配的 skill，并写入
/// 本地 `skill_registry`。
#[tauri::command]
#[specta::specta]
pub async fn skill_thirdparty_install(
    state: State<'_, AppState>,
    source: String,
    skill_name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<SkillRow> {
    // Downloads from GitHub; the drain lock is not held across network I/O.
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "skill_thirdparty_install",
    )?;
    ensure_provider_installed(&state, "skill_thirdparty_install.provider")?;

    let (owner, repo_name) = parse_repo(&source)
        .map_err(|e| thirdparty_err("skill_thirdparty_install.parse_repo", e))?;
    // Q334：只用代码托管里的 github.com 账号，没有就匿名；不读环境变量、不调 gh。
    let forge = AccountStore::keyring(
        &state.user_root(),
        state.user_hash(),
        &state.keyring.service_name,
    );
    let client = http_client().map_err(|e| thirdparty_err("skill_thirdparty_install.client", e))?;
    // Q-81：zipball 流式落到临时文件（上限在下载过程中强制），解包 / 换入在阻塞线程池里从文件读。
    let limits = StagingLimits::THIRDPARTY_REPO;
    let archive = TempArchive::create(&state.user_root())
        .map_err(|e| thirdparty_err("skill_thirdparty_install.temp_file", e))?;
    thirdparty_github::download_with_account(
        &forge,
        &client,
        &thirdparty_github::GITHUB_PUBLIC,
        &owner,
        &repo_name,
        archive.path(),
        limits.max_archive_bytes,
    )
    .await?;

    let user_dir = state.skills_dir().join("user");
    let installed = run_blocking(
        archive,
        |m| thirdparty_err("skill_thirdparty_install.extract", m),
        move |path| install_from_archive(path, &skill_name, &user_dir, limits),
    )
    .await?;

    let now = chrono::Utc::now().timestamp_millis();
    let row = SkillRow {
        name: installed.name,
        description: installed.description,
        version: installed.version,
        enabled: true,
        is_builtin: false,
        source_path: installed.dest.to_string_lossy().to_string(),
        installed_at: now,
        last_used_at: None,
        use_count: 0,
        slug: installed.dir_name,
        owner_name: owner.clone(),
        category: "skills.sh".to_string(),
        package_url: format!("https://github.com/{owner}/{repo_name}"),
        source: THIRDPARTY_SOURCE.to_string(),
        last_synced_at: Some(now),
        ..Default::default()
    };

    let merged = upsert_skill(&state.user_root(), row)
        .map_err(|e| thirdparty_err("skill_thirdparty_install.upsert", e))?;
    notify_sidecar_reload(&state).await;
    Ok(merged)
}

/// 卸载一个通过 `skills.sh` 通道安装的第三方 skill。
#[tauri::command]
#[specta::specta]
pub async fn skill_thirdparty_uninstall(
    state: State<'_, AppState>,
    name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "skill_thirdparty_uninstall").await?;
    let user_root = state.user_root();
    let lookup = name.clone();
    let row = tokio::task::spawn_blocking(move || {
        list_skills(&user_root).map(|rows| rows.into_iter().find(|row| row.name == lookup))
    })
    .await
    .map_err(|e| thirdparty_err("skill_thirdparty_uninstall.join", e))?
    .map_err(|e| thirdparty_err("skill_thirdparty_uninstall.lookup", e))?;

    let plan = plan_uninstall(row.as_ref())
        .map_err(|e| thirdparty_err("skill_thirdparty_uninstall.check", e))?;
    match plan {
        UninstallPlan::NotFound => Ok(()),
        UninstallPlan::RegistryOnly => {
            delete_skill_by_name(&state.user_root(), &name)
                .map_err(|e| thirdparty_err("skill_thirdparty_uninstall.delete", e))?;
            notify_sidecar_reload(&state).await;
            Ok(())
        }
        UninstallPlan::Unified => {
            state
                .skill_install
                .uninstall(SkillUninstallRequest {
                    name,
                    enterprise_action: None,
                })
                .await
                .map_err(map_install_error)?;
            Ok(())
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum UninstallPlan {
    NotFound,
    /// 目录已不存在：只清注册表，不触碰文件系统。
    RegistryOnly,
    /// 交给 `SkillInstallService::uninstall`（目录边界校验 + 隔离区回滚 + 注册表事件）。
    Unified,
}

/// 本命令只允许卸载 `skills.sh` 通道装入的 skill；其它来源必须走各自入口，
/// 否则任意 name 都能借此删除别的 skill 及其目录。
fn plan_uninstall(row: Option<&SkillRow>) -> Result<UninstallPlan, String> {
    let Some(row) = row else {
        return Ok(UninstallPlan::NotFound);
    };
    if row.source != THIRDPARTY_SOURCE || row.is_builtin {
        return Err(format!(
            "skill '{}' 不是 skills.sh 第三方 skill（source={}），拒绝经此入口卸载",
            row.name, row.source
        ));
    }
    if row.source_path.is_empty() || !Path::new(&row.source_path).exists() {
        return Ok(UninstallPlan::RegistryOnly);
    }
    Ok(UninstallPlan::Unified)
}

/// 内置推荐清单：`(slug, source, 安装量快照)`。
///
/// skills.sh 的榜单 API（`/api/v1/skills`）要求 Vercel OIDC 鉴权，桌面端
/// 无法直接调用；未鉴权可用的只有 `/api/search`（且要求 ≥2 字符查询）。
/// 这里内置一份取自 skills.sh 排行榜（安装量 Top、来源为官方/知名作者）
/// 的静态快照作为"推荐"，安装量仅作展示排序用，实际内容安装时从源仓库
/// 实时拉取，不存在过期问题。
const RECOMMENDED_SKILLS: &[(&str, &str, i64)] = &[
    ("frontend-design", "anthropics/skills", 633_600),
    (
        "vercel-react-best-practices",
        "vercel-labs/agent-skills",
        531_100,
    ),
    ("web-design-guidelines", "vercel-labs/agent-skills", 443_800),
    ("remotion-best-practices", "remotion-dev/skills", 412_300),
    ("tdd", "mattpocock/skills", 367_900),
    ("skill-creator", "anthropics/skills", 303_700),
    (
        "supabase-postgres-best-practices",
        "supabase/agent-skills",
        271_800,
    ),
    ("shadcn", "shadcn/ui", 223_500),
    ("pptx", "anthropics/skills", 169_000),
    ("pdf", "anthropics/skills", 150_800),
    ("docx", "anthropics/skills", 145_000),
    ("xlsx", "anthropics/skills", 128_200),
    ("webapp-testing", "anthropics/skills", 110_800),
    ("mcp-builder", "anthropics/skills", 86_000),
    ("canvas-design", "anthropics/skills", 83_200),
    ("deploy-to-vercel", "vercel-labs/agent-skills", 86_600),
];

fn recommended_items() -> Vec<ThirdpartySkillItem> {
    RECOMMENDED_SKILLS
        .iter()
        .map(|(slug, source, installs)| ThirdpartySkillItem {
            id: (*slug).to_string(),
            name: (*slug).to_string(),
            source: (*source).to_string(),
            installs: *installs,
            url: format!("{SKILLS_SH_API_BASE}/{source}/{slug}"),
        })
        .collect()
}

fn provider_status(state: &AppState) -> ThirdpartyProviderStatus {
    let installed_at = read_provider_state(&provider_state_path(state)).map(|s| s.installed_at);
    ThirdpartyProviderStatus {
        id: SKILLS_SH_PROVIDER_ID.to_string(),
        name: "skills.sh".to_string(),
        installed: installed_at.is_some(),
        installed_at,
    }
}

fn ensure_provider_installed(
    state: &AppState,
    op: &'static str,
) -> Result<(), crate::commands::error::SerializableError> {
    if provider_state_path(state).exists() {
        Ok(())
    } else {
        Err(thirdparty_err(op, "skills.sh 第三方库尚未安装"))
    }
}

fn provider_state_path(state: &AppState) -> PathBuf {
    state
        .user_root()
        .join("thirdparty")
        .join("skills-sh-provider.json")
}

fn read_provider_state(path: &Path) -> Option<ProviderState> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<ProviderState>(&raw).ok()
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(HTTP_TIMEOUT_SECS))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

fn parse_repo(input: &str) -> Result<(String, String), String> {
    let s = input.trim().trim_end_matches('/');
    let s = s
        .strip_prefix("https://github.com/")
        .or_else(|| s.strip_prefix("http://github.com/"))
        .or_else(|| s.strip_prefix("github.com/"))
        .unwrap_or(s);
    let s = s.strip_suffix(".git").unwrap_or(s);

    let mut parts = s.split('/');
    let owner = parts.next().unwrap_or("").trim();
    let repo = parts.next().unwrap_or("").trim();
    if owner.is_empty() || repo.is_empty() {
        return Err(format!("无法解析仓库坐标 '{input}'，应为 owner/repo"));
    }
    let valid = |x: &str| {
        !x.is_empty()
            && x.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    };
    if !valid(owner) || !valid(repo) {
        return Err(format!("仓库坐标含非法字符 '{input}'"));
    }
    Ok((owner.to_string(), repo.to_string()))
}

#[cfg(test)]
#[path = "thirdparty_tests.rs"]
mod tests;
