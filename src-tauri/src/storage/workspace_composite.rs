//! 多项目联调组（workspace.kind = composite）CRUD 与约束校验。
//!
//! 结构决策（见 docs/多项目联调模式.md D1–D5）：
//! - 联调组是一行 `workspace`（kind=composite，`path` 存排序第一项 path 兼容旧读取），
//!   成员清单在 `workspace_member` 表（行级 SQL 见 `db::workspace_member`）；
//! - 成员必须是已登记的 workspace（kind 等环境元数据单一来源在成员行）；
//! - 成员按 position 平级排序；成员数在 [COMPOSITE_MIN_MEMBERS,
//!   COMPOSITE_MAX_MEMBERS]、成员名（跨根别名左部）组内唯一且不含
//!   分隔符字符。

use super::db::constants::{
    COMPOSITE_MAX_MEMBERS, COMPOSITE_MEMBER_NAME_FORBIDDEN_CHARS, COMPOSITE_MEMBER_NAME_MAX_CHARS,
    COMPOSITE_MEMBER_NAME_MIN_CHARS, COMPOSITE_MIN_MEMBERS, COMPOSITE_ROLE_DESCRIPTION_MAX_CHARS,
    WORKSPACE_KIND_COMPOSITE, WORKSPACE_KIND_LOCAL, WORKSPACE_KIND_SSH,
};
use super::db::{
    member_insert, members_delete_for_composite, members_list, open_user_db, workspace_get,
    workspace_set_path, workspace_upsert, WorkspaceMemberRow, WorkspaceRow,
};
use chrono::Utc;
use std::path::Path;
use uuid::Uuid;

/// 创建联调组时的成员声明（来自向导 / Tauri command）。
#[derive(Debug, Clone)]
pub struct CompositeMemberSpec {
    /// 已登记成员 workspace 的 uuid。
    pub workspace_uuid: String,
    /// 成员名（跨根别名左部）；`None` 时取成员 workspace 的登记名。
    pub name: Option<String>,
    /// 职责描述（进 scope hint，供 Agent 路由到正确项目）。
    pub role_description: String,
}

/// 校验失败的结构化原因（命令层映射到 `WORKSPACE_COMPOSITE_MEMBER_INVALID`）。
fn invalid(reason: impl Into<String>) -> String {
    reason.into()
}

pub(crate) fn validate_member_name(name: &str) -> Result<(), String> {
    let chars = name.chars().count();
    if chars < COMPOSITE_MEMBER_NAME_MIN_CHARS {
        return Err(invalid(format!(
            "成员名 '{name}' 过短（最少 {COMPOSITE_MEMBER_NAME_MIN_CHARS} 个字符，\
             以避免与 Windows 盘符别名歧义）"
        )));
    }
    if chars > COMPOSITE_MEMBER_NAME_MAX_CHARS {
        return Err(invalid(format!(
            "成员名 '{name}' 过长（最多 {COMPOSITE_MEMBER_NAME_MAX_CHARS} 个字符）"
        )));
    }
    if name
        .chars()
        .any(|c| COMPOSITE_MEMBER_NAME_FORBIDDEN_CHARS.contains(&c))
    {
        return Err(invalid(format!(
            "成员名 '{name}' 含非法字符（禁止 : / \\，避免别名 '成员名:/相对路径' 解析歧义）"
        )));
    }
    Ok(())
}

fn validate_specs(specs: &[CompositeMemberSpec]) -> Result<(), String> {
    if specs.len() < COMPOSITE_MIN_MEMBERS {
        return Err(invalid(format!(
            "联调组至少需要 {COMPOSITE_MIN_MEMBERS} 个成员项目"
        )));
    }
    if specs.len() > COMPOSITE_MAX_MEMBERS {
        return Err(invalid(format!(
            "联调组最多 {COMPOSITE_MAX_MEMBERS} 个成员项目"
        )));
    }
    for spec in specs {
        if spec.role_description.chars().count() > COMPOSITE_ROLE_DESCRIPTION_MAX_CHARS {
            return Err(invalid(format!(
                "职责描述过长（最多 {COMPOSITE_ROLE_DESCRIPTION_MAX_CHARS} 个字符）"
            )));
        }
    }
    Ok(())
}

