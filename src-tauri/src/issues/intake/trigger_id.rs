//! 确定性触发 id：同一来源、同一链接、同一评论、同一更新时间永远算出同一个 id。
//! 补拉时游标回退造成的重叠窗口、41-4 推送与本机轮询撞车，都靠它落到同一行。

use super::constants::{TRIGGER_ID_HEX_CHARS, TRIGGER_ID_PREFIX, TRIGGER_ID_SEPARATOR};
use super::types::ExternalTrigger;
use sha2::{Digest, Sha256};

pub fn trigger_id(trigger: &ExternalTrigger) -> String {
    let canonical = [
        trigger.source.as_str(),
        trigger.link.trim(),
        trigger.comment_id.trim(),
        &trigger.updated_at.to_string(),
    ]
    .join(TRIGGER_ID_SEPARATOR);
    let digest = format!("{:x}", Sha256::digest(canonical.as_bytes()));
    format!("{TRIGGER_ID_PREFIX}{}", &digest[..TRIGGER_ID_HEX_CHARS])
}

/// 研判锁的键：来源 + 外部线程。
pub fn thread_key(trigger_source: &str, external_thread_id: &str) -> String {
    [trigger_source, external_thread_id.trim()].join(TRIGGER_ID_SEPARATOR)
}
