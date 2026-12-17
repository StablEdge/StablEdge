//! image_gen / video_gen：媒体生成后端没接入。
//!
//! 含媒体节点的图在 `run::execute` 开头就整次失败（同图形版，不留节点记录），正常走不到这里；
//! 登记执行器是为了预检把它们当「本宿主认识的节点」，万一走到也给同一个码。

use crate::task_engine::codes::MEDIA_BACKEND_NOT_CONFIGURED;
use crate::task_engine::registry::{NodeCall, NodeError, NodeFuture};
use crate::task_engine::text::{keys, RunText};

pub(super) fn media(_call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async {
        Err(NodeError::Failed(
            RunText::new(keys::MEDIA_BLOCKED).code(MEDIA_BACKEND_NOT_CONFIGURED),
        ))
    })
}
