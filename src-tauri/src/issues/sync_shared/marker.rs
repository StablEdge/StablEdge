//! 外部评论的本机标记：评论正文末尾带上本机历史 / 副作用 id，外部回显时据此认出是自己写的，
//! 重发时据此去重。接单的完成回写（`intake::writeback_send`）与团队版镜像（`issues::sync`）共用同一形状，
//! 两种形态都编；`issues::sync::constants` / `snapshot` 原名再导出。

/// 镜像评论的标记前缀，带本机历史 id，便于外部侧去重与识别自己的回显。
pub const COMMENT_MARKER_PREFIX: &str = "<!-- stabledge:";
pub const COMMENT_MARKER_SUFFIX: &str = " -->";

/// 评论正文末尾带上标记（本机历史 id），外部回显时据此认出是自己写的。
pub fn comment_marker(local_id: &str) -> String {
    format!("{COMMENT_MARKER_PREFIX}{local_id}{COMMENT_MARKER_SUFFIX}")
}
