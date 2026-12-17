//! 预发送队列（bridgeQueue.ts + stores/queuedMessageStore.ts）：对话在回答时手机发来的消息排在这里，
//! 上一轮正常结束、稍等 [`FALLBACK_DELAY`] 后按顺序发出；`queue.insert` 停掉这一轮后马上发指定那条。
//!
//! 终端宿主没有桌面输入框上方那份队列，队列只在本进程里（终端里看不到）。停止（`turn.stop`）与插入
//! 中止会让队列停住（同桌面），之后手机再发一条才恢复；上一轮失败（有可重试的错误提示）也不自动发。
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::{json, Value};

use super::super::view::QueueInput;
use crate::tui_bridge::host_api::TurnInput;

/// 一轮结束后等多久再发队首（bridgeQueue.ts `FALLBACK_DELAY_MS`）。
pub(super) const FALLBACK_DELAY: Duration = Duration::from_millis(1500);
/// 回执里带的条数与每条字数（bridgeView.ts `QUEUED_MAX_ITEMS` / `QUEUED_MAX_CHARS`）。
const VIEW_ITEMS: usize = 5;
const VIEW_CHARS: usize = 200;
/// bridgeView.ts `FILE_MARKER_GLOBAL_RE`。
const FILE_MARKER: &str = r"<file:[^|<>]+\|[^|<>]+\|[^<>]*>";

fn markers() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(FILE_MARKER).expect("file marker pattern is valid"))
}

/// 排着的一条：发出时用的整份输入（正文在 `turn.text`）。
#[derive(Debug, Clone)]
pub(super) struct Item {
    pub(super) id: String,
    pub(super) turn: TurnInput,
}

#[derive(Default)]
pub(super) struct Queues {
    items: HashMap<String, Vec<Item>>,
    paused: HashSet<String>,
    /// 插入：已请求停止，这一轮结束就发的那一条。
    forced: HashMap<String, String>,
    /// 上一拍还在跑的对话（捕捉「在跑 → 空闲」这一跳）。
    busy: HashSet<String>,
    /// 正常结束的时刻：过了 [`FALLBACK_DELAY`] 发队首。
    idle_at: HashMap<String, Instant>,
    next_id: u64,
}

impl Queues {
    /// 没有任何排着的消息（推送循环据此决定没人在线时还要不要按拍跑）。
    pub(super) fn is_empty(&self) -> bool {
        self.items.values().all(Vec::is_empty)
    }

    pub(super) fn has(&self, thread_id: &str) -> bool {
        self.items
            .get(thread_id)
            .is_some_and(|list| !list.is_empty())
    }

    pub(super) fn contains(&self, thread_id: &str, id: &str) -> bool {
        self.items
            .get(thread_id)
            .is_some_and(|list| list.iter().any(|item| item.id == id))
    }

    /// 投影用（原文；投影自己裁）。
    pub(super) fn items(&self, thread_id: &str) -> Vec<QueueInput> {
        self.items
            .get(thread_id)
            .into_iter()
            .flatten()
            .map(|item| QueueInput {
                id: item.id.clone(),
                content: item.turn.text.clone(),
            })
            .collect()
    }

    /// 回执里的 `queued`（bridgeView.ts `queuedFor`：前 5 条、去附件标记、每条前 200 字）。
    pub(super) fn view(&self, thread_id: &str) -> Value {
        let items: Vec<Value> = self
            .items
            .get(thread_id)
            .into_iter()
            .flatten()
            .take(VIEW_ITEMS)
            .map(|item| {
                let stripped = markers().replace_all(&item.turn.text, "");
                let flat = stripped.split([' ', '\t']).filter(|w| !w.is_empty());
                let text: String = flat.collect::<Vec<_>>().join(" ");
                let clipped: String = text.trim().chars().take(VIEW_CHARS).collect();
                json!({ "id": item.id, "text": clipped })
            })
            .collect();
        Value::Array(items)
    }

