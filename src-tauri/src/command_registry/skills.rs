//! `skills` 领域命令注册（覆盖 `skills`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! skills_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            // skills/sync.rs（P1-1b 第 9 步 → P7-5 拆到 commands/skills/sync.rs：
            // skill_sync_* / skill_marketplace_* 两个语义正交 IPC 域，错误码分别
            // 为 SKILL_SYNC_OP_FAILED / SKILL_MARKETPLACE_OP_FAILED）
            crate::commands::skills::sync::skill_sync_now,
            crate::commands::skills::sync::skill_sync_from_sidecar,
            // 企业 Skill 与 Skill 市场都在 UB 上，只属于团队版（StablEdge Me 3.12）
            #[cfg(not(feature = "me"))]
            crate::commands::skills::enterprise::skill_enterprise_catalog,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::enterprise::skill_enterprise_sync,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::enterprise::skill_enterprise_installed,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::enterprise::skill_enterprise_install,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::enterprise::skill_enterprise_uninstall,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::enterprise::skill_enterprise_set_update_policy,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::enterprise::skill_enterprise_inventory_sync,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::enterprise::skill_enterprise_registrations,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::enterprise::skill_enterprise_publish,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::enterprise::skill_enterprise_delete,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::enterprise::skill_enterprise_detach,
            crate::commands::skills::install::skill_install_context,
            crate::commands::skills::install::skill_install_preview,
            crate::commands::skills::install::skill_install_commit,
            crate::commands::skills::install::skill_install_uninstall,
            crate::commands::skills::install::skill_install_rescan,
            crate::commands::skills::bundle::skill_install_commit_many,
            crate::commands::skills::bundle::skill_bundle_list,
            crate::commands::skills::bundle::skill_bundle_set_enabled,
            crate::commands::skills::bundle::skill_bundle_uninstall,
            crate::commands::skills::bundle::skill_bundle_create,
            crate::commands::skills::bundle::skill_bundle_add_members,
            crate::commands::skills::bundle::skill_bundle_rename,
            crate::commands::skills::bundle::skill_bundle_remove_members,
            crate::commands::skills::bundle::skill_bundle_dissolve,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::marketplace::skill_marketplace_browse,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::marketplace::skill_marketplace_install,
            #[cfg(not(feature = "me"))]
            crate::commands::skills::marketplace::skill_marketplace_uninstall,
            // skills/thirdparty.rs（skills.sh 第三方库通道：用户显式安装 / 卸载
            // 通道后，才允许搜索 skills.sh 与安装单个 thirdparty skill）
            crate::commands::skills::thirdparty::skill_thirdparty_provider_status,
            crate::commands::skills::thirdparty::skill_thirdparty_provider_install,
            crate::commands::skills::thirdparty::skill_thirdparty_provider_uninstall,
            crate::commands::skills::thirdparty::skill_thirdparty_search,
            crate::commands::skills::thirdparty::skill_thirdparty_install,
            crate::commands::skills::thirdparty::skill_thirdparty_uninstall,
            // skills/db.rs：skill_db_* 保持 SKILL_DB_OP_FAILED 单 code；存储真源为 user.db 的
            // skill_registry 表（v10 起，遗留 skills.json 首次打开时一次性导入归档）；upsert_skill /
            // list_skills / delete_skill_by_uid / remove_marketplace_orphans / remove_stale_sidecar_rows
            // 仍 `pub`，由 skills::sync / skills::marketplace / skills::sidecar_pull 跨子模块复用
            crate::commands::skills::db::skill_db_list,
            crate::commands::skills::db::skill_db_toggle,
            crate::commands::skills::db::skill_db_record_usage,
            crate::commands::skills::db::skill_db_record_usage_batch,
            crate::commands::skills::db::skill_db_set_custom_name,
            // power_pack（0.4.5 功力包，user.db v68）：清单增删改查与导入导出，错误码 POWER_PACK_*
            crate::commands::power_pack::crud::power_pack_list,
            crate::commands::power_pack::crud::power_pack_save,
            crate::commands::power_pack::crud::power_pack_set_pinned,
            crate::commands::power_pack::crud::power_pack_delete,
            crate::commands::power_pack::crud::power_pack_duplicate,
            crate::commands::power_pack::transfer::power_pack_export_build,
            crate::commands::power_pack::transfer::power_pack_import_preview,
            crate::commands::power_pack::transfer::power_pack_import_commit,
        ] $($rest!),*)
    };
}
