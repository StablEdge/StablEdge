//! Skill 与任务域合并：整目录补缺复制 + 注册表 / 索引条目跟随。

use super::merge::copy_missing_tree;
use super::scan::{task_dirs, user_skill_dirs, SKILLS_USER_DIR, SKILL_MANIFEST, TASK_INDEX};
use super::RecoveryMergeReport;
use crate::commands::skills::db::{upsert_skill, SkillRow};
use crate::commands::task_storage::index_tolerant::{
    read_index_doc, write_index_doc, TaskIndexDoc,
};
use crate::commands::task_storage::types::TaskIndexEntry;
use crate::state::paths::{SKILLS, TASKS};
use crate::storage::json_store::read_json_vec;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

fn same_managed_tree(source_root: &Path, target_root: &Path, relative: &Path) -> bool {
    let inputs = [relative.to_path_buf()];
    match (
        super::session::fingerprint_paths(source_root, &inputs),
        super::session::fingerprint_paths(target_root, &inputs),
    ) {
        (Ok(source), Ok(target)) => source == target,
        _ => false,
    }
}

pub(super) fn merge_skills(
    source_db: Option<&Connection>,
    source_root: &Path,
    target_root: &Path,
    report: &mut RecoveryMergeReport,
) {
    let target_user_skills = target_root.join(SKILLS).join(SKILLS_USER_DIR);
    for dir in user_skill_dirs(source_root) {
        let Some(dir_name) = dir.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            continue;
        };
        let destination = target_user_skills.join(&dir_name);
        if destination.exists() {
            let relative = Path::new(SKILLS).join(SKILLS_USER_DIR).join(&dir_name);
            if same_managed_tree(source_root, target_root, &relative) {
                report.skills.skipped += 1;
            } else {
                report.skills.conflicted += 1;
                report
                    .warnings
                    .push(format!("skill {dir_name}: target content conflicts"));
            }
            continue;
        }
        if let Err(error) = copy_missing_tree(&dir, &destination) {
            let _ = std::fs::remove_dir_all(&destination);
            report.skills.failed += 1;
            report.warnings.push(format!("skill {dir_name}: {error}"));
            continue;
        }
        let name =
            skill_manifest_name(&dir.join(SKILL_MANIFEST)).unwrap_or_else(|| dir_name.clone());
        // 注册表行只在源库有记录时才带（启用态 / 自定义名 / 来源 / 使用统计）；没有记录
        // 就交给 sidecar 重扫按默认值登记，不要在这里凭空造一行。
        if let Some(mut row) = source_db.and_then(|conn| source_skill_row(conn, &name, &dir_name)) {
            row.name = name;
            row.source_path = destination.to_string_lossy().into_owned();
            row.is_builtin = false;
            row.dir_hash = String::new();
            if let Err(error) = upsert_skill(target_root, row) {
                // 目录已经到位，sidecar 重扫会补注册表；只是丢了启用态 / 自定义名。
                report.warnings.push(format!(
                    "skill {dir_name}: registry row not carried over ({error})"
                ));
            }
        }
        report.skills.imported += 1;
    }
}

/// 从源注册表取"用户可见的本地设置"（启用态 / 自定义名 / 来源 / 使用统计）。
/// 先按 `name` 精确匹配，再回退到 `source_path` 以目录名结尾的行。
fn source_skill_row(conn: &Connection, name: &str, dir_name: &str) -> Option<SkillRow> {
    const COLUMNS: &str = "name, custom_name, description, version, enabled, source, use_count, \
         last_used_at, uid, slug, scope_type, scope_id, owner_name, category, tags, icon_url, \
         visibility, status, package_url";
    let read = |row: &rusqlite::Row<'_>| -> rusqlite::Result<SkillRow> {
        Ok(SkillRow {
            name: row.get(0)?,
            custom_name: row.get(1)?,
            description: row.get(2)?,
            version: row.get(3)?,
            enabled: row.get::<_, i64>(4)? != 0,
            source: row.get(5)?,
            use_count: row.get(6)?,
            last_used_at: row.get(7)?,
            uid: row.get(8)?,
            slug: row.get(9)?,
            scope_type: row.get(10)?,
            scope_id: row.get(11)?,
            owner_name: row.get(12)?,
            category: row.get(13)?,
            tags: row.get(14)?,
            icon_url: row.get(15)?,
            visibility: row.get(16)?,
            status: row.get(17)?,
            package_url: row.get(18)?,
            ..Default::default()
        })
    };
    let by_name = conn
        .query_row(
            &format!("SELECT {COLUMNS} FROM skill_registry WHERE name = ?1"),
            [name],
            read,
        )
        .optional()
        .ok()
        .flatten();
    if by_name.is_some() {
        return by_name;
    }
    let suffix = format!("%{dir_name}");
    conn.query_row(
        &format!(
            "SELECT {COLUMNS} FROM skill_registry WHERE source_path LIKE ?1 \
             AND (source_path LIKE ?2 OR source_path LIKE ?3) LIMIT 1"
        ),
        params![suffix, format!("%/{dir_name}"), format!("%\\{dir_name}")],
        read,
    )
    .optional()
    .ok()
    .flatten()
}

