//! 每个任务自己选同步到哪个平台（Q307）的类型与常量。校验、读写路由在团队版的
//! `issues::sync::routes`；Me 档没有任务同步，新建任务时带来的路由不落库。

use serde::{Deserialize, Serialize};

/// 路由表：一行 = 这条任务要同步到 (平台, 仓库 / 空间)。没有行 = 内置、不外发。
pub const SYNC_ROUTE_TABLE: &str = "issue_sync_route";

/// 待接入事件：Agent 新建待办时建议的同步路由（detail 是路由 JSON 数组）。与
/// `intake::store` 里 SELECT 的字面值一致。
pub const INTAKE_EVENT_SYNC_ROUTE: &str = "sync_route";

/// 一条同步路由：平台 + 仓库 / 空间（与绑定的 `target` 同形）。
#[derive(
    Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, specta::Type,
)]
#[serde(rename_all = "camelCase")]
pub struct IssueSyncRoute {
    pub platform: String,
    pub target: String,
}

impl IssueSyncRoute {
    // Me 档只有单测构造路由。
    #[cfg(any(not(feature = "me"), test))]
    pub fn new(platform: &str, target: &str) -> Self {
        Self {
            platform: platform.to_owned(),
            target: target.to_owned(),
        }
    }
}
