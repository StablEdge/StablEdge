//! 什么时候画、什么时候醒（设计稿 §12.3、§15）：标脏才画、每秒最多 30 帧；
//! 只有在动的东西（启动动效、spinner、状态栏小图标、冷却倒计时、一次性提示）才排 tick。
//! 动效都问 `Theme::motion_enabled`（或包含它的 `animates`）；帧间隔、整屏重画问渲染档。

use std::time::{Duration, Instant};

use super::{App, Screen, SECOND};
use crate::external_editor::{EditError, EditOutcome};
use crate::theme::logo::{self, SmallState};

/// 整屏重画没成（窗口拖动中途写屏出错）时隔这么久再试。
const REDRAW_RETRY: Duration = Duration::from_millis(200);

impl App {
    /// 状态栏品牌符号现在的样子。
    pub fn small_state(&self) -> SmallState {
        if !self.prompts.is_empty() {
            SmallState::Waiting
        } else if self.turn.is_some() {
            SmallState::Running
        } else {
            SmallState::Idle
        }
    }

    /// 等你确认 / 回答等了几秒。
    pub fn waiting_secs(&self) -> u64 {
        match self.logo_since {
            (SmallState::Waiting, since) => since.elapsed().as_secs(),
            _ => 0,
        }
    }

    /// 状态栏品牌符号的颜色和下一次要重画的时间。
    pub fn small_logo(&self) -> (logo::Px, Option<Duration>) {
        let (state, since) = self.logo_since;
        logo::small(state, since.elapsed(), self.theme.animates())
    }

    fn track_logo_state(&mut self) {
        let state = self.small_state();
        if self.logo_since.0 != state {
            self.logo_since = (state, Instant::now());
        }
    }

    /// 窗口大小变了：重新取大小（取不到沿用上一次的），下一帧先把画布改成这个大小，
    /// 再照 [`App::redraw_all`] 整屏清空重画。
    pub(super) fn on_resize(&mut self) {
        self.size = crate::term::window_size(self.size);
        self.repaint = true;
        // 改字体、字号也会变窗口大小：二维码半块的宽度重测。
        crate::ui::forget_qr_probe();
        self.redraw_all();
        // 拉宽到能放下右侧对话栏时，列表还空着就安排一次重拉。
        self.sidebar_need_list();
    }

    /// 下一次要醒来的时间；`None` 表示什么都不动、一直等消息。
    pub(super) fn wait_time(&mut self) -> Option<Duration> {
        self.track_logo_state();
        // 手机配对确认卡：先看过没过期（收卡会标脏），开着就每秒重画倒计时。
        let pair_prompt = self.pair_prompt_tick();
        let mut next: Option<Duration> = None;
        let mut want = |d: Duration| next = Some(next.map_or(d, |n: Duration| n.min(d)));
        let gap = self.theme.profile.frame_gap();
        if self.dirty {
            want(gap.saturating_sub(self.last_draw.elapsed()));
        }
        match &self.screen {
            Screen::Splash(s) if s.failed.is_none() && self.theme.animates() => want(logo::FRAME),
            // 解开钥匙串后等恢复：这里只定每秒醒，查在主循环（本函数也在 `call` 的等待圈里调，不能发请求）。
            #[cfg(not(feature = "me"))]
            Screen::Login(form) if form.locked_left().is_some() || form.restoring.is_some() => {
                want(SECOND)
            }
            _ => {}
        }
        if self.repaint {
            want(REDRAW_RETRY);
        }
        // 在等小窗时专注条 / 浮层也转圈；spinner 不转时只剩「已经跑了几秒」要每秒刷新。
        // 右侧对话栏看得见、有对话在跑时，序号前的思考图标同样转。
        if self.turn.is_some() || self.focus.pick.is_some() || self.sidebar_spinning() {
            want(if self.theme.motion_enabled() {
                Duration::from_millis(self.theme.glyph_set.spinner_ms())
            } else {
                SECOND
            });
        }
        if let (_, Some(d)) = self.small_logo() {
            want(d);
        }
        // 手机配对二维码、授权的倒计时。
        if self.mobile_ticking() || pair_prompt || self.oauth_ticking() {
            want(SECOND);
        }
        if let Some((_, until)) = &self.flash {
            want(until.saturating_duration_since(Instant::now()));
        }
        // 侧栏去抖重拉到点（主循环里执行）；不少于一帧间隔，免得 `call` 里等应答时空转。
        if let Some(d) = self.sidebar.reload_wait(Instant::now()) {
            want(d.max(gap));
        }
        next
    }

