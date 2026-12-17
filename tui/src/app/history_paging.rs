//! 长对话往前翻页（对齐稿 t1b §5.3）：打开对话只拉尾部，滚到顶（或在顶上再按 PgUp）时带
//! `before = next_before` 拉更早的一页，插到最前面。
//!
//! 滚动量是「离底部多少行」，往前面插内容不动它，所以视野自然不跳；插之前先把滚动量收回到
//! 上一帧的最大值，免得多滚的那一截落进新内容里。分隔线（第 0 块）跟着状态换文字：更早还有
//! N 段 / 正在加载 / 加载失败（再按 PgUp 重试）/ 宿主太旧不能往前翻。
//! 游标是宿主定的不透明串，这里只原样回传。

use serde_json::{json, Value};

use super::scroll::Scroll;
use super::App;
use crate::commands::HISTORY_SEGMENTS;
use crate::protocol::host_info::THREADS_MESSAGES_BEFORE;
use crate::protocol::methods;
use crate::transcript::Block;

/// 请求、应答的字段名（宿主 `tui_bridge/threads.rs`）。
const THREAD_ID: &str = "thread_id";
const LIMIT: &str = "limit";
const BEFORE: &str = "before";
const NEXT_BEFORE: &str = "next_before";
const OMITTED: &str = "omitted";
const SEGMENTS: &str = "segments";
/// 往前翻一页要多少段（宿主带 `before` 时默认 200、上限 500）。
const OLDER_PAGE: u64 = 200;
/// 别处改了对话要重拉时按已加载的段数拉尾部，最多这么多；再多就退回只显示尾部。
pub const RELOAD_CAP: u64 = 2000;

/// 当前对话翻到哪了。换对话、重拉时整份重来（[`App::paging_opened`]）。
#[derive(Debug, Default)]
pub struct Paging {
    /// 下一页的游标；`None` 是没有更早的了，或宿主不认 `before`。
    pub next_before: Option<String>,
    /// 更早还没取的段数。
    pub omitted: u64,
    /// 已经加载的段数（尾页加往前翻出来的）。
    pub loaded: u64,
    pub loading: bool,
    /// 上次往前翻失败的原因（再滚 / PgUp 重试）。
    pub failed: Option<String>,
    /// 第 0 块是不是这里放的分隔线。
    pub divider: bool,
}

/// 一页应答里翻页要用的几项。
pub struct Page {
    pub next_before: Option<String>,
    pub omitted: u64,
    pub count: u64,
}

pub fn parse_page(v: &Value) -> Page {
    let count = v
        .get(SEGMENTS)
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    Page {
        next_before: v
            .get(NEXT_BEFORE)
            .and_then(Value::as_str)
            .filter(|c| !c.is_empty())
            .map(str::to_owned),
        omitted: v.get(OMITTED).and_then(Value::as_u64).unwrap_or(0),
        count: u64::try_from(count).unwrap_or(u64::MAX),
    }
}

impl Paging {
    fn from_page(page: Page) -> Self {
        Self {
            next_before: page.next_before,
            omitted: page.omitted,
            loaded: page.count,
            ..Self::default()
        }
    }

    /// 重拉尾部时的 `limit`：已经翻出来的历史不因重拉被清掉。
    pub fn reload_limit(&self) -> u64 {
        self.loaded.clamp(HISTORY_SEGMENTS, RELOAD_CAP)
    }

    /// 分隔线的文字；`can_page` 是宿主列了 `threads.messages.before`。
    pub fn divider_text(&self, can_page: bool) -> String {
        if self.loading {
            return t!("tui:chat.loadingOlder");
        }
        if let Some(error) = &self.failed {
            return t!("tui:chat.loadOlderFailed", error = error);
        }
        if can_page && self.next_before.is_some() {
            t!("tui:chat.omitted", count = self.omitted)
        } else {
            t!("tui:chat.omittedOldHost", count = self.omitted)
        }
    }
}

