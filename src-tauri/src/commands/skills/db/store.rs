use super::legacy_import::import_legacy_skills_json;
use super::SkillRow;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

/// `skill_registry` 全列列表（与 [`SkillRow`] 字段顺序一致，`name` 提前为
/// 首列 = 业务主键）。INSERT / SELECT 共用，杜绝列序漂移。
pub(super) const SKILL_COLUMNS: &str =
    "name, id, uuid, custom_name, description, version, enabled, \
     is_builtin, source_path, created_at, updated_at, dir_hash, installed_at, last_used_at, \
     use_count, uid, slug, scope_type, scope_id, owner_name, category, tags, icon_url, \
     latest_hash, synced_hash, pinned_hash, forked_from, fork_depth, visibility, status, \
     package_url, source, last_synced_at, sync_error";

const SKILL_PLACEHOLDERS: &str = "?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, \
     ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, \
     ?34";

pub(super) fn row_to_skill(row: &rusqlite::Row<'_>) -> rusqlite::Result<SkillRow> {
    Ok(SkillRow {
        name: row.get(0)?,
        id: row.get(1)?,
        uuid: row.get(2)?,
        custom_name: row.get(3)?,
        description: row.get(4)?,
        version: row.get(5)?,
        enabled: row.get::<_, i64>(6)? != 0,
        is_builtin: row.get::<_, i64>(7)? != 0,
        source_path: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        dir_hash: row.get(11)?,
        installed_at: row.get(12)?,
        last_used_at: row.get(13)?,
        use_count: row.get(14)?,
        uid: row.get(15)?,
        slug: row.get(16)?,
        scope_type: row.get(17)?,
        scope_id: row.get(18)?,
        owner_name: row.get(19)?,
        category: row.get(20)?,
        tags: row.get(21)?,
        icon_url: row.get(22)?,
        latest_hash: row.get(23)?,
        synced_hash: row.get(24)?,
        pinned_hash: row.get(25)?,
        forked_from: row.get(26)?,
        fork_depth: row.get(27)?,
        visibility: row.get(28)?,
        status: row.get(29)?,
        package_url: row.get(30)?,
        source: row.get(31)?,
        last_synced_at: row.get(32)?,
        sync_error: row.get(33)?,
        carrier: None,
    })
}

/// 以 `INSERT OR REPLACE`（主键 `name`）写入一行。
pub(super) fn write_skill_row(
    conn: &Connection,
    s: &SkillRow,
    or_ignore: bool,
) -> rusqlite::Result<usize> {
    let verb = if or_ignore {
        "INSERT OR IGNORE"
    } else {
        "INSERT OR REPLACE"
    };
    conn.execute(
        &format!("{verb} INTO skill_registry ({SKILL_COLUMNS}) VALUES ({SKILL_PLACEHOLDERS})"),
        params![
            s.name,
            s.id,
            s.uuid,
            s.custom_name,
            s.description,
            s.version,
            s.enabled as i64,
            s.is_builtin as i64,
            s.source_path,
            s.created_at,
            s.updated_at,
            s.dir_hash,
            s.installed_at,
            s.last_used_at,
            s.use_count,
            s.uid,
            s.slug,
            s.scope_type,
            s.scope_id,
            s.owner_name,
            s.category,
            s.tags,
            s.icon_url,
            s.latest_hash,
            s.synced_hash,
            s.pinned_hash,
            s.forked_from,
            s.fork_depth,
            s.visibility,
            s.status,
            s.package_url,
            s.source,
            s.last_synced_at,
            s.sync_error,
        ],
    )
}

/// 锁争用等错误原样上抛（不再吞成 `None`），upsert 才能据此整体重试，而不是误当作新行。
pub(super) fn get_skill_by_name(
    conn: &Connection,
    name: &str,
) -> rusqlite::Result<Option<SkillRow>> {
    conn.prepare(&format!(
        "SELECT {SKILL_COLUMNS} FROM skill_registry WHERE name = ?1"
    ))?
    .query_row(params![name], row_to_skill)
    .optional()
}

/// 按目录找行：同一目录下 `SKILL.md` 的 `name:` 被改掉时，sidecar 会以新名字上报；
/// 这在本地是同一个 Skill（`uuid` / 自定义名 / 统计都该沿用），不是"删一个建一个"。
/// 只认非空且完全一致（容忍分隔符差异）的 `source_path`。
pub(super) fn get_skill_by_source_path(
    conn: &Connection,
    source_path: &str,
) -> rusqlite::Result<Option<SkillRow>> {
    let wanted = source_path.trim().replace('\\', "/");
    let wanted = wanted.trim_end_matches('/');
    if wanted.is_empty() {
        return Ok(None);
    }
    let mut stmt = conn.prepare(&format!(
        "SELECT {SKILL_COLUMNS} FROM skill_registry WHERE source_path != ''"
    ))?;
    let rows = stmt
        .query_map([], row_to_skill)?
        .collect::<rusqlite::Result<Vec<SkillRow>>>()?;
    Ok(rows.into_iter().find(|row| {
        let candidate = row.source_path.replace('\\', "/");
        candidate.trim_end_matches('/') == wanted
    }))
}

pub(super) fn next_skill_id(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COALESCE(MAX(id), 0) + 1 FROM skill_registry",
        [],
        |row| row.get::<_, i64>(0),
    )
}

/// 打开 `user.db` 并保证 `skill_registry` 可用；首次遇到历史
/// `skills.json` 时做一次性导入归档（见模块顶部）。
///
/// 所有 skill_db 读写都必须经由本入口拿连接（借池连接的读路径改调
/// [`ensure_legacy_imported`]），保证"导入先于任何读写"。
pub fn open_skill_conn(user_root: &Path) -> Result<Connection, String> {
    let conn = crate::storage::db::open_user_db(user_root).map_err(open_error)?;
    ensure_legacy_imported(&conn, user_root);
    Ok(conn)
}

