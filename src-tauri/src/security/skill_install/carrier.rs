//! Skill「CLI / MCP 携带」判定与 declared 关联写入（契约 11-05 22:00 修订，A 方案）。
//!
//! - 判定只有一个入口 [`detect_carriers`]，口径常量见 [`super::carrier_constants`]；
//! - 写入时机：单个 / 批量 commit 成功后 [`SkillInstallService::record_install_carriers`]；
//!   启动同步与安装 / 卸载 / rescan 的 reload 之后 [`backfill_after_sync`] 幂等补写；
//! - 每个 Skill 只判定一次：判不出关联也写一条 `TARGET_KIND_NONE` 哨兵；企业下行（预览带
//!   `enterprise_sync`）与已发布企业登记直接写哨兵，不读其 SKILL.md；
//! - 列表 DTO 的 `carrier` 由 [`attach_carriers`] 按 [`CARRIER_PRIORITY`] 派生，忽略哨兵。

#[cfg_attr(feature = "me", allow(unused_imports))]
pub use super::carrier_backfill::{
    backfill_after_sync, install_published_check, PublishFuture, PublishState,
};
use super::carrier_constants::*;
use super::{AccountBinding, PreviewEntry, SkillInstallService, ValidatedCandidate};
use crate::commands::skills::db::{find_skill_by_name, open_skill_conn, SkillRow};
use crate::storage::db::skill_ability_link::{
    delete_declared_links_for_owner, insert_link, links_for_owner_kind, SkillAbilityLink,
    NONE_TARGET_REF, ORIGIN_DECLARED, OWNER_KIND_SKILL, TARGET_KIND_CLI, TARGET_KIND_MCP,
    TARGET_KIND_NONE,
};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};

/// SKILL.md frontmatter 里与携带判定有关的声明（`metadata.requires.*`）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DeclaredRequires {
    pub bins: Vec<String>,
    pub mcp: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CarrierTarget {
    pub kind: &'static str,
    pub target_ref: String,
}

/// 读取 Skill 目录下 SKILL.md 的 frontmatter 声明；文件缺失 / 无 frontmatter / YAML 非法返回 `None`。
pub fn read_declared_requires(skill_dir: &Path) -> Option<DeclaredRequires> {
    let file = std::fs::File::open(skill_dir.join(SKILL_MD_FILE_NAME)).ok()?;
    let mut bytes = Vec::new();
    file.take(SKILL_MD_READ_LIMIT_BYTES)
        .read_to_end(&mut bytes)
        .ok()?;
    parse_declared_requires(&String::from_utf8_lossy(&bytes))
}

/// 从 SKILL.md 全文解析声明。没有 `metadata.requires` 时返回空声明（仍是 `Some`）。
pub fn parse_declared_requires(content: &str) -> Option<DeclaredRequires> {
    let body = content.trim_start_matches('\u{feff}').trim_start();
    let rest = body.strip_prefix(FRONTMATTER_FENCE)?;
    let mut yaml = String::new();
    let mut closed = false;
    for line in rest.lines().skip(1) {
        if line.trim_end() == FRONTMATTER_FENCE {
            closed = true;
            break;
        }
        yaml.push_str(line);
        yaml.push('\n');
    }
    if !closed {
        return None;
    }
    let value: serde_yaml::Value = serde_yaml::from_str(&yaml).ok()?;
    let requires = value
        .get(FM_METADATA_KEY)
        .and_then(|metadata| metadata.get(FM_REQUIRES_KEY));
    let list = |key: &str| requires.and_then(|r| r.get(key)).map(string_list);
    Some(DeclaredRequires {
        bins: list(FM_BINS_KEY).unwrap_or_default(),
        mcp: list(FM_MCP_KEY).unwrap_or_default(),
    })
}

/// 只收字符串（序列里的字符串项或单个字符串）；去空、去重、限长限量，其余类型忽略。
fn string_list(value: &serde_yaml::Value) -> Vec<String> {
    let items: Vec<&str> = match value {
        serde_yaml::Value::String(single) => vec![single.as_str()],
        serde_yaml::Value::Sequence(seq) => seq.iter().filter_map(|v| v.as_str()).collect(),
        _ => Vec::new(),
    };
    let mut out: Vec<String> = Vec::new();
    for item in items {
        let trimmed = item.trim();
        if trimmed.is_empty() || trimmed.chars().count() > MAX_TARGET_REF_CHARS {
            continue;
        }
        if !out.iter().any(|existing| existing == trimmed) {
            out.push(trimmed.to_string());
        }
        if out.len() >= MAX_DECLARED_TARGETS {
            break;
        }
    }
    out
}

/// [`KNOWN_CLI_SKILL_DIRS`] 展开为绝对路径（能 canonicalize 的取规范形式，便于与来源比较）。
pub fn known_cli_skill_roots() -> Vec<PathBuf> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    KNOWN_CLI_SKILL_DIRS
        .iter()
        .map(|segments| {
            let path = segments.iter().fold(home.clone(), |acc, seg| acc.join(seg));
            std::fs::canonicalize(&path).unwrap_or(path)
        })
        .collect()
}

/// 唯一判定入口：三条规则（requires.bins / 已知 CLI 目录 / requires.mcp），结果去重。
pub fn detect_carriers(meta: &DeclaredRequires, source_path: Option<&Path>) -> Vec<CarrierTarget> {
    detect_carriers_with_roots(meta, source_path, &known_cli_skill_roots())
}

