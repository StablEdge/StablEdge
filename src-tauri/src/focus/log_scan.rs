//! 按行判定报错：终端盯梢与日志文件盯梢共用的关键词 / 忽略行匹配，以及日志文件用的扫描器。
//!
//! 日志每秒可能几百行，扫描器在命中那一刻就截取上下文（前 [`CONTEXT_LINES`] 行 + 后
//! [`CONTEXT_LINES`] 行），不等安静下来再取最后几行——那时报错早被冲走了。同一类报错
//! （去掉数字、时间、id 后相同）在 [`CLASS_QUIET`] 内反复出现只累加次数，不再报新命中。

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

pub const MAX_KEYWORDS: usize = 32;
pub const MAX_KEYWORD_CHARS: usize = 64;
pub const MAX_IGNORE: usize = 32;
/// 命中行前后各截这么多行。
pub const CONTEXT_LINES: usize = 20;
/// 摘录里每行最多这么长。
pub const LINE_MAX_CHARS: usize = 400;
/// 没换行的半行最多攒这么多字节，超了按一行处理。
const PARTIAL_LINE_MAX_BYTES: usize = 16 * 1024;
/// 后文不够 [`CONTEXT_LINES`] 行时最多等这么久，到点按已有的发出。
const PENDING_MAX_WAIT: Duration = Duration::from_secs(3);
/// 同时在等后文的命中最多这么多个。
const MAX_PENDING: usize = 4;
/// 每秒最多报这么多个新类别；同一秒冒出的更多类别留到它们下次出现时再报。
const MAX_FRESH_PER_TICK: usize = 3;
/// 同一类报错这么久没再出现，才算处理完了，再出现时重新报。
pub const CLASS_QUIET: Duration = Duration::from_secs(5 * 60);
const MAX_CLASSES: usize = 256;
const MAX_REPEATS_PER_TICK: usize = 8;
const CLASS_KEY_MAX_BYTES: usize = 240;

/// 关键词与忽略行的校验；终端与文件盯梢共用同一套上限。
pub fn validate_patterns(keywords: &[String], ignore: &[String]) -> Result<(), String> {
    if keywords.len() > MAX_KEYWORDS {
        return Err(format!("报错关键词最多 {MAX_KEYWORDS} 个"));
    }
    if ignore.len() > MAX_IGNORE {
        return Err(format!("忽略行最多 {MAX_IGNORE} 条"));
    }
    let bad = |k: &String| k.trim().is_empty() || k.trim().chars().count() > MAX_KEYWORD_CHARS;
    if keywords.iter().chain(ignore).any(bad) {
        return Err(format!(
            "关键词与忽略行不能为空，也不能超过 {MAX_KEYWORD_CHARS} 个字"
        ));
    }
    Ok(())
}

/// 关键词整词匹配、不分大小写；含任一忽略词（子串、不分大小写）的行不算。
pub struct LineMatcher {
    keywords: Vec<(String, String)>,
    ignore: Vec<String>,
}

impl LineMatcher {
    pub fn new(keywords: &[String], ignore: &[String]) -> Self {
        let trimmed = |list: &[String]| -> Vec<String> {
            list.iter()
                .map(|k| k.trim().to_owned())
                .filter(|k| !k.is_empty())
                .collect()
        };
        Self {
            keywords: trimmed(keywords)
                .into_iter()
                .map(|k| (k.to_lowercase(), k))
                .collect(),
            ignore: trimmed(ignore).iter().map(|k| k.to_lowercase()).collect(),
        }
    }

    /// 命中时返回原样的关键词。
    pub fn check(&self, line: &str) -> Option<String> {
        if self.keywords.is_empty() {
            return None;
        }
        let lower = line.to_lowercase();
        if self
            .ignore
            .iter()
            .any(|needle| lower.contains(needle.as_str()))
        {
            return None;
        }
        // 纯 ASCII 时小写前后字节位置一一对应，才能回原文看大小写。
        let cased = line.is_ascii().then_some(line);
        self.keywords
            .iter()
            .find(|(needle, _)| contains_word(&lower, needle, cased))
            .map(|(_, original)| original.clone())
    }
}

/// 整词匹配：前后不是 ASCII 字母数字下划线。中文关键词两侧多是中文或标点，照样算命中。
/// 给了原文时，驼峰分界也算词头：`Exception` 命中 `NullPointerException` 与 `IOException`。
pub fn contains_word(haystack: &str, needle: &str, cased: Option<&str>) -> bool {
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    haystack.match_indices(needle).any(|(start, _)| {
        let before = haystack[..start].chars().next_back();
        let after = haystack[start + needle.len()..].chars().next();
        let camel = start > 0
            && cased.is_some_and(|original| {
                let bytes = original.as_bytes();
                let prev = bytes[start - 1];
                let next_lower = bytes.get(start + 1).is_some_and(u8::is_ascii_lowercase);
                bytes[start].is_ascii_uppercase()
                    && (prev.is_ascii_lowercase() || (prev.is_ascii_uppercase() && next_lower))
            });
        (!before.is_some_and(is_word) || camel) && !after.is_some_and(is_word)
    })
}

pub fn truncate(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    let mut cut: String = text.chars().take(max_chars).collect();
    cut.push('…');
    cut
}

