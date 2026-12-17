//! 长期记忆去重（Q-286）：规范化正文，判「完全相同」与「相近」。
//!
//! - 比较对象：同一范围（user，或 project 加同一 workspace）、同一种类、未删除的条目。
//! - **exact**：规范化后逐字相同 → 不写，回已有条目（`duplicate: true`）。
//! - **near**：字符二元组 Jaccard ≥ [`MEMORY_DEDUP_SIMILARITY`] 且长度比 ≥
//!   [`MEMORY_DEDUP_LENGTH_RATIO`]；经验记忆标题规范化后相同时放宽到
//!   [`MEMORY_DEDUP_TITLE_SIMILARITY`]、不看长度比。相近**照写**，只附 `similar_to` 提示：
//!   「用户 11-25 定…」被「用户 11-30 定（取代…）」接替这类只改几个字的新约定是合法的。
//! - 条目超过 [`MEMORY_DEDUP_SCAN_LIMIT`] 时只判 exact。
//! - 不落库，现算；规范化只在宿主实现这一份，sidecar 用 `/secure/memory/duplicate` 回的
//!   `norm_hash` 合卡。向量见 `protocol/recall-v1/memory-dedup-vectors.json`。

use rusqlite::{params, Connection};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;

use super::generated_memory_contract::{MemoryEntry, MemoryKind, MemoryScope};
use super::memory::{db_error, normalize_tags, scope_text};
use super::memory_kind::kind_text;
use super::memory_mutation::MemoryChange;
use crate::storage::db::constants::TABLE_MEMORY_ENTRY;

/// 相近判定的二元组 Jaccard 下限。
pub const MEMORY_DEDUP_SIMILARITY: f64 = 0.90;
/// 经验记忆标题相同时的相近下限。
pub const MEMORY_DEDUP_TITLE_SIMILARITY: f64 = 0.80;
/// 相近判定的长度比（短 / 长）下限。
pub const MEMORY_DEDUP_LENGTH_RATIO: f64 = 0.85;
/// 同范围同种类条目超过这个数只判 exact。
pub const MEMORY_DEDUP_SCAN_LIMIT: usize = 2000;

const FULLWIDTH_FIRST: u32 = 0xFF01;
const FULLWIDTH_LAST: u32 = 0xFF5E;
const FULLWIDTH_OFFSET: u32 = 0xFEE0;
const IDEOGRAPHIC_SPACE: char = '\u{3000}';
const LINE_MARKERS: [&str; 6] = ["- [ ] ", "- [x] ", "- ", "* ", "+ ", "> "];
const HEADING_MARKERS: [char; 2] = ['#', '>'];
const INLINE_MARKERS: [&str; 2] = ["**", "`"];
const TRAILING_PUNCTUATION: [char; 9] = ['。', '．', '.', '!', '！', '?', '？', ';', '；'];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DuplicateMatch {
    Exact,
    Near,
}

/// 命中的已有条目。`similarity` 为二元组 Jaccard（exact 恒为 1）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MemoryDuplicate {
    pub id: String,
    pub revision: i64,
    pub kind: MemoryKind,
    pub title: String,
    #[serde(rename = "match")]
    pub match_kind: DuplicateMatch,
    pub similarity: f64,
}

/// 待比较的内容；`title` 只对经验记忆有意义。
#[derive(Clone, Copy)]
pub struct DedupProbe<'a> {
    pub scope: MemoryScope,
    pub workspace_uuid: Option<&'a str>,
    pub kind: MemoryKind,
    pub title: Option<&'a str>,
    pub text: &'a str,
}

/// 规范化：全角转半角 → 去 Markdown 记号 → 空白合并（中日韩字符之间的空格去掉）→ 小写 →
/// 去句末标点。
pub fn normalize_text(text: &str) -> String {
    let halfwidth: String = text.chars().map(to_halfwidth).collect();
    let mut joined = halfwidth
        .lines()
        .map(strip_line_marker)
        .collect::<Vec<_>>()
        .join(" ");
    for marker in INLINE_MARKERS {
        joined = joined.replace(marker, "");
    }
    let lowered = collapse_whitespace(&joined).to_lowercase();
    lowered
        .trim_end_matches(|c: char| TRAILING_PUNCTUATION.contains(&c) || c.is_whitespace())
        .to_string()
}

/// 合卡与查重用的内容键：`sha256(kind + "\n" + 规范化正文)`。范围不进哈希，比较时另行过滤。
pub fn norm_hash(kind: MemoryKind, text: &str) -> String {
    let material = format!("{}\n{}", kind_text(kind), normalize_text(text));
    format!("{:x}", Sha256::digest(material.as_bytes()))
}

/// 规范化文本的字符二元组 Jaccard 相似度（空白不计）。
pub fn similarity(left: &str, right: &str) -> f64 {
    let (left, right) = (bigrams(left), bigrams(right));
    if left.is_empty() && right.is_empty() {
        return 1.0;
    }
    let shared = left.intersection(&right).count();
    shared as f64 / (left.len() + right.len() - shared) as f64
}