    /// 排进队尾，返回新项 id；手机又发了一条，队列不再停着。
    pub(super) fn enqueue(&mut self, turn: TurnInput) -> String {
        self.next_id += 1;
        let id = format!(
            "mq-{}-{}",
            chrono::Utc::now().timestamp_millis(),
            self.next_id
        );
        self.paused.remove(&turn.thread_id);
        let list = self.items.entry(turn.thread_id.clone()).or_default();
        list.push(Item {
            id: id.clone(),
            turn,
        });
        id
    }

    /// 改正文：原来的附件标记留在前面（手机看不到它们）。
    pub(super) fn edit(&mut self, thread_id: &str, id: &str, text: &str) -> bool {
        let Some(item) = self
            .items
            .get_mut(thread_id)
            .and_then(|list| list.iter_mut().find(|item| item.id == id))
        else {
            return false;
        };
        let mut parts: Vec<String> = markers()
            .find_iter(&item.turn.text)
            .map(|m| m.as_str().to_owned())
            .collect();
        parts.push(text.to_owned());
        item.turn.text = parts.join(" ");
        true
    }

    pub(super) fn remove(&mut self, thread_id: &str, id: &str) -> bool {
        let Some(list) = self.items.get_mut(thread_id) else {
            return false;
        };
        let before = list.len();
        list.retain(|item| item.id != id);
        let removed = list.len() != before;
        if list.is_empty() {
            self.items.remove(thread_id);
        }
        if self
            .forced
            .get(thread_id)
            .is_some_and(|forced| forced == id)
        {
            self.forced.remove(thread_id);
        }
        removed
    }

    /// 取出一条（`id` 为空取队首）。
    pub(super) fn take(&mut self, thread_id: &str, id: Option<&str>) -> Option<Item> {
        let list = self.items.get_mut(thread_id)?;
        let index = match id {
            Some(id) => list.iter().position(|item| item.id == id)?,
            None => 0,
        };
        let item = (index < list.len()).then(|| list.remove(index));
        if list.is_empty() {
            self.items.remove(thread_id);
        }
        item
    }

    /// 发失败了（多半是对话又被别处占着）：放回队首，下一次正常结束再发。
    pub(super) fn restore(&mut self, item: Item) {
        let list = self.items.entry(item.turn.thread_id.clone()).or_default();
        list.insert(0, item);
    }

    /// 停止 / 插入中止：队列停住，不自动发。
    pub(super) fn pause(&mut self, thread_id: &str) {
        self.paused.insert(thread_id.to_owned());
    }

    /// 手机又发出了一条：停住的队列恢复自动发。
    pub(super) fn resume(&mut self, thread_id: &str) {
        self.paused.remove(thread_id);
    }

    /// 插入：这一轮结束就发 `id`（不受停住影响）。
    pub(super) fn force(&mut self, thread_id: &str, id: &str) {
        self.forced.insert(thread_id.to_owned(), id.to_owned());
        self.busy.insert(thread_id.to_owned());
        self.pause(thread_id);
    }

