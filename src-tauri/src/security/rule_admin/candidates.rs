//! 规则管理页的文件名分类与排序：哪些文件列出、谁生效、谁只读。
//!
//! 规则文件名单与加载共用 `rule_proposal::names`；已退役的 `AGENT.md` / `agent.md` 不再加载，
//! 这里仍列出（只读、不生效、`deprecated = true`），让设置页提示改名为 `AGENTS.md`。
//! 旧名只列成员根目录下的（及根目录 `.stabledge/` 里的）；子目录里同名的多是普通文档，不列。

use super::{FoundFile, RuleFile, RuleMemberRoot};
use crate::security::rule_proposal::constants::{FORMAL_FILE_NAMES, TARGET_FILE_NAME};
use crate::security::rule_proposal::names::{formal_rank, is_retired_name};

/// 已退役旧名的排序位：排在全部规则候选（含 `.stabledge/AGENTS.md`）之后，且永不生效。
const RETIRED_RANK: usize = FORMAL_FILE_NAMES.len() + 1;
/// 根目录 `.stabledge/AGENTS.md` 的排序位：低于根目录下的规则文件。
const LEGACY_DIR_RANK: usize = FORMAL_FILE_NAMES.len();

/// 目录里一个文件名的分类。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct CandidateKind {
    pub(super) rank: usize,
    pub(super) deprecated: bool,
    pub(super) retired: bool,
}

const RETIRED: CandidateKind = CandidateKind {
    rank: RETIRED_RANK,
    deprecated: true,
    retired: true,
};

/// 目录里的一个文件名是否要列出：规则文件（大小写不敏感，非规范拼写算旧名），
/// 或已退役的 `AGENT.md` / `agent.md`。
pub(super) fn directory_candidate(name: &str) -> Option<CandidateKind> {
    if let Some(rank) = formal_rank(name) {
        return Some(CandidateKind {
            rank,
            deprecated: !FORMAL_FILE_NAMES.contains(&name),
            retired: false,
        });
    }
    is_retired_name(name).then_some(RETIRED)
}

/// 扫描到的目录（相对成员根的段）是否就是成员根本身。
pub(super) fn at_member_root(scope: &[String]) -> bool {
    scope.is_empty()
}

/// 扫描时一个目录项是否列出。`legacy` 表示正在扫根目录的 `.stabledge/`：它只在成员根下扫描，
/// 属于根级旧规则位置，里面的已退役旧名照常列出提示迁移（例外）。其余目录里，已退役旧名
/// 只在成员根列出；正式规则文件名在任意目录照常列出。
pub(super) fn listed_candidate(
    scope: &[String],
    name: &str,
    legacy: bool,
) -> Option<CandidateKind> {
    if legacy {
        return legacy_candidate(name);
    }
    directory_candidate(name).filter(|kind| !kind.retired || at_member_root(scope))
}

/// 项目根 `.stabledge/` 下的文件名：只有 `AGENTS.md`（大小写不敏感）仍生效；已退役旧名只列出提示。
pub(super) fn legacy_candidate(name: &str) -> Option<CandidateKind> {
    if name.eq_ignore_ascii_case(TARGET_FILE_NAME) {
        return Some(CandidateKind {
            rank: LEGACY_DIR_RANK,
            deprecated: true,
            retired: false,
        });
    }
    is_retired_name(name).then_some(RETIRED)
}

/// 文件名不是规范拼写时为 true；同名不同大小写并存时规范拼写排在前（与规则发现一致）。
fn non_canonical(relative_path: &str) -> bool {
    let name = relative_path.rsplit('/').next().unwrap_or("");
    !FORMAL_FILE_NAMES.contains(&name)
}

pub(super) fn into_rule_files(member: &RuleMemberRoot, mut found: Vec<FoundFile>) -> Vec<RuleFile> {
    found.sort_by(|a, b| {
        a.scope
            .cmp(&b.scope)
            .then(a.rank.cmp(&b.rank))
            .then(non_canonical(&a.relative_path).cmp(&non_canonical(&b.relative_path)))
            .then(a.relative_path.cmp(&b.relative_path))
    });
    let mut files = Vec::with_capacity(found.len());
    let mut effective_scope: Option<Vec<String>> = None;
    for file in found {
        let effective = !file.retired
            && !file.bytes.is_empty()
            && effective_scope.as_ref() != Some(&file.scope);
        if effective {
            effective_scope = Some(file.scope.clone());
        }
        files.push(RuleFile {
            member_id: member.id.clone(),
            member_name: member.name.clone(),
            relative_path: file.relative_path,
            scope_root: file.scope.join("/"),
            deprecated: file.deprecated,
            editable: file.editable,
            effective,
            byte_count: u32::try_from(file.bytes.len()).unwrap_or(u32::MAX),
            content_hash: crate::security::rule_proposal::io::content_hash(&file.bytes),
        });
    }
    files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    files
}
