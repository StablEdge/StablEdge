//! 项目主目录与项目登记：新机器上只用终端时，没有图形版首登页替你选这两样。
//!
//! 和图形版命令走同一组存储函数（`set_projects_home`、`register_workspace`）并同步运行时
//! （`sync_runtime`：文件守卫的放行根、推给 sidecar 的作用域）。不改图形版窗口当前打开的项目：
//! 终端只登记项目，再把新对话建在里面。

use std::path::PathBuf;

use serde_json::{json, Value};

use super::protocol::{codes, optional_str, required_str, BridgeError, BridgeResult};
use super::text::{keys, localized};
use crate::commands::workspace_sync::sync_runtime;
use crate::storage::projects_home::{projects_home_state, set_projects_home};
use crate::storage::workspace_ops::register_workspace;

pub(super) fn absolute(raw: &str) -> Result<PathBuf, BridgeError> {
    let path = PathBuf::from(raw.trim());
    if !path.is_absolute() {
        return Err(localized(codes::BAD_REQUEST, keys::PATH_NOT_ABSOLUTE, &[]));
    }
    Ok(path)
}

fn failed(message: String) -> BridgeError {
    BridgeError::new(codes::NOT_FOUND, message)
}

/// 项目主目录状态（`hello` 也带这一份，客户端据此提示要不要 `/home`）。
pub(super) fn home_status() -> Value {
    let state = crate::host::app_state();
    match projects_home_state(&state.user_root()) {
        Ok(home) => json!({
            "configured": home.configured,
            "path": home.path.filter(|_| home.configured),
            "availability": home.availability,
        }),
        Err(_) => json!({ "configured": false }),
    }
}

pub(super) async fn set_home(params: &Value) -> BridgeResult {
    let path = absolute(required_str(params, "path")?)?;
    let state = crate::host::app_state();
    {
        let _scope = state.account_scope_write_lock.read().await;
        set_projects_home(
            &state.user_root(),
            &state.config_dir,
            &state.resource_dir,
            path,
        )
        .map_err(failed)?;
        sync_runtime(state).await.map_err(failed)?;
    }
    Ok(home_status())
}

pub(super) async fn open(params: &Value) -> BridgeResult {
    let path = absolute(required_str(params, "path")?)?;
    if !path.is_dir() {
        let shown = path.display().to_string();
        return Err(localized(
            codes::NOT_FOUND,
            keys::DIR_MISSING,
            &[("path", &shown)],
        ));
    }
    let name = optional_str(params, "name").map(str::to_owned);
    let state = crate::host::app_state();
    let row = {
        let _scope = state.account_scope_write_lock.read().await;
        let row = register_workspace(&state.user_root(), path, name).map_err(failed)?;
        sync_runtime(state).await.map_err(failed)?;
        row
    };
    Ok(json!({ "uuid": row.uuid, "name": row.name, "path": row.path }))
}

#[cfg(test)]
mod tests {
    use super::absolute;

    #[test]
    fn relative_paths_are_rejected() {
        assert!(absolute("relative/dir").is_err());
        let root = if cfg!(windows) { "C:\\x" } else { "/x" };
        assert!(absolute(root).is_ok());
    }
}