fn ensure_legacy_imported(conn: &Connection, user_root: &Path) {
    let _ = crate::storage::legacy_once::run("skills.json", user_root, || {
        import_legacy_skills_json(conn, user_root);
        if user_root.join("skills.json").exists() {
            Err(())
        } else {
            Ok(())
        }
    });
}

fn open_error(e: rusqlite::Error) -> String {
    format!("打开 user.db 失败: {e}")
}

/// 按业务主键 `name` 取单条。
pub fn find_skill_by_name(user_root: &Path, name: &str) -> Result<Option<SkillRow>, String> {
    let conn = open_skill_conn(user_root)?;
    get_skill_by_name(&conn, name).map_err(|e| format!("get skill '{name}': {e}"))
}

/// 列出注册表全部条目（无序；排序留给调用方）。
/// 启用状态等热路径每次都要列一遍，借池里的连接，不每次新开。
pub fn list_skills(user_root: &Path) -> Result<Vec<SkillRow>, String> {
    crate::storage::db::user_db_pool::with_user_db_as(
        user_root,
        |conn| {
            ensure_legacy_imported(conn, user_root);
            let mut stmt = conn
                .prepare(&format!("SELECT {SKILL_COLUMNS} FROM skill_registry"))
                .map_err(|e| format!("prepare list: {e}"))?;
            let rows = stmt
                .query_map([], row_to_skill)
                .map_err(|e| format!("query list: {e}"))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| format!("read list: {e}"))
        },
        open_error,
    )
}

/// 按 `uid` 删除一条 skill（marketplace 卸载路径）；返回被删行的
/// `source_path`（若非空），供调用方延后物理删除目录。不存在时返回 `None`。
#[cfg_attr(feature = "me", allow(dead_code))] // 只有 Skill 市场卸载调，StablEdge Me 已剥（3.12）
pub fn delete_skill_by_uid(user_root: &Path, uid: &str) -> Result<Option<String>, String> {
    delete_skill(user_root, "uid", uid, "delete by uid")
}

/// 按 `name` 删除一条 skill（thirdparty / 本地卸载路径）；返回被删行的
/// `source_path`（若非空），供调用方延后物理删除目录。不存在时返回 `None`。
///
/// 与 [`delete_skill_by_uid`] 同纪律（先查 `source_path` 再 DELETE，物理
/// 删除由调用方在 DB 成功后延后执行）；thirdparty 技能无 uid，只能按 name 删。
pub fn delete_skill_by_name(user_root: &Path, name: &str) -> Result<Option<String>, String> {
    delete_skill(user_root, "name", name, "delete by name")
}

fn delete_skill(
    user_root: &Path,
    column: &str,
    value: &str,
    context: &str,
) -> Result<Option<String>, String> {
    let conn = open_skill_conn(user_root)?;
    let source_path: Option<String> = conn
        .query_row(
            &format!("SELECT source_path FROM skill_registry WHERE {column} = ?1"),
            params![value],
            |row| row.get::<_, String>(0),
        )
        .ok();
    conn.execute(
        &format!("DELETE FROM skill_registry WHERE {column} = ?1"),
        params![value],
    )
    .map_err(|e| format!("{context}: {e}"))?;
    Ok(source_path.filter(|p| !p.is_empty()))
}

/// 清理"本地登记为 marketplace、但已不在远端列表"的孤儿条目。
///
/// 返回 `(删除条数, 待物理删除的 source_path 列表)`——物理 `remove_dir_all`
/// 由调用方在 DB 提交成功后延后执行（原 `skill_sync_now` 的 Step 9 纪律）。
/// 阶段 D 起 `skill_sync_now` 不再拉远端市场清单，本函数只剩单测与未来 GC 切片使用。
#[cfg_attr(not(test), allow(dead_code))]
pub fn remove_marketplace_orphans(
    user_root: &Path,
    remote_uids: &std::collections::HashSet<String>,
) -> Result<(u32, Vec<String>), String> {
    let conn = open_skill_conn(user_root)?;
    let mut stmt = conn
        .prepare("SELECT uid, source_path FROM skill_registry WHERE source = 'marketplace' AND uid != ''")
        .map_err(|e| format!("prepare orphans: {e}"))?;
    let candidates = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| format!("query orphans: {e}"))?
        .collect::<rusqlite::Result<Vec<(String, String)>>>()
        .map_err(|e| format!("read orphans: {e}"))?;
    let mut removed = 0;
    let mut pending_paths = Vec::new();
    for (uid, source_path) in candidates {
        if remote_uids.contains(&uid) {
            continue;
        }
        conn.execute("DELETE FROM skill_registry WHERE uid = ?1", params![uid])
            .map_err(|e| format!("delete orphan '{uid}': {e}"))?;
        if !source_path.is_empty() {
            pending_paths.push(source_path);
        }
        removed += 1;
    }
    Ok((removed, pending_paths))
}

/// 把安装事务确认过的来源写回注册表。Sidecar 只能从目录布局识别
/// builtin/plugin，无法区分用户目录中的 Agent 创建与用户上传。
pub fn set_skill_source(user_root: &Path, name: &str, source: &str) -> Result<(), String> {
    let conn = open_skill_conn(user_root)?;
    let changed = conn
        .execute(
            "UPDATE skill_registry SET source = ?2, is_builtin = 0 WHERE name = ?1",
            params![name, source],
        )
        .map_err(|e| format!("update source for '{name}': {e}"))?;
    if changed == 0 {
        return Err(format!("Skill '{name}' not found after install sync"));
    }
    Ok(())
}