impl App {
    /// 打开（重拉）一条对话、清屏之后：记下翻页位置，更早还有就先放分隔线。
    pub(super) fn paging_opened(&mut self, history: &Value) {
        self.sync.paging = Paging::from_page(parse_page(history));
        if self.sync.paging.omitted > 0 {
            let text = self.paging_text();
            self.transcript.push(Block::Divider(text));
            self.sync.paging.divider = true;
        }
    }

    fn paging_text(&self) -> String {
        let can_page = self.host.has(THREADS_MESSAGES_BEFORE);
        self.sync.paging.divider_text(can_page)
    }

    /// 分隔线按当前状态换文字（加载中、失败）。
    fn refresh_divider(&mut self) {
        if !self.sync.paging.divider {
            return;
        }
        let text = self.paging_text();
        if let Some(Block::Divider(shown)) = self.transcript.blocks.first_mut() {
            *shown = text;
        }
    }

    /// 往上滚到了顶（上一帧的最大滚动量）：拉更早的一页。
    pub(super) fn older_on_scroll(&mut self, scroll: Scroll) {
        let up = matches!(scroll, Scroll::Up(_) | Scroll::Top);
        if up && self.transcript.scroll >= self.transcript.max_scroll {
            self.load_older();
        }
    }

    /// 带 `before` 拉更早的一页。等应答时换了对话或重拉过（游标变了）就丢掉这页。
    pub(super) fn load_older(&mut self) {
        let paging = &self.sync.paging;
        if paging.loading || !self.host.has(THREADS_MESSAGES_BEFORE) {
            return;
        }
        let (Some(before), Some(thread)) = (paging.next_before.clone(), self.thread.as_ref())
        else {
            return;
        };
        let thread_id = thread.id.clone();
        self.sync.paging.loading = true;
        self.sync.paging.failed = None;
        self.refresh_divider();
        let params = json!({ THREAD_ID: thread_id, BEFORE: before, LIMIT: OLDER_PAGE });
        let reply = self.call(methods::THREADS_MESSAGES, params);
        let same_thread = self.thread.as_ref().is_some_and(|t| t.id == thread_id);
        if !same_thread || self.sync.paging.next_before.as_deref() != Some(before.as_str()) {
            return;
        }
        self.sync.paging.loading = false;
        match reply {
            Ok(page) => self.prepend_older(&page),
            Err(error) => {
                self.sync.paging.failed = Some(error.to_string());
                self.refresh_divider();
            }
        }
    }

    /// 把更早的一页回放成块，接到现有内容前面。
    fn prepend_older(&mut self, page: &Value) {
        let info = parse_page(page);
        let mut live = std::mem::take(&mut self.transcript);
        live.scroll = live.scroll.min(live.max_scroll);
        if self.sync.paging.divider && matches!(live.blocks.first(), Some(Block::Divider(_))) {
            live.blocks.remove(0);
            live.turn_start = live.turn_start.saturating_sub(1);
        }
        let empty = Vec::new();
        let segments = page
            .get(SEGMENTS)
            .and_then(Value::as_array)
            .unwrap_or(&empty);
        for segment in segments {
            self.replay_segment(segment);
        }
        self.transcript.end_turn();
        let mut older = std::mem::take(&mut self.transcript.blocks);
        self.transcript = live;
        let paging = &mut self.sync.paging;
        paging.loaded = paging.loaded.saturating_add(info.count);
        paging.next_before = info.next_before;
        paging.omitted = info.omitted;
        paging.divider = info.omitted > 0;
        if paging.divider {
            older.insert(0, Block::Divider(self.paging_text()));
        }
        let added = older.len();
        older.append(&mut self.transcript.blocks);
        self.transcript.blocks = older;
        self.transcript.turn_start = self.transcript.turn_start.saturating_add(added);
    }
}

#[cfg(test)]
#[path = "history_paging_tests.rs"]
mod tests;
