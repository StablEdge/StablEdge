use crate::storage::db::skill_ability_link::{delete_links_for_owner, OWNER_KIND_SKILL};
use crate::storage::db::skill_bundle::remove_member;
use std::path::Path;

/// 单个卸载的注册表收尾：删 registry 行；若有 uuid，同一事务里把它移出合集（成员数归零的合集
/// 一并删除，行为 #7）并删掉它的 carrier 关联。
pub(super) fn commit_uninstall_registry(
    user_root: &Path,
    name: &str,
    skill_uuid: &str,
) -> Result<(), String> {
    let mut conn = crate::commands::skills::db::open_skill_conn(user_root)?;
    let tx = conn
        .transaction()
        .map_err(|error| format!("begin skill uninstall registry transaction: {error}"))?;
    tx.execute("DELETE FROM skill_registry WHERE name=?1", [name])
        .map_err(|error| format!("delete skill registry row: {error}"))?;
    // 卸载在调用本函数前会先把目录移入隔离区并执行 reload_and_sync。
    // stale cleanup 因而通常已经删除了这一行；这里必须是幂等收尾，不能把
    // “已经删除”当成失败，否则每次正常卸载都会恢复隔离目录并假装失败。
    if !skill_uuid.trim().is_empty() {
        remove_member(&tx, skill_uuid).map_err(|error| format!("remove bundle member: {error}"))?;
        delete_links_for_owner(&tx, OWNER_KIND_SKILL, skill_uuid)
            .map_err(|error| format!("delete skill links: {error}"))?;
    }
    tx.commit()
        .map_err(|error| format!("commit skill uninstall registry: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::skill_ability_link::{
        insert_link, links_for_owner, SkillAbilityLink, ORIGIN_DECLARED, TARGET_KIND_CLI,
    };
    use crate::storage::db::skill_bundle::{
        assign_member, get_bundle, insert_bundle, members_of, SkillBundleMemberRecord,
        SkillBundleRecord, BUNDLE_KIND_DIRECTORY,
    };

    #[test]
    fn uninstall_registry_commit_accepts_row_already_removed_by_sync() {
        let root = tempfile::tempdir().unwrap();
        crate::commands::skills::db::open_skill_conn(root.path()).unwrap();

        commit_uninstall_registry(root.path(), "already-removed", "").unwrap();
    }

    #[test]
    fn uninstall_last_member_removes_bundle_and_links() {
        let root = tempfile::tempdir().unwrap();
        let conn = crate::commands::skills::db::open_skill_conn(root.path()).unwrap();
        insert_bundle(
            &conn,
            &SkillBundleRecord {
                bundle_id: "b1".into(),
                name: "pack".into(),
                kind: BUNDLE_KIND_DIRECTORY.into(),
                source_type: "local_directory".into(),
                source_ref: String::new(),
                installed_at: 1,
                updated_at: 1,
            },
        )
        .unwrap();
        for (uuid, name) in [("u1", "one"), ("u2", "two")] {
            assign_member(
                &conn,
                &SkillBundleMemberRecord {
                    bundle_id: "b1".into(),
                    skill_uuid: uuid.into(),
                    skill_name: name.into(),
                },
            )
            .unwrap();
        }
        insert_link(
            &conn,
            &SkillAbilityLink {
                owner_kind: OWNER_KIND_SKILL.into(),
                owner_id: "u1".into(),
                target_kind: TARGET_KIND_CLI.into(),
                target_ref: "gh".into(),
                origin: ORIGIN_DECLARED.into(),
                created_at: 1,
            },
        )
        .unwrap();
        drop(conn);

        commit_uninstall_registry(root.path(), "one", "u1").unwrap();
        let conn = crate::commands::skills::db::open_skill_conn(root.path()).unwrap();
        assert_eq!(members_of(&conn, "b1").unwrap().len(), 1);
        assert!(links_for_owner(&conn, OWNER_KIND_SKILL, "u1")
            .unwrap()
            .is_empty());
        drop(conn);

        commit_uninstall_registry(root.path(), "two", "u2").unwrap();
        let conn = crate::commands::skills::db::open_skill_conn(root.path()).unwrap();
        assert!(get_bundle(&conn, "b1").unwrap().is_none());
    }
}
