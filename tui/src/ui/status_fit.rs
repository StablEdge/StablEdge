//! 状态栏放不下时的取舍（[`super`] 的子模块，用它的品牌、分隔线和最小段宽）：
//! - 企业选了常驻合规告知时，左边到告知为止的几段（通知数、账号、告知）优先于模型名，先截模型名
//!   （合规要求一直看得见，规划 12-02）；
//! - 「暂时查不到新版本」这句灰字只在放得下时加。

use ratatui::layout::Rect;
use ratatui::text::Span;

use super::{brand, sep, MIN_SEGMENT};
use crate::app::App;
use crate::text::{truncate, width};
use crate::theme::Tone;
use crate::ui::spans_width;

/// 对话屏右边模型名那一段的下标（分隔、模式、分隔、模型）。
const MODEL_SPAN: usize = 3;

/// 左边前 `priority` 段要整段放下：不够时把 `right` 里的模型名截短（最少留 [`MIN_SEGMENT`] 格）。
/// `priority` 为 0 时不动。
pub(super) fn keep_left(
    app: &App,
    area: Rect,
    left: &[Vec<Span<'static>>],
    priority: usize,
    right: &mut [Span<'static>],
) {
    if priority == 0 || right.len() <= MODEL_SPAN {
        return;
    }
    let seg_w = width(&sep(&app.theme).content);
    let keep: usize = left
        .iter()
        .take(priority)
        .map(|segment| seg_w + spans_width(segment))
        .sum();
    let need = spans_width(&brand(app)) + keep + spans_width(right) + 1;
    let over = need.saturating_sub(usize::from(area.width));
    let model = &mut right[MODEL_SPAN];
    let room = width(&model.content).saturating_sub(over).max(MIN_SEGMENT);
    model.content = truncate(&model.content, room).into();
}

/// 宿主最近一次没查到更新、手里也没有提示时，在 `right` 的 `at` 处插一句灰字（后面带分隔线）。
/// 只在放得下时加：品牌 + 左边留的 `reserved` 格 + 右边不超过终端宽度，窄了先保连接状态。
pub(super) fn add_check_failed(
    app: &App,
    right: &mut Vec<Span<'static>>,
    at: usize,
    reserved: usize,
    area: Rect,
) {
    if !app.host.update_check_failed || app.update.is_some() {
        return;
    }
    let theme = app.theme;
    let hint = vec![
        Span::styled(
            crate::i18n::t(crate::update::CHECK_FAILED_TEXT),
            theme.fg(Tone::Muted),
        ),
        sep(&theme),
    ];
    let need = spans_width(&brand(app)) + reserved + spans_width(right) + spans_width(&hint);
    if need <= usize::from(area.width) {
        for (offset, span) in hint.into_iter().enumerate() {
            right.insert(at + offset, span);
        }
    }
}