/// 把成员声明解析成待落库的成员行，并返回排序第一项的 path（组 workspace 的 `path`）。
///
/// `member_path` / `member_name` 是解析用快照，这里每次都从成员 workspace 的当前行重取：
/// 创建与改成员走同一条路径，改一次成员顺带把过期快照（成员被改名 / 换目录）刷新掉。
fn resolve_members(
    conn: &rusqlite::Connection,
    composite_uuid: &str,
    specs: &[CompositeMemberSpec],
) -> Result<(Vec<WorkspaceMemberRow>, std::path::PathBuf), String> {
    let mut members: Vec<WorkspaceMemberRow> = Vec::with_capacity(specs.len());
    let mut first_path = None;
    let mut seen_names: Vec<String> = Vec::with_capacity(specs.len());
    let mut seen_uuids: Vec<String> = Vec::with_capacity(specs.len());
    for (position, spec) in specs.iter().enumerate() {
        let row = workspace_get(conn, &spec.workspace_uuid)
            .map_err(|e| format!("lookup member: {e}"))?
            .ok_or_else(|| invalid(format!("成员项目不存在: {}", spec.workspace_uuid)))?;
        if !matches!(row.kind.as_str(), WORKSPACE_KIND_LOCAL | WORKSPACE_KIND_SSH) {
            return Err(invalid(format!(
                "成员 '{}' 类型为 {}；联调组成员只能是本地或 SSH 项目",
                row.name, row.kind
            )));
        }
        // 同一项目进两次会撞主键，报错发生在事务中途——先在这里拦掉，错误话术也更像人话。
        if seen_uuids.contains(&row.uuid) {
            return Err(invalid(format!("成员项目 '{}' 重复出现在清单里", row.name)));
        }
        seen_uuids.push(row.uuid.clone());
        let member_name = spec.name.clone().unwrap_or_else(|| row.name.clone());
        validate_member_name(&member_name)?;
        if seen_names
            .iter()
            .any(|n| n.eq_ignore_ascii_case(&member_name))
        {
            return Err(invalid(format!(
                "成员名 '{member_name}' 在联调组内重复；请为成员指定不同名称"
            )));
        }
        seen_names.push(member_name.clone());
        if position == 0 {
            first_path = Some(row.path.clone());
        }
        members.push(WorkspaceMemberRow {
            composite_uuid: composite_uuid.to_string(),
            member_uuid: row.uuid,
            member_path: row.path,
            member_name,
            role_description: spec.role_description.trim().to_string(),
            // v21 兼容列：产品语义已取消主/副项目，仅把排序第一项标 1，
            // 供旧版本读取；新代码统一以 position 顺序为准。
            is_primary: position == 0,
            position: position as i64,
        });
    }
    let first_path = first_path.ok_or_else(|| invalid("联调组缺少成员项目"))?;
    Ok((members, first_path))
}

