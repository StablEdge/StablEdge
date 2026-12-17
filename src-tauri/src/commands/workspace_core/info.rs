//! `WorkspaceInfo` 的派生字段，从 `commands/workspace.rs` 拆出控制体积。

use crate::storage::db::constants::WORKSPACE_KIND_LOCAL;
use crate::storage::db::WorkspaceRow;

const AVAILABLE: &str = "available";
const UNAVAILABLE: &str = "unavailable";
const UNKNOWN: &str = "unknown";

/// 本地目录实时可访问性；远程 / 联调工作区由各自运行时判定，返回 `unknown`。
pub(super) fn availability(row: &WorkspaceRow) -> String {
    let value = if row.kind != WORKSPACE_KIND_LOCAL {
        UNKNOWN
    } else if row.path.is_dir() {
        AVAILABLE
    } else {
        UNAVAILABLE
    };
    value.to_owned()
}