    pub(super) fn draw_if_due(&mut self) {
        if !self.dirty || self.last_draw.elapsed() < self.theme.profile.frame_gap() {
            return;
        }
        if self
            .flash
            .as_ref()
            .is_some_and(|(_, until)| Instant::now() >= *until)
        {
            self.flash = None;
        }
        self.track_logo_state();
        let Some(mut term) = self.term.take() else {
            return;
        };
        // 改画布大小或写屏失败都不退出：记下来，过 REDRAW_RETRY 再改大小、整屏重画。
        if self.repaint {
            self.repaint = crate::term::fit(&mut term, self.size).is_err();
        }
        self.probe_qr_glyph(&mut term);
        let layout = self.layout();
        if self.redraw.due(layout, self.theme.profile.full_redraw()) {
            crate::term::force_full_redraw(&mut term);
        }
        if term.draw(|frame| crate::ui::draw(frame, self)).is_err() {
            self.repaint = true;
            self.redraw.request();
        }
        self.write_links(&mut term);
        self.term = Some(term);
        self.dirty = false;
        self.last_draw = Instant::now();
        // 纯文字控制台第一次把中文等画成 `?`：对话里说明一次，下一帧画出来。
        if let Some(text) = crate::ui::vt_wide_text_notice() {
            self.notice(text);
            self.dirty = true;
        }
    }

    /// 把终端交给外部编辑器改一段文字（`/settings` 里的长文本）；回来后整屏重画。
    /// 没有终端（单测）时当没改。
    pub(crate) fn edit_text(
        &mut self,
        initial: &str,
        extension: &str,
    ) -> Result<EditOutcome, EditError> {
        let Some(mut term) = self.term.take() else {
            return Ok(EditOutcome::Unchanged);
        };
        let result = crate::external_editor::edit(&mut term, initial, extension);
        self.term = Some(term);
        self.redraw.request();
        self.dirty = true;
        result
    }

    /// 老控制台配中文代码页：还没实测过就先测二维码半块占几列（`ui::qr` 据此选画法），
    /// 测的时候在左上角写了一个字，这一帧整屏重画盖掉它。
    fn probe_qr_glyph(&mut self, term: &mut crate::term::Term) {
        if !self.theme.profile.wide_ambiguous || !crate::ui::qr_needs_probe() {
            return;
        }
        let cols = crate::term::glyph_probe::width(term, crate::ui::QR_PROBE_GLYPH);
        crate::ui::record_qr_probe(cols);
        self.redraw.request();
    }

    /// 这一帧画了链接（授权地址）就补写 OSC 8；兼容显示下不写（老式控制台会把序列当字画出来）。
    /// 写不进去不要紧：纯文本地址还在屏幕上。
    fn write_links(&mut self, term: &mut crate::term::Term) {
        let ok = self.osc_ok();
        let links = match &mut self.overlay {
            Some(super::Overlay::OAuth(panel)) => std::mem::take(&mut panel.links),
            Some(super::Overlay::Mobile(panel)) => std::mem::take(&mut panel.links),
            _ => return,
        };
        if ok {
            let _ = crate::term::hyperlink::write(term.backend_mut(), &links);
        }
    }

    /// 能写 OSC 8 / OSC 52：老式控制台和内核 VT（含指定了符号集的 VT）都不写，免得把序列打在屏幕上。
    pub(crate) fn osc_ok(&self) -> bool {
        self.theme.osc_ok() && crate::term::vt::font().is_none()
    }
}