/// 创建联调组：校验成员声明 → 生成组 workspace 行（path=排序第一项）→ 落成员表。
///
/// 全程单事务；任何成员非法（不存在 / 非 local/ssh 项目 / 重名）都整体失败。
pub fn create_composite(
    user_root: &Path,
    name: &str,
    specs: Vec<CompositeMemberSpec>,
) -> Result<WorkspaceRow, String> {
    if name.trim().is_empty() {
        return Err(invalid("联调组名称不能为空"));
    }
    validate_specs(&specs)?;

    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;

    // 解析成员：uuid → 已登记 workspace 行。联调的核心价值是跨主机协作，
    // 因此 local / ssh 都是合法成员；composite 不允许嵌套。
    let composite_uuid = Uuid::new_v4().to_string();
    let (members, first_path) = resolve_members(&conn, &composite_uuid, &specs)?;
    let now = Utc::now().to_rfc3339();
    let composite = WorkspaceRow {
        uuid: composite_uuid,
        // 兼容旧读取 active_workspace.path；不代表该成员拥有“主项目”地位。
        path: first_path,
        name: name.trim().to_string(),
        created_at: now.clone(),
        last_opened_at: now,
        is_pinned: false,
        kind: WORKSPACE_KIND_COMPOSITE.to_string(),
        ssh_profile_id: None,
        sort_order: None,
        archived_at: None,
    };
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("begin composite tx: {e}"))?;
    workspace_upsert(&tx, &composite).map_err(|e| format!("insert composite: {e}"))?;
    crate::storage::db::workspace_order::workspace_place_at_segment_top(&tx, &composite.uuid)
        .map_err(|e| format!("order composite: {e}"))?;
    for member in &members {
        member_insert(&tx, member).map_err(|e| format!("insert member: {e}"))?;
    }
    tx.commit().map_err(|e| format!("commit composite: {e}"))?;
    Ok(composite)
}

/// 整体替换联调组成员：校验 → 清空旧成员 → 落新成员 → 同步组 `path`。
///
/// 成员是可以改的——项目做着做着多接一个服务、或某个服务不再参与联调，都不该逼用户删组重
/// 建（重建会连带丢掉挂在组上的对话）。这里复用创建时那套校验与解析，因此约束完全一致：
/// 成员数、别名唯一、不能嵌套联调组。
///
/// 组 workspace 的 `path` 跟着排序第一项走，与创建时同一套规则，旧版本按 `path` 读取
/// 激活目录时不会指到一个已经被移出组的项目上。
pub fn replace_composite_members(
    user_root: &Path,
    composite_uuid: &str,
    specs: Vec<CompositeMemberSpec>,
) -> Result<WorkspaceRow, String> {
    validate_specs(&specs)?;

    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let existing = workspace_get(&conn, composite_uuid)
        .map_err(|e| format!("lookup composite: {e}"))?
        .ok_or_else(|| invalid(format!("联调组不存在: {composite_uuid}")))?;
    if existing.kind != WORKSPACE_KIND_COMPOSITE {
        return Err(invalid(format!(
            "项目 '{}' 不是联调组，无法编辑成员",
            existing.name
        )));
    }

    let (members, first_path) = resolve_members(&conn, composite_uuid, &specs)?;
    let updated = WorkspaceRow {
        path: first_path,
        ..existing
    };

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("begin composite tx: {e}"))?;
    members_delete_for_composite(&tx, composite_uuid).map_err(|e| format!("clear members: {e}"))?;
    for member in &members {
        member_insert(&tx, member).map_err(|e| format!("insert member: {e}"))?;
    }
    workspace_set_path(&tx, composite_uuid, &updated.path)
        .map_err(|e| format!("update composite path: {e}"))?;
    tx.commit().map_err(|e| format!("commit composite: {e}"))?;
    Ok(updated)
}

