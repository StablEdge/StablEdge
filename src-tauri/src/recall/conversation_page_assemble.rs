//! 分页读取的最后一步：把候选段截成一页、给出续翻游标（从 `conversation_page.rs` 拆出）。

use super::super::{VisibleConversationSegment, MAX_CONTENT_CHARS};
use super::{ConversationPage, PageDirection};

/// `fetched` 按翻页方向排列、最多 limit + 1 段；按 limit 与正文字数预算截成一页并转回正序。
///
/// 放不下的段留到下一页整段返回，翻页不会丢掉半段正文；只有一页的第一段就超过预算时
/// 才截断它（`truncated=true`），否则这一段永远翻不过去。
///
/// `stopped_after`：扫描预算用完时最后扫过的行。候选段都放进了本页时，续翻游标取它（它与本页最后
/// 一段之间的行已经扫过、没有可见段）；有段因 limit 或字数预算留到下一页时，游标仍取本页的段。
pub(super) fn assemble(
    mut fetched: Vec<VisibleConversationSegment>,
    direction: PageDirection,
    limit: usize,
    stopped_after: Option<i64>,
) -> ConversationPage {
    let over_limit = fetched.len() > limit;
    fetched.truncate(limit);
    let available = fetched.len();
    let mut segments = Vec::with_capacity(available);
    let mut used = 0_usize;
    for mut segment in fetched {
        let chars = segment.content.chars().count();
        if used + chars > MAX_CONTENT_CHARS {
            if !segments.is_empty() {
                break;
            }
            segment.content = segment.content.chars().take(MAX_CONTENT_CHARS).collect();
            segment.truncated = true;
        }
        used += segment.content.chars().count();
        segments.push(segment);
    }
    let held_back = over_limit || segments.len() < available;
    let scan_limited = stopped_after.is_some();
    let has_more = held_back || scan_limited;
    let resume_at = stopped_after.filter(|_| !held_back);
    if direction == PageDirection::Backward {
        segments.reverse();
    }
    let (next_before, next_after) = match (has_more, direction) {
        (false, _) => (None, None),
        (true, PageDirection::Backward) => (
            resume_at.or_else(|| segments.first().and_then(|s| s.index)),
            None,
        ),
        (true, PageDirection::Forward) => (
            None,
            resume_at.or_else(|| segments.last().and_then(|s| s.index)),
        ),
    };
    ConversationPage {
        segments,
        has_more,
        direction,
        next_before,
        next_after,
        limit,
        scan_limited,
    }
}