/// 读 `SKILL.md` frontmatter 的 `name:`；没有 frontmatter 或没有 name 返回 `None`。
pub(super) fn skill_manifest_name(manifest: &Path) -> Option<String> {
    let text = std::fs::read_to_string(manifest).ok()?;
    let mut lines = text.lines().map(str::trim_end);
    if lines.next()?.trim() != "---" {
        return None;
    }
    for line in lines {
        if line.trim() == "---" {
            break;
        }
        if let Some(value) = line.strip_prefix("name:") {
            let value = value.trim().trim_matches(|c| c == '"' || c == '\'').trim();
            if !value.is_empty() {
                return Some(value.to_owned());
            }
        }
    }
    None
}

// ───────────────────────── 任务 ─────────────────────────

pub(super) fn merge_tasks(
    source_root: &Path,
    target_root: &Path,
    report: &mut RecoveryMergeReport,
) {
    let source_tasks = source_root.join(TASKS);
    let target_tasks = target_root.join(TASKS);
    let sources = task_dirs(source_root);
    if sources.is_empty() {
        return;
    }
    let mut index = match read_tolerant_index(&target_tasks.join(TASK_INDEX)) {
        Ok(index) => index,
        Err(error) => {
            report.tasks.failed += sources.len() as u32;
            report
                .warnings
                .push(format!("read target task index: {error}"));
            return;
        }
    };
    // 来源侧只取读得懂的条目；坏条目已在解析时记 warn，对应任务再从 definition.json 补索引。
    let source_index: Vec<TaskIndexEntry> = read_tolerant_index(&source_tasks.join(TASK_INDEX))
        .map(|doc| doc.entries)
        .unwrap_or_default();
    let mut index_changed = false;

    for dir in sources {
        let Some(task_id) = dir.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            continue;
        };
        let destination = target_tasks.join(&task_id);
        if destination.exists() || index.contains_id(&task_id) {
            let relative = Path::new(TASKS).join(&task_id);
            if destination.is_dir() && same_managed_tree(source_root, target_root, &relative) {
                report.tasks.skipped += 1;
            } else {
                report.tasks.conflicted += 1;
                report
                    .warnings
                    .push(format!("task {task_id}: target content conflicts"));
            }
            continue;
        }
        if let Err(error) = copy_missing_tree(&dir, &destination) {
            let _ = std::fs::remove_dir_all(&destination);
            report.tasks.failed += 1;
            report.warnings.push(format!("task {task_id}: {error}"));
            continue;
        }
        let entry = source_index
            .iter()
            .find(|entry| entry.id == task_id)
            .cloned()
            .or_else(|| {
                index_entry_from_definition(&destination.join(super::scan::TASK_DEFINITION))
            });
        match entry {
            Some(entry) => {
                index.entries.insert(0, entry);
                index_changed = true;
                report.tasks.imported += 1;
            }
            None => {
                let _ = std::fs::remove_dir_all(&destination);
                report.tasks.failed += 1;
                report.warnings.push(format!(
                    "task {task_id}: definition.json unreadable, not indexed"
                ));
            }
        }
    }

    if index_changed {
        if let Err(error) = write_index_doc(&target_tasks.join(TASK_INDEX), &index) {
            report
                .warnings
                .push(format!("write target task index: {error}"));
            report.tasks.failed += report.tasks.imported;
            report.tasks.imported = 0;
        }
    }
}

/// 逐条容错读任务索引：不认识的条目原样保留待写回；只有顶层不是 JSON 数组时，
/// 退回整份解析拿到原来的错误文本。
fn read_tolerant_index(path: &Path) -> Result<TaskIndexDoc, String> {
    match read_index_doc(path)? {
        Some(doc) => Ok(doc),
        None => read_json_vec::<TaskIndexEntry>(path).map(TaskIndexDoc::from_entries),
    }
}

/// `definition.json` 的字段是索引行的超集（同为 camelCase），直接按索引行解析即可。
fn index_entry_from_definition(path: &Path) -> Option<TaskIndexEntry> {
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice::<TaskIndexEntry>(&bytes).ok()
}
