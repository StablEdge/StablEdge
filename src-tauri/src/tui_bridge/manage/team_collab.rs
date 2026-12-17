//! 终端桥同事协作族（`collab.*`：同事目录、同事消息、同事任务）的登记点（StablEdge Me D12b R7）。
//!
//! 个人版不编 `collab/`（导出时随清单剥掉）：不认 `collab.*` 前缀、不声明能力串、不起事件转发，
//! 客户端照「功能不可用」处理。团队版把 `collab/` 原样挂在这里，它写的 `super::x`（模块入口）与
//! `super::super::x`（子模块）都落到本模块，所以把管理面的几样共用件转进来，目录里的文件不用改。

use std::sync::Arc;

use serde_json::Value;

use crate::tui_bridge::connection::Connection;
use crate::tui_bridge::protocol::BridgeResult;

#[cfg(not(feature = "me"))]
use super::{bad_param, host_error, to_json, unsupported};

#[cfg(not(feature = "me"))]
#[path = "collab/mod.rs"]
mod collab;

/// 这个方法归不归同事协作族（`manage::handles` 汇总时问）。
pub(in crate::tui_bridge) fn handles(method: &str) -> bool {
    #[cfg(not(feature = "me"))]
    {
        super::has_prefix(method, collab::METHOD_PREFIXES)
    }
    #[cfg(feature = "me")]
    {
        let _ = method;
        false
    }
}

/// 同事协作族在 `hello.host.capabilities` 里声明的能力串；个人版一项不报。
pub(in crate::tui_bridge) fn capabilities() -> Vec<&'static str> {
    #[cfg(not(feature = "me"))]
    {
        collab::capabilities()
    }
    #[cfg(feature = "me")]
    {
        Vec::new()
    }
}

/// 分派；个人版里 [`handles`] 不认任何方法，走不到这里，兜底回「方法不认识」。
pub(in crate::tui_bridge) async fn dispatch(
    conn: &Arc<Connection>,
    method: &str,
    params: &Value,
) -> BridgeResult {
    #[cfg(not(feature = "me"))]
    {
        collab::dispatch(conn, method, params).await
    }
    #[cfg(feature = "me")]
    {
        let _ = (conn, params);
        Err(super::unsupported(method))
    }
}

/// 同事消息、同事任务的变化转成桥事件；个人版没有这些来源，不起。
pub(in crate::tui_bridge) fn spawn_forwarder() {
    #[cfg(not(feature = "me"))]
    collab::events::spawn_forwarder();
}