/// 列出联调组成员（position 升序）。非 composite uuid 返回空。
pub fn composite_members(
    user_root: &Path,
    composite_uuid: &str,
) -> Result<Vec<WorkspaceMemberRow>, String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    members_list(&conn, composite_uuid).map_err(|e| format!("list members: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::workspace_ops::register_workspace;
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn spec(uuid: &str) -> CompositeMemberSpec {
        CompositeMemberSpec {
            workspace_uuid: uuid.to_string(),
            name: None,
            role_description: format!("{uuid} 职责"),
        }
    }

    fn register(user_root: &Path, dir: &Path, name: &str) -> String {
        register_workspace(user_root, dir.to_path_buf(), Some(name.to_string()))
            .unwrap()
            .uuid
    }

    fn register_ssh(user_root: &Path, path: &str, name: &str) -> String {
        let conn = open_user_db(user_root).unwrap();
        let uuid = Uuid::new_v4().to_string();
        workspace_upsert(
            &conn,
            &WorkspaceRow {
                uuid: uuid.clone(),
                path: path.into(),
                name: name.to_string(),
                created_at: "1".into(),
                last_opened_at: "1".into(),
                is_pinned: false,
                kind: WORKSPACE_KIND_SSH.to_string(),
                ssh_profile_id: Some(format!("profile-{name}")),
                sort_order: None,
                archived_at: None,
            },
        )
        .unwrap();
        uuid
    }

    #[test]
    fn create_composite_persists_group_and_members() {
        let user_root = tempdir().unwrap();
        let a = tempdir().unwrap();
        let b = tempdir().unwrap();
        let ua = register(user_root.path(), a.path(), "frontend");
        let ub = register(user_root.path(), b.path(), "backend");

        let row =
            create_composite(user_root.path(), "支付联调", vec![spec(&ua), spec(&ub)]).unwrap();
        assert_eq!(row.kind, WORKSPACE_KIND_COMPOSITE);
        // 组 path = 排序第一项 path（兼容旧读取）。
        assert_eq!(row.path, a.path());

        let members = composite_members(user_root.path(), &row.uuid).unwrap();
        assert_eq!(members.len(), 2);
        assert!(members[0].is_primary); // 仅兼容列：position=0
        assert_eq!(members[0].member_name, "frontend");
        assert_eq!(members[1].member_name, "backend");
        assert_eq!(members[1].role_description, format!("{ub} 职责"));
    }

    #[test]
    fn create_composite_rejects_bad_specs() {
        let user_root = tempdir().unwrap();
        let a = tempdir().unwrap();
        let b = tempdir().unwrap();
        let ua = register(user_root.path(), a.path(), "frontend");
        let ub = register(user_root.path(), b.path(), "backend");

        // 少于 2 个成员。
        assert!(create_composite(user_root.path(), "g", vec![spec(&ua)]).is_err());
        // 成员不存在。
        assert!(
            create_composite(user_root.path(), "g", vec![spec(&ua), spec("missing-uuid")]).is_err()
        );
        // 成员名重复（大小写不敏感）。
        let mut dup_a = spec(&ua);
        dup_a.name = Some("Svc".into());
        let mut dup_b = spec(&ub);
        dup_b.name = Some("svc".into());
        assert!(create_composite(user_root.path(), "g", vec![dup_a, dup_b]).is_err());
        // 成员名非法：过短（盘符歧义）与含分隔符。
        let mut short = spec(&ua);
        short.name = Some("C".into());
        assert!(create_composite(user_root.path(), "g", vec![short, spec(&ub)]).is_err());
        let mut slashed = spec(&ua);
        slashed.name = Some("a/b".into());
        assert!(create_composite(user_root.path(), "g", vec![slashed, spec(&ub)]).is_err());
    }

    #[test]
    fn composite_rejects_nested_composite_member() {
        let user_root = tempdir().unwrap();
        let a = tempdir().unwrap();
        let b = tempdir().unwrap();
        let ua = register(user_root.path(), a.path(), "frontend");
        let ub = register(user_root.path(), b.path(), "backend");
        let group = create_composite(user_root.path(), "g1", vec![spec(&ua), spec(&ub)]).unwrap();

        // 联调组不能作为另一个联调组的成员。
        let err = create_composite(user_root.path(), "g2", vec![spec(&group.uuid), spec(&ub)])
            .unwrap_err();
        assert!(err.contains("本地或 SSH 项目"), "err: {err}");
    }

    #[test]
    fn replace_members_swaps_membership_and_syncs_group_path() {
        let user_root = tempdir().unwrap();
        let a = tempdir().unwrap();
        let b = tempdir().unwrap();
        let c = tempdir().unwrap();
        let ua = register(user_root.path(), a.path(), "frontend");
        let ub = register(user_root.path(), b.path(), "backend");
        let uc = register(user_root.path(), c.path(), "gateway");

        let group =
            create_composite(user_root.path(), "支付联调", vec![spec(&ua), spec(&ub)]).unwrap();

        // 换人 + 换顺序：backend 出局、gateway 进来并排到第一位。
        let updated =
            replace_composite_members(user_root.path(), &group.uuid, vec![spec(&uc), spec(&ua)])
                .unwrap();

        let members = composite_members(user_root.path(), &group.uuid).unwrap();
        assert_eq!(members.len(), 2);
        assert_eq!(members[0].member_name, "gateway");
        assert_eq!(members[1].member_name, "frontend");
        // position 与兼容列跟着新顺序重排，没有留下旧成员的残行。
        assert_eq!(members[0].position, 0);
        assert!(members[0].is_primary);
        assert!(!members[1].is_primary);
        // 组 path 跟着排序第一项走，名称与置顶等其它字段原样保留。
        assert_eq!(updated.path, c.path());
        assert_eq!(updated.name, "支付联调");
        assert_eq!(updated.created_at, group.created_at);
    }

    #[test]
    fn replace_members_refreshes_stale_snapshots() {
        use crate::storage::workspace_ops::rename_workspace;

        let user_root = tempdir().unwrap();
        let a = tempdir().unwrap();
        let b = tempdir().unwrap();
        let ua = register(user_root.path(), a.path(), "frontend");
        let ub = register(user_root.path(), b.path(), "backend");
        let group = create_composite(user_root.path(), "g", vec![spec(&ua), spec(&ub)]).unwrap();

        // 成员项目改名后，组里的别名快照会过期；改一次成员应当顺带刷新。
        rename_workspace(user_root.path(), &ua, "web").unwrap();
        replace_composite_members(user_root.path(), &group.uuid, vec![spec(&ua), spec(&ub)])
            .unwrap();

        let members = composite_members(user_root.path(), &group.uuid).unwrap();
        assert_eq!(members[0].member_name, "web");
    }

    #[test]
    fn replace_members_rejects_bad_input_without_touching_existing() {
        let user_root = tempdir().unwrap();
        let a = tempdir().unwrap();
        let b = tempdir().unwrap();
        let ua = register(user_root.path(), a.path(), "frontend");
        let ub = register(user_root.path(), b.path(), "backend");
        let group = create_composite(user_root.path(), "g", vec![spec(&ua), spec(&ub)]).unwrap();

        // 少于下限、目标不是联调组、同一项目重复进组：全都拒绝。
        assert!(replace_composite_members(user_root.path(), &group.uuid, vec![spec(&ua)]).is_err());
        assert!(
            replace_composite_members(user_root.path(), &ua, vec![spec(&ua), spec(&ub)]).is_err()
        );
        assert!(replace_composite_members(
            user_root.path(),
            &group.uuid,
            vec![spec(&ua), spec(&ua)]
        )
        .is_err());

        // 失败不能留下半截状态：原成员原封不动。
        let members = composite_members(user_root.path(), &group.uuid).unwrap();
        assert_eq!(members.len(), 2);
        assert_eq!(members[0].member_name, "frontend");
        assert_eq!(members[1].member_name, "backend");
    }

    #[test]
    fn create_composite_accepts_local_and_ssh_members() {
        let user_root = tempdir().unwrap();
        let local = tempdir().unwrap();
        let local_uuid = register(user_root.path(), local.path(), "desktop");
        let ssh_uuid = register_ssh(user_root.path(), "/srv/api", "api");

        let group = create_composite(
            user_root.path(),
            "跨主机联调",
            vec![spec(&local_uuid), spec(&ssh_uuid)],
        )
        .unwrap();
        let members = composite_members(user_root.path(), &group.uuid).unwrap();
        assert_eq!(members.len(), 2);
        assert_eq!(members[1].member_path, PathBuf::from("/srv/api"));
    }
}
