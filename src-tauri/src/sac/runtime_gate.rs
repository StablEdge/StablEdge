//! 插件声明的 AI 运行时（`ai_runtime`）在 SAC 开着时拒装。
//!
//! 安装流程（`ai_runtime/install.rs`：venv → uv → uv python → uv sync / pip）要在本机现装 Python 环境和
//! 一整套第三方扩展模块，SAC 开着时装完加载也会被拦，所以在流程开始之前就失败，免得白下几个 GB。
//! 评估模式、关闭、不适用都照常装。按「声明了 `ai_runtime`」这项能力生效，调用点在
//! `commands/plugins/ai_runtime.rs` 的 `runtime.install`，只有通过规格解析的插件能走到那里。

use super::codes::{SAC_RUNTIME_INSTALL_BLOCKED, SAC_RUNTIME_INSTALL_BLOCKED_MESSAGE};
use super::SacState;
use crate::commands::error::{CommandResult, SerializableError};

/// 状态由调用方传入（生产传 [`super::current`]），单测不读注册表。
pub fn ensure_runtime_installable(state: SacState) -> CommandResult<()> {
    if state.blocks_new_modules() {
        return Err(SerializableError::new(
            SAC_RUNTIME_INSTALL_BLOCKED,
            SAC_RUNTIME_INSTALL_BLOCKED_MESSAGE,
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_is_refused_only_when_sac_is_on() {
        let error = ensure_runtime_installable(SacState::On).expect_err("blocked");
        assert_eq!(error.code, SAC_RUNTIME_INSTALL_BLOCKED);
        assert!(!error.retryable);
        for state in [
            SacState::Off,
            SacState::Evaluation,
            SacState::Unknown,
            SacState::NotApplicable,
        ] {
            assert!(ensure_runtime_installable(state).is_ok(), "{state:?}");
        }
    }
}