    /// 这一拍该发出的项（bridgeQueue.ts `watchQueues` + `fallback`）。`running` 为此刻在跑的对话，
    /// `failed` 为上一轮失败的对话。
    pub(super) fn due(
        &mut self,
        running: &HashSet<String>,
        failed: impl Fn(&str) -> bool,
        now: Instant,
    ) -> Vec<Item> {
        let threads: Vec<String> = self.items.keys().cloned().collect();
        let mut out = Vec::new();
        for thread_id in threads {
            if running.contains(&thread_id) {
                self.busy.insert(thread_id.clone());
                self.idle_at.remove(&thread_id);
                continue;
            }
            if self.busy.remove(&thread_id) {
                if let Some(id) = self.forced.remove(&thread_id) {
                    out.extend(self.take(&thread_id, Some(&id)));
                    continue;
                }
                if !failed(&thread_id) {
                    self.idle_at.insert(thread_id.clone(), now);
                }
            }
            let ready = self
                .idle_at
                .get(&thread_id)
                .is_some_and(|at| now.duration_since(*at) >= FALLBACK_DELAY);
            if ready {
                self.idle_at.remove(&thread_id);
                if !self.paused.contains(&thread_id) {
                    out.extend(self.take(&thread_id, None));
                }
            }
        }
        self.busy
            .retain(|id| running.contains(id) || self.items.contains_key(id));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(thread_id: &str, text: &str) -> TurnInput {
        TurnInput {
            thread_id: thread_id.into(),
            text: text.into(),
            ..TurnInput::default()
        }
    }

    fn set(ids: &[&str]) -> HashSet<String> {
        ids.iter().map(|id| (*id).to_owned()).collect()
    }

    #[test]
    fn head_goes_out_after_a_normal_end_and_the_delay() {
        let mut queues = Queues::default();
        let first = queues.enqueue(turn("t1", "a"));
        queues.enqueue(turn("t1", "b"));
        let start = Instant::now();
        assert!(queues.due(&set(&["t1"]), |_| false, start).is_empty());
        assert!(queues.due(&set(&[]), |_| false, start).is_empty());
        let later = start + FALLBACK_DELAY;
        let sent = queues.due(&set(&[]), |_| false, later);
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].id, first);
        assert_eq!(queues.items("t1").len(), 1);
    }

    #[test]
    fn failed_or_paused_threads_do_not_send() {
        let mut queues = Queues::default();
        queues.enqueue(turn("t1", "a"));
        let start = Instant::now();
        queues.due(&set(&["t1"]), |_| false, start);
        queues.due(&set(&[]), |_| true, start);
        assert!(queues
            .due(&set(&[]), |_| false, start + FALLBACK_DELAY)
            .is_empty());
        queues.pause("t1");
        queues.due(&set(&["t1"]), |_| false, start);
        queues.due(&set(&[]), |_| false, start);
        assert!(queues
            .due(&set(&[]), |_| false, start + FALLBACK_DELAY)
            .is_empty());
        assert!(queues.has("t1"));
    }

    #[test]
    fn insert_sends_the_forced_item_right_after_the_turn_ends() {
        let mut queues = Queues::default();
        queues.enqueue(turn("t1", "a"));
        let second = queues.enqueue(turn("t1", "b"));
        queues.force("t1", &second);
        let now = Instant::now();
        assert!(queues.due(&set(&["t1"]), |_| false, now).is_empty());
        let sent = queues.due(&set(&[]), |_| false, now);
        assert_eq!(sent[0].id, second);
        assert!(queues
            .due(&set(&[]), |_| false, now + FALLBACK_DELAY)
            .is_empty());
    }

    #[test]
    fn edit_keeps_file_markers_and_view_hides_them() {
        let mut queues = Queues::default();
        let id = queues.enqueue(turn("t1", "<file:f1|a.png|/x/a.png> old"));
        assert!(queues.edit("t1", &id, "new"));
        assert_eq!(
            queues.items("t1")[0].content,
            "<file:f1|a.png|/x/a.png> new"
        );
        assert_eq!(queues.view("t1")[0]["text"], "new");
        assert!(!queues.edit("t1", "missing", "x"));
        assert!(queues.remove("t1", &id));
        assert!(!queues.has("t1"));
    }

    #[test]
    fn restore_puts_the_item_back_in_front() {
        let mut queues = Queues::default();
        queues.enqueue(turn("t1", "a"));
        let second = queues.enqueue(turn("t1", "b"));
        let head = queues.take("t1", None).expect("head");
        queues.restore(head.clone());
        assert_eq!(queues.items("t1")[0].id, head.id);
        assert!(queues.contains("t1", &second));
    }
}