pub fn detect_carriers_with_roots(
    meta: &DeclaredRequires,
    source_path: Option<&Path>,
    cli_roots: &[PathBuf],
) -> Vec<CarrierTarget> {
    let mut out: Vec<CarrierTarget> = Vec::new();
    let mut push = |kind: &'static str, target_ref: &str| {
        let target = CarrierTarget {
            kind,
            target_ref: target_ref.to_string(),
        };
        if !out.contains(&target) {
            out.push(target);
        }
    };
    for bin in &meta.bins {
        push(TARGET_KIND_CLI, bin);
    }
    let under_cli_root =
        source_path.is_some_and(|path| cli_roots.iter().any(|root| path.starts_with(root)));
    if under_cli_root {
        let first = meta.bins.first().map(String::as_str);
        push(TARGET_KIND_CLI, first.unwrap_or(UNKNOWN_CLI_REF));
    }
    for server in &meta.mcp {
        push(TARGET_KIND_MCP, server);
    }
    out
}

/// 判定结果 → 待写关联行；判不出时写一条哨兵。
pub(super) fn links_for(
    owner_id: &str,
    targets: &[CarrierTarget],
    now: i64,
) -> Vec<SkillAbilityLink> {
    let make = |kind: &str, target_ref: &str| SkillAbilityLink {
        owner_kind: OWNER_KIND_SKILL.to_string(),
        owner_id: owner_id.to_string(),
        target_kind: kind.to_string(),
        target_ref: target_ref.to_string(),
        origin: ORIGIN_DECLARED.to_string(),
        created_at: now,
    };
    if targets.is_empty() {
        return vec![make(TARGET_KIND_NONE, NONE_TARGET_REF)];
    }
    targets
        .iter()
        .map(|t| make(t.kind, &t.target_ref))
        .collect()
}

/// 安装路径：先清本 Skill 的 declared 旧值（manual 保留），再写本次判定。
pub(super) fn replace_declared_links(
    user_root: &Path,
    owner_id: &str,
    targets: &[CarrierTarget],
) -> Result<(), String> {
    let mut conn = open_skill_conn(user_root)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("begin carrier tx: {e}"))?;
    delete_declared_links_for_owner(&tx, OWNER_KIND_SKILL, owner_id)
        .map_err(|e| format!("clear declared links: {e}"))?;
    for link in links_for(owner_id, targets, now_millis()) {
        insert_link(&tx, &link).map_err(|e| format!("insert link: {e}"))?;
    }
    tx.commit().map_err(|e| format!("commit carrier tx: {e}"))
}

/// 按 [`CARRIER_PRIORITY`] 取第一个命中的携带类型；哨兵与未知类型忽略。
pub fn pick_carrier<'a>(kinds: impl IntoIterator<Item = &'a str>) -> Option<&'static str> {
    let kinds: Vec<&str> = kinds.into_iter().collect();
    CARRIER_PRIORITY
        .iter()
        .copied()
        .find(|candidate| kinds.contains(candidate))
}

/// 给列表行填 `carrier`（一次读出 owner_kind=skill 的全部关联）。读失败只 `WARN`，字段保持 `None`。
pub fn attach_carriers(user_root: &Path, rows: &mut [SkillRow]) {
    let links = match open_skill_conn(user_root)
        .and_then(|conn| links_for_owner_kind(&conn, OWNER_KIND_SKILL).map_err(|e| e.to_string()))
    {
        Ok(links) => links,
        Err(e) => {
            tracing::warn!("attach carriers failed: {e}");
            return;
        }
    };
    let mut by_owner: HashMap<String, Vec<String>> = HashMap::new();
    for link in links {
        by_owner
            .entry(link.owner_id)
            .or_default()
            .push(link.target_kind);
    }
    for row in rows.iter_mut() {
        row.carrier = by_owner
            .get(&row.uuid)
            .and_then(|kinds| pick_carrier(kinds.iter().map(String::as_str)))
            .map(str::to_string);
    }
}

/// 安装路径的判定：企业下行不读 SKILL.md，直接返回空（写哨兵）。
pub(super) fn install_targets(
    enterprise_sync: bool,
    installed_dir: &Path,
    origin: Option<&Path>,
) -> Vec<CarrierTarget> {
    if enterprise_sync {
        return Vec::new();
    }
    let meta = read_declared_requires(installed_dir).unwrap_or_default();
    detect_carriers(&meta, origin)
}

pub(super) fn now_millis() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

impl SkillInstallService {
    /// commit 成功后写本 Skill 的 declared 关联，再对其余存量补写。失败只 `WARN`：徽章是派生展示，
    /// 不能因此回滚已经成功的安装。
    pub(super) async fn record_install_carriers(
        &self,
        account: &AccountBinding,
        entry: &PreviewEntry,
        candidate: &ValidatedCandidate,
        destination: &Path,
    ) {
        record_candidate_carriers(&account.user_root, entry, candidate, destination);
        backfill_after_sync(&account.user_root).await;
    }
}

/// 单个候选安装后的 declared 关联写入（批量提交逐个调用，最后统一补写一次）。
pub(super) fn record_candidate_carriers(
    user_root: &Path,
    entry: &PreviewEntry,
    candidate: &ValidatedCandidate,
    destination: &Path,
) {
    let origin = entry
        .origin_dir
        .as_ref()
        .map(|dir| dir.join(&candidate.prepared.relative_path));
    let targets = install_targets(entry.enterprise_sync, destination, origin.as_deref());
    let name = &candidate.metadata.name;
    let result = find_skill_by_name(user_root, name).and_then(|row| {
        let row = row.ok_or_else(|| format!("skill '{name}' missing after install"))?;
        replace_declared_links(user_root, &row.uuid, &targets)
    });
    if let Err(e) = result {
        tracing::warn!("record install carriers failed: {e}");
    }
}

#[cfg(test)]
#[path = "carrier_tests.rs"]
mod tests;