/// 报错类别：带数字的词（时间、行号、id、耗时）一律换成 `#`，其余词转小写。
pub fn error_class(line: &str) -> String {
    let mut key = String::new();
    for token in line.split(|c: char| !(c.is_alphanumeric() || c == '_')) {
        if token.is_empty() {
            continue;
        }
        if !key.is_empty() {
            key.push(' ');
        }
        if token.chars().any(|c| c.is_ascii_digit()) {
            key.push('#');
        } else {
            key.push_str(&token.to_lowercase());
        }
        if key.len() >= CLASS_KEY_MAX_BYTES {
            break;
        }
    }
    key
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScanEvent {
    /// 新的一类报错：命中行与前后文（未脱敏，由调用方脱敏）。
    Hit {
        class_id: u32,
        keyword: String,
        line: String,
        excerpt: String,
    },
    /// 已报过的类别又出现了，`count` 是报出之后累计的次数。
    Repeat { class_id: u32, count: u32 },
}

struct Pending {
    class_id: u32,
    keyword: String,
    line: String,
    lines: Vec<String>,
    after_left: usize,
    since: Instant,
}

impl Pending {
    fn finish(self) -> ScanEvent {
        ScanEvent::Hit {
            class_id: self.class_id,
            keyword: self.keyword,
            line: self.line,
            excerpt: self.lines.join("\n"),
        }
    }
}

struct Class {
    id: u32,
    last_seen: Instant,
    count: u32,
    reported: u32,
}

/// 日志扫描器：喂进一段段文字，按行判定；调用方每秒调一次 [`LogScanner::tick`]。
pub struct LogScanner {
    matcher: LineMatcher,
    partial: String,
    before: VecDeque<String>,
    pending: Vec<Pending>,
    classes: HashMap<String, Class>,
    next_class_id: u32,
    fresh_this_tick: usize,
    lines_seen: u64,
}

impl LogScanner {
    pub fn new(matcher: LineMatcher) -> Self {
        Self {
            matcher,
            partial: String::new(),
            before: VecDeque::with_capacity(CONTEXT_LINES + 1),
            pending: Vec::new(),
            classes: HashMap::new(),
            next_class_id: 1,
            fresh_this_tick: 0,
            lines_seen: 0,
        }
    }

    /// 累计看过的行数（算每秒行数用）。
    pub fn lines_seen(&self) -> u64 {
        self.lines_seen
    }

    pub fn feed(&mut self, chunk: &str, now: Instant) -> Vec<ScanEvent> {
        let mut events = Vec::new();
        self.partial.push_str(chunk);
        while let Some(end) = self.partial.find('\n') {
            let line: String = self.partial.drain(..=end).collect();
            self.line(&line, now, &mut events);
        }
        if self.partial.len() > PARTIAL_LINE_MAX_BYTES {
            let line = std::mem::take(&mut self.partial);
            self.line(&line, now, &mut events);
        }
        events
    }

    /// 跳过了一段（读不过来）：前文接不上了，丢掉。
    pub fn break_context(&mut self) {
        self.partial.clear();
        self.before.clear();
    }

    pub fn tick(&mut self, now: Instant) -> Vec<ScanEvent> {
        let (due, waiting): (Vec<_>, Vec<_>) = std::mem::take(&mut self.pending)
            .into_iter()
            .partition(|p| now.duration_since(p.since) >= PENDING_MAX_WAIT);
        self.pending = waiting;
        let mut events: Vec<ScanEvent> = due.into_iter().map(Pending::finish).collect();
        for class in self.classes.values_mut() {
            if events.len() >= MAX_REPEATS_PER_TICK {
                break;
            }
            if class.count > class.reported {
                class.reported = class.count;
                events.push(ScanEvent::Repeat {
                    class_id: class.id,
                    count: class.count,
                });
            }
        }
        self.fresh_this_tick = 0;
        self.classes
            .retain(|_, class| now.duration_since(class.last_seen) < CLASS_QUIET);
        if self.classes.len() > MAX_CLASSES {
            let mut ages: Vec<(Instant, String)> = self
                .classes
                .iter()
                .map(|(key, class)| (class.last_seen, key.clone()))
                .collect();
            ages.sort();
            for (_, key) in ages.into_iter().take(self.classes.len() - MAX_CLASSES) {
                self.classes.remove(&key);
            }
        }
        events
    }

    fn line(&mut self, raw: &str, now: Instant, events: &mut Vec<ScanEvent>) {
        self.lines_seen += 1;
        let raw = raw.trim_end();
        let line = truncate(raw, LINE_MAX_CHARS);
        let mut index = 0;
        while index < self.pending.len() {
            let pending = &mut self.pending[index];
            pending.lines.push(line.clone());
            pending.after_left -= 1;
            if pending.after_left == 0 {
                events.push(self.pending.remove(index).finish());
            } else {
                index += 1;
            }
        }
        if let Some(keyword) = self.matcher.check(raw) {
            self.hit(keyword, &line, now);
        }
        self.before.push_back(line);
        if self.before.len() > CONTEXT_LINES {
            self.before.pop_front();
        }
    }

    fn hit(&mut self, keyword: String, line: &str, now: Instant) {
        let key = error_class(line);
        if let Some(class) = self.classes.get_mut(&key) {
            if now.duration_since(class.last_seen) < CLASS_QUIET {
                class.last_seen = now;
                class.count += 1;
                return;
            }
        }
        if self.pending.len() >= MAX_PENDING || self.fresh_this_tick >= MAX_FRESH_PER_TICK {
            return;
        }
        self.fresh_this_tick += 1;
        let id = self.next_class_id;
        self.next_class_id += 1;
        self.classes.insert(
            key,
            Class {
                id,
                last_seen: now,
                count: 0,
                reported: 0,
            },
        );
        let mut lines: Vec<String> = self.before.iter().cloned().collect();
        lines.push(line.to_owned());
        self.pending.push(Pending {
            class_id: id,
            keyword,
            line: line.to_owned(),
            lines,
            after_left: CONTEXT_LINES,
            since: now,
        });
    }
}

#[cfg(test)]
#[path = "log_scan/tests.rs"]
mod tests;
