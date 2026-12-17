//! `user.db` 迁移链：逐版本推进；需要读表结构的条件迁移与列级 repair 在 `steps.rs`。

use super::sql::*;
use super::*;

mod steps;

use steps::{migrate_v25_to_v26, migrate_v32_to_v33, migrate_v44_to_v45, migrate_v6_to_v7};

/// 从 `current` 逐步迁移到 `target`。步骤只追加、不改写，因此截止到历史版本号的
/// 前缀链即该版本发布时写出的 schema；升级样本矩阵依赖这一不变量构造历史库。
///
/// 每一步连同推进版本号都是一个事务：v28 之前的步骤本身不开事务，经 `atomic`
/// （`migration::migrate_step_atomically`）包一层 IMMEDIATE 事务；v28 起的步骤自带事务（含 v33 / v45），
/// 直接调用、不再外套一层（SQLite 不支持嵌套 BEGIN）。v34 / v36–v41 只写版本号，同样包一层。
///
/// v3 / v5 / v6 / v9 / v12（及 v22）是纯 ALTER ADD COLUMN：0.4.4 不在事务里跑它们，中途被打断
/// 的库已经有前几列，故经 `add_columns` 逐条探测、跳过已有的列，最终 schema 与原 SQL 一致。
pub(super) fn migrate_user_db(
    conn: &Connection,
    current: u32,
    target: u32,
) -> rusqlite::Result<()> {
    use crate::storage::db::enterprise_skill_schema::migrate_legacy_noop;
    use crate::storage::db::migration::execute_batch_skipping_existing_columns as add_columns;
    use crate::storage::db::migration::migrate_step_atomically as atomic;
    use crate::storage::db::{agent_output_schema, phase_a_schema, plugin_schema, quota_schema};
    let step = |version: u32| current < version && version <= target;
    if step(1) {
        atomic(conn, 1, |tx| tx.execute_batch(MIGRATE_V0_TO_V1))?;
    }
    if step(2) {
        atomic(conn, 2, |tx| tx.execute_batch(MIGRATE_V1_TO_V2))?;
    }
    if step(3) {
        atomic(conn, 3, |tx| add_columns(tx, MIGRATE_V2_TO_V3))?;
    }
    if step(4) {
        atomic(conn, 4, |tx| tx.execute_batch(MIGRATE_V3_TO_V4))?;
    }
    if step(5) {
        atomic(conn, 5, |tx| add_columns(tx, MIGRATE_V4_TO_V5))?;
    }
    if step(6) {
        atomic(conn, 6, |tx| add_columns(tx, MIGRATE_V5_TO_V6))?;
    }
    if step(7) {
        atomic(conn, 7, migrate_v6_to_v7)?;
    }
    if step(8) {
        atomic(conn, 8, |tx| tx.execute_batch(MIGRATE_V7_TO_V8))?;
    }
    if step(9) {
        atomic(conn, 9, |tx| add_columns(tx, MIGRATE_V8_TO_V9))?;
    }
    if step(10) {
        atomic(conn, 10, |tx| tx.execute_batch(MIGRATE_V9_TO_V10))?;
    }
    if step(11) {
        atomic(conn, 11, |tx| tx.execute_batch(MIGRATE_V10_TO_V11))?;
    }
    if step(12) {
        atomic(conn, 12, |tx| add_columns(tx, MIGRATE_V11_TO_V12))?;
    }
    if step(13) {
        atomic(conn, 13, plugin_schema::migrate_v12_to_v13)?;
    }
    if step(14) {
        atomic(conn, 14, plugin_schema::migrate_v13_to_v14)?;
    }
    if step(15) {
        atomic(conn, 15, agent_output_schema::migrate_v14_to_v15)?;
    }
    if step(16) {
        atomic(conn, 16, plugin_schema::migrate_v15_to_v16)?;
    }
    if step(17) {
        atomic(conn, 17, plugin_schema::migrate_v16_to_v17)?;
    }
    if step(18) {
        atomic(conn, 18, |tx| tx.execute_batch(MIGRATE_V17_TO_V18))?;
    }
    if step(19) {
        atomic(conn, 19, agent_output_schema::migrate_v18_to_v19)?;
    }
    if step(20) {
        atomic(conn, 20, plugin_schema::migrate_v19_to_v20)?;
    }
    if step(21) {
        atomic(conn, 21, |tx| tx.execute_batch(MIGRATE_V20_TO_V21))?;
    }
    if step(22) {
        atomic(conn, 22, plugin_schema::migrate_v21_to_v22)?;
    }
    if step(23) {
        atomic(conn, 23, phase_a_schema::migrate_v22_to_v23)?;
    }
    if step(24) {
        atomic(conn, 24, quota_schema::migrate_v23_to_v24)?;
    }
    if step(25) {
        atomic(conn, 25, quota_schema::migrate_v24_to_v25)?;
    }
    if step(26) {
        atomic(conn, 26, migrate_v25_to_v26)?;
    }
    if step(27) {
        atomic(conn, 27, |tx| tx.execute_batch(MIGRATE_V26_TO_V27))?;
    }
    if step(28) {
        crate::storage::db::memory_schema::migrate_v27_to_v28(conn)?;
    }
    if step(29) {
        crate::storage::db::rule_proposal_schema::migrate_v28_to_v29(conn)?;
    }
    if step(30) {
        crate::storage::db::rule_proposal_schema::migrate_v29_to_v30(conn)?;
    }
    if step(31) {
        crate::storage::db::rule_proposal_schema::migrate_v30_to_v31(conn)?;
    }
    if step(32) {
        crate::storage::db::memory_schema::migrate_v31_to_v32(conn)?;
    }
    if step(33) {
        migrate_v32_to_v33(conn)?;
    }
    // v34 / v36–v41 曾是旧企业 Skill 数据面；旧实现已整体删除，这些步骤只推进版本号，
    // 由 v42 统一 DROP 旧表并建新表（全新库因此不会先建旧表再删）。
    if step(34) {
        atomic(conn, 34, |tx| migrate_legacy_noop(tx, 34))?;
    }
    if step(35) {
        crate::storage::db::terminal_history_schema::migrate_v34_to_v35(conn)?;
    }
    for legacy in 36..=41 {
        if step(legacy) {
            atomic(conn, legacy, |tx| migrate_legacy_noop(tx, legacy))?;
        }
    }
    if step(42) {
        crate::storage::db::enterprise_skill_schema::migrate_v41_to_v42(conn)?;
    }
    if step(43) {
        crate::storage::db::enterprise_skill_schema::migrate_v42_to_v43(conn)?;
    }
    if step(44) {
        crate::storage::db::enterprise_skill_schema::migrate_v43_to_v44(conn)?;
    }
    if step(45) {
        migrate_v44_to_v45(conn)?;
    }
    if step(46) {
        crate::storage::db::plugin_schema::migrate_v45_to_v46(conn)?;
    }
    if step(47) {
        crate::storage::db::plugin_schema::migrate_v46_to_v47(conn)?;
    }
    if step(48) {
        crate::storage::db::credential_schema::migrate_v47_to_v48(conn)?;
    }
    if step(49) {
        crate::storage::db::thread_content::migrate_v48_to_v49(conn)?;
    }
    if step(50) {
        crate::storage::db::memory_kind_schema::migrate_v49_to_v50(conn)?;
    }
    if step(51) {
        crate::storage::db::context_cycle::migrate_v50_to_v51(conn)?;
    }
    if step(52) {
        crate::storage::db::turn_interrupt::migrate_v51_to_v52(conn)?;
    }
    if step(53) {
        crate::storage::db::subagent_sandbox::migrate_v52_to_v53(conn)?;
    }
    if step(54) {
        crate::storage::db::subagent_branch::migrate_v53_to_v54(conn)?;
    }
    if step(55) {
        crate::storage::db::subagent_idle::migrate_v54_to_v55(conn)?;
    }
    if step(56) {
        crate::storage::db::peer_message::migrate_v55_to_v56(conn)?;
    }
    if step(57) {
        crate::storage::db::subagent_branch_v57::migrate_v56_to_v57(conn)?;
    }
    if step(58) {
        crate::storage::db::thread_memory::migrate_v57_to_v58(conn)?;
    }
    if step(59) {
        crate::storage::db::workspace_order::migrate_v58_to_v59(conn)?;
    }
    if step(60) {
        crate::storage::db::mcp_schema::migrate_v59_to_v60(conn)?;
    }
    if step(61) {
        crate::storage::db::thread_link::migrate_v60_to_v61(conn)?;
    }
    if step(crate::storage::db::thread_question::SCHEMA_VERSION_THREAD_QUESTION) {
        crate::storage::db::thread_question::migrate_v61_to_v62(conn)?;
    }
    if step(crate::storage::db::thread_error_notice::SCHEMA_VERSION_THREAD_ERROR_NOTICE) {
        crate::storage::db::thread_error_notice::migrate_v62_to_v63(conn)?;
    }
    if step(crate::storage::db::skill_bundle::SCHEMA_VERSION_SKILL_BUNDLE) {
        crate::storage::db::skill_bundle::migrate_v63_to_v64(conn)?;
    }
    if step(crate::storage::db::thread_schedule::SCHEMA_VERSION_THREAD_SCHEDULE) {
        crate::storage::db::thread_schedule::migrate_v64_to_v65(conn)?;
    }
    if step(crate::storage::db::secret_env_group_schema::SCHEMA_VERSION_SECRET_ENV_GROUP) {
        crate::storage::db::secret_env_group_schema::migrate_v65_to_v66(conn)?;
    }
    if step(crate::storage::db::plugin_agent_run_schema::SCHEMA_VERSION_PLUGIN_AGENT_RUN) {
        crate::storage::db::plugin_agent_run_schema::migrate_v66_to_v67(conn)?;
    }
    if step(crate::storage::db::power_pack_schema::SCHEMA_VERSION_POWER_PACK) {
        crate::storage::db::power_pack_schema::migrate_v67_to_v68(conn)?;
    }
    Ok(())
}
