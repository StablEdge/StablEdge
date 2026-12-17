//! 创作模式开关：设置里关着时，打开工程授权与启动预览都直接拒绝。
//! 抽成纯函数，让「关着时启动不了」能脱离 `AppState` 单测。

use crate::commands::error::SerializableError;

use super::service::STUDIO_DISABLED;

pub(super) const STUDIO_DISABLED_MESSAGE: &str = "Plugin Studio is disabled in settings";

/// `enabled` 取自用户配置的 `plugin_studio_enabled`。
pub(super) fn ensure_studio_enabled(enabled: bool) -> Result<(), SerializableError> {
    if enabled {
        Ok(())
    } else {
        Err(SerializableError::new(
            STUDIO_DISABLED,
            STUDIO_DISABLED_MESSAGE,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_studio_rejects_with_the_disabled_code() {
        let error = ensure_studio_enabled(false).expect_err("disabled studio");
        assert_eq!(error.code, STUDIO_DISABLED);
        assert_eq!(error.message, STUDIO_DISABLED_MESSAGE);
    }

    #[test]
    fn enabled_studio_passes_the_gate() {
        assert!(ensure_studio_enabled(true).is_ok());
    }
}
