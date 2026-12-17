//! 技能开关的主体（不带 tauri 类型）：图形版 `skill_db_toggle` 与终端桥 `skill.set_enabled` 共用。
//!
//! 顺序：先写 `skill_registry.enabled`（真源），再把停用名单整批推给 sidecar（降级项，失败只告警：
//! sidecar 下次就绪时会按库重推），最后让负责人清单去抖后重登记（同图形版）。图形版前端另外先调
//! sidecar 的单条 toggle 端点，这里整批推送效果相同。

use rusqlite::params;

use super::db::{codes, open_skill_conn};
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;

/// 只写库：`name` 不存在时返回 `SKILL_DB_OP_FAILED`（消息带「Skill '<name>' not found」）。
pub(crate) fn write_enabled(
    user_root: &std::path::Path,
    name: &str,
    enabled: bool,
) -> CommandResult<()> {
    const OP: &str = "skill_db_toggle";
    let result: Result<(), String> = (|| {
        let conn = open_skill_conn(user_root)?;
        let n = conn
            .execute(
                "UPDATE skill_registry SET enabled = ?2 WHERE name = ?1",
                params![name, i64::from(enabled)],
            )
            .map_err(|e| format!("update enabled: {e}"))?;
        if n == 0 {
            return Err(format!("Skill '{name}' not found"));
        }
        Ok(())
    })();
    result.map_err(|e| SerializableError::new(codes::OP_FAILED, format!("{OP}: {e}")))
}

/// 写库后让清单重登记（图形版命令用：sidecar 由前端自己调 toggle 端点）。
pub(crate) fn toggle_db(state: &AppState, name: &str, enabled: bool) -> CommandResult<()> {
    write_enabled(&state.user_root(), name, enabled)?;
    // 阶段 D：启用状态是负责人清单里的「已启用于 N 台设备」，去抖后同步到 UB 安装记录（团队版）。
    #[cfg(not(feature = "me"))]
    crate::enterprise_skills::inventory::schedule_event_via_host();
    Ok(())
}

/// 终端桥在 [`toggle_db`] 之后调：把停用名单整批推给 sidecar（sidecar 没起来就跳过；失败只告警）。
/// 这一步要走本机 HTTP 并可能重试，调用方别在持着账号写锁时调。
pub(crate) async fn push_disabled(state: &AppState) {
    let generation = *state.sidecar_generation.read().await;
    if let Some(generation) = generation {
        super::enabled_state::sync_disabled_to_sidecar(generation, &state.user_root()).await;
    }
}