/// 在同范围同种类的未删除条目里找重复：先找 exact，没有就返回最相近的 near。
pub fn find_duplicate(
    conn: &Connection,
    probe: &DedupProbe<'_>,
) -> Result<Option<MemoryDuplicate>, String> {
    let target = normalize_text(probe.text);
    let target_title = probe
        .title
        .filter(|_| probe.kind == MemoryKind::Experience)
        .map(normalize_text)
        .filter(|title| !title.is_empty());
    let mut stmt = conn
        .prepare(&format!(
            "SELECT id,revision,title,text FROM {TABLE_MEMORY_ENTRY} WHERE scope=?1 \
             AND workspace_uuid IS ?2 AND kind=?3 AND deleted_at IS NULL ORDER BY updated_at DESC"
        ))
        .map_err(db_error)?;
    let candidates = stmt
        .query_map(
            params![
                scope_text(probe.scope),
                probe.workspace_uuid,
                kind_text(probe.kind)
            ],
            |row| {
                Ok(Candidate {
                    id: row.get(0)?,
                    revision: row.get(1)?,
                    title: row.get(2)?,
                    text: row.get(3)?,
                })
            },
        )
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    let near_allowed = candidates.len() <= MEMORY_DEDUP_SCAN_LIMIT;
    let mut best: Option<MemoryDuplicate> = None;
    for candidate in candidates {
        let normalized = normalize_text(&candidate.text);
        if normalized == target {
            return Ok(Some(candidate.into_duplicate(
                probe.kind,
                DuplicateMatch::Exact,
                1.0,
            )));
        }
        if !near_allowed {
            continue;
        }
        let Some(score) = near_score(
            &target,
            target_title.as_deref(),
            &normalized,
            &candidate.title,
        ) else {
            continue;
        };
        if best
            .as_ref()
            .is_none_or(|current| score > current.similarity)
        {
            best = Some(candidate.into_duplicate(probe.kind, DuplicateMatch::Near, score));
        }
    }
    Ok(best)
}

/// update 的新内容与现状一致：正文去首尾空白后逐字相同（不做规范化，改大小写、标点也算改动），
/// 种类、标题没变，标签规范化后相同。
pub fn is_unchanged(entry: &MemoryEntry, change: &MemoryChange<'_>) -> bool {
    let same_kind = change.kind.is_none_or(|kind| kind == entry.kind);
    let same_title = change.title.is_none_or(|title| title.trim() == entry.title);
    let same_tags = normalize_tags(change.tags).is_ok_and(|tags| tags == entry.tags);
    same_kind && same_title && same_tags && change.text.trim() == entry.text
}

struct Candidate {
    id: String,
    revision: i64,
    title: String,
    text: String,
}

impl Candidate {
    fn into_duplicate(
        self,
        kind: MemoryKind,
        match_kind: DuplicateMatch,
        similarity: f64,
    ) -> MemoryDuplicate {
        MemoryDuplicate {
            id: self.id,
            revision: self.revision,
            kind,
            title: self.title,
            match_kind,
            similarity,
        }
    }
}

fn near_score(
    target: &str,
    target_title: Option<&str>,
    candidate: &str,
    candidate_title: &str,
) -> Option<f64> {
    let score = similarity(target, candidate);
    let similar_body = score >= MEMORY_DEDUP_SIMILARITY
        && length_ratio(target, candidate) >= MEMORY_DEDUP_LENGTH_RATIO;
    let same_title = target_title.is_some_and(|title| title == normalize_text(candidate_title));
    (similar_body || (same_title && score >= MEMORY_DEDUP_TITLE_SIMILARITY)).then_some(score)
}

fn length_ratio(left: &str, right: &str) -> f64 {
    let (left, right) = (left.chars().count(), right.chars().count());
    let longer = left.max(right);
    if longer == 0 {
        return 1.0;
    }
    left.min(right) as f64 / longer as f64
}

fn bigrams(text: &str) -> HashSet<(char, char)> {
    let chars: Vec<char> = text.chars().filter(|c| !c.is_whitespace()).collect();
    match chars.as_slice() {
        [] => HashSet::new(),
        [only] => HashSet::from([(*only, '\0')]),
        _ => chars.windows(2).map(|pair| (pair[0], pair[1])).collect(),
    }
}

fn to_halfwidth(c: char) -> char {
    if c == IDEOGRAPHIC_SPACE {
        return ' ';
    }
    let code = c as u32;
    if (FULLWIDTH_FIRST..=FULLWIDTH_LAST).contains(&code) {
        return char::from_u32(code - FULLWIDTH_OFFSET).unwrap_or(c);
    }
    c
}

fn strip_line_marker(line: &str) -> &str {
    let mut rest = line.trim();
    loop {
        let before = rest;
        rest = rest.trim_start_matches(HEADING_MARKERS).trim_start();
        for marker in LINE_MARKERS {
            if let Some(stripped) = rest.strip_prefix(marker) {
                rest = stripped.trim_start();
            }
        }
        if rest == before {
            return rest;
        }
    }
}

/// 连续空白合成一个空格；两侧都是中日韩字符时不留空格。
fn collapse_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last: Option<char> = None;
    for word in text.split_whitespace() {
        let first = word.chars().next();
        if let (Some(previous), Some(next)) = (last, first) {
            if !(is_cjk(previous) && is_cjk(next)) {
                out.push(' ');
            }
        }
        out.push_str(word);
        last = word.chars().last();
    }
    out
}

fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x3000..=0x303F
            | 0x3040..=0x30FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xAC00..=0xD7AF
            | 0xF900..=0xFAFF
            | 0xFF00..=0xFFEF
    )
}

#[cfg(test)]
#[path = "memory_dedup_tests.rs"]
mod tests;
