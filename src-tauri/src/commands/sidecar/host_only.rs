//! 前端代发通道的「宿主专用」路由拦截。
//!
//! 这些路由在 sidecar 侧调 `app.api.transport.require_host_internal`，只认宿主经私有管道
//! 自己发、带 `internal` 标记的请求；代发通道从不带这个标记，所以 sidecar 本来就会回 403。
//! 这里按路径再显式拦一道（纵深防御）：路径先经与管道相同的规范化（`.`、`..`、多余斜杠），
//! 再做百分号解码（Starlette 按解码后的路径路由），解不出来的一律按宿主专用拒。
//!
//! 清单与 Python 侧调用 `require_host_internal` 的路由一一对应，新增宿主专用路由时两边同改。

use crate::sidecar::pipe::http::encode_path;

/// 宿主专用路由（完整路径，不含查询串）。
pub(super) const HOST_ONLY_PATHS: &[&str] = &[
    "/api/v1/agent/cancel",
    "/api/v1/agent/cancel-subagent",
    "/api/v1/agent/midround-deliveries",
    "/api/v1/agent/steer",
    "/api/v1/agent/workers/poll",
    "/api/v1/agent/workers/claim",
    "/api/v1/agent/workers/settle",
    "/api/v1/agent/workers/cancel-compaction",
    "/api/v1/agent/workers/steer",
    "/api/v1/agent/workers/message",
    "/api/v1/runtime/clock-gap",
    "/api/v1/skills/managed",
    "/api/v1/skills/install/validate",
];

/// 末尾斜杠：Starlette 默认会把 `/x/` 重定向到 `/x`，比较前去掉。
const TRAILING_SLASH: char = '/';

/// `raw` 是否落在宿主专用路由上（规范化或解码失败也算，宁拦勿放）。
pub(super) fn is_host_only(raw: &str) -> bool {
    let Ok((path, _query)) = encode_path(raw) else {
        return true;
    };
    let Ok(decoded) = urlencoding::decode(&path) else {
        return true;
    };
    let trimmed = decoded.trim_end_matches(TRAILING_SLASH);
    HOST_ONLY_PATHS.contains(&trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_listed_route_is_blocked() {
        for path in HOST_ONLY_PATHS {
            assert!(is_host_only(path), "{path}");
            assert!(is_host_only(&format!("{path}?x=1")), "{path} with query");
            assert!(is_host_only(&format!("{path}/")), "{path} trailing slash");
        }
    }

    #[test]
    fn disguised_paths_are_still_blocked() {
        for path in [
            "/api/v1/agent/%63ancel",
            "/api/v1/agent/./cancel",
            "/api/v1/x/../agent/cancel",
            "/api/v1/skills/install/validate%2F",
        ] {
            assert!(is_host_only(path), "{path}");
        }
    }

    #[test]
    fn ordinary_frontend_routes_pass() {
        for path in [
            "/api/v1/agent/stream",
            "/api/v1/agent/cancelled-list",
            "/api/v1/skills",
            "/api/v1/kb/files/%E6%96%87%E6%A1%A3",
        ] {
            assert!(!is_host_only(path), "{path}");
        }
    }
}
