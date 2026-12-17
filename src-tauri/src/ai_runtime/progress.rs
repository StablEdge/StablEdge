//! 安装可观测性：行级日志（内存尾巴 + 落盘轮转）、用量采样与停滞判定。
//!
//! 设计动机：`hf download` / `uv sync` 会进入僵尸态——进程存活但零 CPU、零
//! 网络连接、零磁盘写入。此前 `run_command` 把 stdout 丢弃、stderr 只在失败
//! 时留 4 KiB 尾巴，UI 只有一句从头到尾不变的固定文案，用户无法区分"正在下载
//! 5.9 GB"与"已经挂死 10 分钟"。本模块提供三件可判定的事实：
//!
//! 1. [`InstallLog`]——子进程逐行输出，内存留尾巴供 UI 展示，同时落盘留证；
//! 2. [`UsageTracker`]——用量速率与"已多久没有增长"，不依赖解析任何工具的
//!    输出格式，因此工具换版本、换语言都不会失效；
//! 3. [`StallWatch`]——硬看门狗，供**可断点续传**的步骤在挂死后自杀重试。

use std::collections::VecDeque;
use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// 内存中保留、可经 `runtime.log_tail` 返回的最大行数。
pub const LOG_TAIL_LINES: usize = 200;
/// 日志文件体积上限；触顶时重写为最近 [`LOG_FILE_KEEP_LINES`] 行。
pub const LOG_FILE_MAX_BYTES: u64 = 2 * 1024 * 1024;
/// 轮转后保留的行数（> [`LOG_TAIL_LINES`]：文件比内存尾巴留得更长）。
pub const LOG_FILE_KEEP_LINES: usize = 500;
/// 单行截断长度：tqdm 进度条与 uv 的依赖解析报错都可能很长。
const MAX_LINE_CHARS: usize = 400;
/// 进度行落盘的最小间隔：tqdm 每秒几十次 `\r` 刷新，不节流会把文件写满。
const PROGRESS_WRITE_INTERVAL: Duration = Duration::from_secs(1);
/// 连续字母数字长度达到此值即视为令牌并掩码。取 48 而非 32：既覆盖宿主的
/// 64 位十六进制令牌，又保留 40 字符的 git revision 可读（后者是源码常量）。
const SECRET_RUN_CHARS: usize = 48;

/// 用量采样 TTL。UI 每 5s 轮询 `runtime.status`，而十几 GiB 的目录遍历要几百
/// 毫秒，每次现算会明显拖慢宿主；TTL 内复用上次读数。
const USAGE_TTL: Duration = Duration::from_secs(4);
/// 计算速率的最小采样窗口，避免除以过小的 dt 把抖动放大成假速率。
const RATE_MIN_WINDOW: Duration = Duration::from_secs(2);
/// 视为"有进展"的最小增量。低于此值算噪声：日志自身也在往同一棵目录树写。
const GROWTH_EPSILON: u64 = 256 * 1024;

/// 一次安装的日志缓冲。行来自子进程 stdout/stderr，按 `\n` 与 `\r` 切分
/// （tqdm 用 `\r` 原地刷新，只切 `\n` 会得到一整坨无法阅读的长行）。
pub struct InstallLog {
    path: PathBuf,
    lines: VecDeque<String>,
    progress: Option<String>,
    file_bytes: u64,
    last_progress_write: Option<Instant>,
    last_was_progress: bool,
}

impl InstallLog {
    pub fn new(path: PathBuf) -> Self {
        let file_bytes = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
        Self {
            path,
            lines: VecDeque::new(),
            progress: None,
            file_bytes,
            last_progress_write: None,
            last_was_progress: false,
        }
    }

    /// 记录一行子进程输出。`label` 为安装步骤名（如 `hf_download`）。
    pub fn push(&mut self, label: &str, line: &str) {
        let text = clean(line);
        if text.is_empty() {
            return;
        }
        let is_progress = text.contains('%');
        if is_progress {
            self.progress = Some(text.clone());
            // 进度行在内存里只留最新一条，否则 200 行尾巴会被进度条刷空，
            // 真正有诊断价值的前序步骤输出全被顶掉。
            if self.last_was_progress {
                self.lines.pop_back();
            }
        }
        let entry = format!(
            "{} [{label}] {text}",
            chrono::Local::now().format("%H:%M:%S")
        );
        self.lines.push_back(entry.clone());
        while self.lines.len() > LOG_TAIL_LINES {
            self.lines.pop_front();
        }
        self.last_was_progress = is_progress;
        if is_progress && !self.progress_write_due() {
            return;
        }
        self.append(&entry);
    }

    /// 最近一条进度行（含百分比），供 UI 直接展示上游工具的原始进度。
    pub fn progress(&self) -> Option<String> {
        self.progress.clone()
    }

    pub fn tail(&self, limit: usize) -> Vec<String> {
        let skip = self.lines.len().saturating_sub(limit.min(LOG_TAIL_LINES));
        self.lines.iter().skip(skip).cloned().collect()
    }

    #[cfg(test)]
    pub fn path(&self) -> &PathBuf {
        &self.path
    }

    /// 新任务开始：内存尾巴清空并在文件里留一条分隔，便于区分多次尝试。
    pub fn start_job(&mut self, job_id: &str) {
        self.lines.clear();
        self.progress = None;
        self.last_was_progress = false;
        self.last_progress_write = None;
        self.push("job", &format!("=== install job {job_id} ==="));
    }

    fn progress_write_due(&mut self) -> bool {
        let now = Instant::now();
        let due = self
            .last_progress_write
            .is_none_or(|at| now.duration_since(at) >= PROGRESS_WRITE_INTERVAL);
        if due {
            self.last_progress_write = Some(now);
        }
        due
    }

    fn append(&mut self, entry: &str) {
        if self.file_bytes > LOG_FILE_MAX_BYTES {
            self.rotate();
        }
        if let Some(parent) = self.path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
        else {
            return;
        };
        // 日志写失败不能影响安装本身，因此全程忽略 IO 错误。
        if writeln!(file, "{entry}").is_ok() {
            self.file_bytes += entry.len() as u64 + 1;
        }
    }

    /// 触顶时把文件重写为最近 [`LOG_FILE_KEEP_LINES`] 行（而非直接截断），
    /// 保证任何时刻打开日志都能看到最近一段完整上下文。
    fn rotate(&mut self) {
        let kept = std::fs::read_to_string(&self.path)
            .map(|text| {
                let lines: Vec<&str> = text.lines().collect();
                let skip = lines.len().saturating_sub(LOG_FILE_KEEP_LINES);
                lines[skip..].join("\n")
            })
            .unwrap_or_default();
        let mut body = kept;
        if !body.is_empty() {
            body.push('\n');
        }
        if std::fs::write(&self.path, &body).is_ok() {
            self.file_bytes = body.len() as u64;
        } else {
            // 重写失败时归零计数，避免每来一行都尝试轮转。
            self.file_bytes = 0;
        }
    }
}

/// 一次用量采样的结果。
pub struct UsageSample {
    pub used_bytes: u64,
    pub rate_bytes_per_sec: Option<u64>,
    /// 距上次"字节数明显增长"已过去多久。安装未在跑时为 `None`。
    pub stalled_ms: Option<u64>,
}

#[derive(Default)]
pub struct UsageTracker {
    cached: Option<(Instant, u64)>,
    anchor: Option<(Instant, u64)>,
    rate: Option<u64>,
    last_growth: Option<Instant>,
}

impl UsageTracker {
    /// TTL 内的可复用读数。返回 `None` 时调用方需重新测量后调 [`Self::record`]。
    ///
    /// 之所以把"测量"留给调用方：目录遍历在十几 GiB、数十万文件规模下要几百
    /// 毫秒到数秒，必须丢进 `spawn_blocking`，不能在 async 线程里同步跑。
    pub fn cached(&self) -> Option<UsageSample> {
        let now = Instant::now();
        self.cached
            .filter(|(at, _)| now.duration_since(*at) < USAGE_TTL)
            .map(|(_, used)| self.finish(now, used))
    }

    /// 记录一次新测量。
    pub fn record(&mut self, used: u64) -> UsageSample {
        let now = Instant::now();
        self.cached = Some((now, used));
        match self.anchor {
            None => {
                self.anchor = Some((now, used));
                self.last_growth = Some(now);
            }
            Some((at, anchor)) if now.duration_since(at) >= RATE_MIN_WINDOW => {
                let elapsed = now.duration_since(at).as_secs_f64();
                let delta = used.saturating_sub(anchor);
                self.rate = Some((delta as f64 / elapsed) as u64);
                if delta >= GROWTH_EPSILON {
                    self.last_growth = Some(now);
                }
                self.anchor = Some((now, used));
            }
            _ => {}
        }
        self.finish(now, used)
    }

    /// 任务开始/结束时清空历史，避免把上一次安装的速率与停滞时长带过来。
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    fn finish(&self, now: Instant, used_bytes: u64) -> UsageSample {
        UsageSample {
            used_bytes,
            rate_bytes_per_sec: self.rate,
            stalled_ms: self
                .last_growth
                .map(|at| now.duration_since(at).as_millis() as u64),
        }
    }
}

/// 停滞看门狗。只用于**可断点续传**的步骤（模型下载）：目录连续
/// `idle_limit` 没有字节增长即认定挂死，由调用方杀掉子进程后重试。
pub struct StallWatch {
    dirs: Vec<PathBuf>,
    idle_limit: Duration,
    poll: Duration,
}

impl StallWatch {
    pub fn new(dirs: Vec<PathBuf>, idle_limit: Duration, poll: Duration) -> Self {
        Self {
            dirs,
            idle_limit,
            poll,
        }
    }

    /// 直到判定停滞才返回。用于 `tokio::select!` 分支。
    pub async fn wait_for_stall(&self) {
        let mut best = 0u64;
        let mut since = Instant::now();
        loop {
            tokio::time::sleep(self.poll).await;
            let dirs = self.dirs.clone();
            let used = tokio::task::spawn_blocking(move || {
                dirs.iter()
                    .map(|dir| crate::plugin::layout::directory_usage(dir))
                    .sum::<u64>()
            })
            .await
            .unwrap_or(best);
            if used > best.saturating_add(GROWTH_EPSILON) {
                best = used;
                since = Instant::now();
            } else if since.elapsed() >= self.idle_limit {
                return;
            }
        }
    }
}

/// 清洗一行输出：去掉控制字符、掩码疑似令牌、截断超长行。
fn clean(line: &str) -> String {
    let trimmed = line.trim();
    let lower = trimmed.to_ascii_lowercase();
    // `Authorization: ...` / `Bearer ...` 是无歧义的凭据行，整行丢弃。
    if lower.contains("authorization:") || lower.contains("bearer ") {
        return "[redacted]".to_owned();
    }
    let masked = mask_secrets(trimmed);
    if masked.chars().count() <= MAX_LINE_CHARS {
        return masked;
    }
    masked.chars().take(MAX_LINE_CHARS).collect::<String>() + "…"
}

/// 掩码长连续字母数字串（令牌形态）。不用正则：这里每行都要跑，手写扫描
/// 更省依赖也更快。
fn mask_secrets(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut run = String::new();
    for ch in line.chars() {
        if ch.is_ascii_alphanumeric() {
            run.push(ch);
            continue;
        }
        flush_run(&mut run, &mut out);
        if !ch.is_control() {
            out.push(ch);
        }
    }
    flush_run(&mut run, &mut out);
    out
}

fn flush_run(run: &mut String, out: &mut String) {
    if run.len() >= SECRET_RUN_CHARS {
        out.push_str("[redacted]");
    } else {
        out.push_str(run);
    }
    run.clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn log() -> (tempfile::TempDir, InstallLog) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("install.log");
        (dir, InstallLog::new(path))
    }

    #[test]
    fn tail_keeps_most_recent_lines() {
        let (_dir, mut log) = log();
        for index in 0..(LOG_TAIL_LINES + 40) {
            log.push("uv_sync", &format!("line {index}"));
        }
        let tail = log.tail(LOG_TAIL_LINES);
        assert_eq!(tail.len(), LOG_TAIL_LINES);
        assert!(tail
            .last()
            .unwrap()
            .contains(&format!("line {}", LOG_TAIL_LINES + 40 - 1)));
        assert!(
            !tail.first().unwrap().contains("line 0"),
            "最早的行应被挤出内存尾巴"
        );
    }

    #[test]
    fn progress_lines_collapse_in_memory() {
        let (_dir, mut log) = log();
        log.push("hf_download", "starting");
        for percent in 1..=50 {
            log.push(
                "hf_download",
                &format!("gpt.pth: {percent}%|##  | 1.2G/3.2G"),
            );
        }
        let tail = log.tail(LOG_TAIL_LINES);
        assert_eq!(tail.len(), 2, "50 条进度刷新只应折叠成一条，得到 {tail:?}");
        assert!(tail[1].contains("50%"), "折叠后应保留最新进度");
        assert!(log.progress().unwrap().contains("50%"));
    }

    #[test]
    fn rotation_keeps_recent_lines_only() {
        let (_dir, mut log) = log();
        let filler = "x".repeat(MAX_LINE_CHARS - 20);
        let size = |log: &InstallLog| std::fs::metadata(log.path()).map(|m| m.len()).unwrap_or(0);
        // 一路写到文件触顶（按行数推算字节数太脆，直接看真实体积）。
        let mut index = 0;
        while size(&log) <= LOG_FILE_MAX_BYTES {
            log.push("uv_sync", &format!("{index} {filler}"));
            index += 1;
            assert!(index < 100_000, "写入未能触顶，检查 append 是否真的落盘");
        }
        let before = std::fs::read_to_string(log.path()).unwrap().lines().count();
        // 触顶后的下一行触发轮转：只保留最近 500 行 + 这一行。
        log.push("uv_sync", &format!("{index} {filler}"));
        let text = std::fs::read_to_string(log.path()).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert!(before > LOG_FILE_KEEP_LINES, "触顶前应远多于保留行数");
        assert_eq!(
            lines.len(),
            LOG_FILE_KEEP_LINES + 1,
            "触顶后应只剩最近 {LOG_FILE_KEEP_LINES} 行加新写入的一行"
        );
        assert!(
            size(&log) < LOG_FILE_MAX_BYTES,
            "轮转后体积必须回落到上限内"
        );
        assert!(
            lines.last().unwrap().contains(&index.to_string()),
            "轮转必须保留最新一行"
        );
    }

    #[test]
    fn secrets_are_masked_but_hashes_stay_readable() {
        let token = "a".repeat(64);
        let masked = clean(&format!("LEGACY_RUNTIME_TOKEN={token}"));
        assert!(!masked.contains(&token), "长令牌必须被掩码：{masked}");
        assert!(masked.contains("[redacted]"));
        // 40 字符的 git revision 属于源码常量，保持可读便于对账。
        let revision = "13495845e3028f0bb6ca1462ad22aa0e76349e40";
        assert!(clean(&format!("checkout {revision}")).contains(revision));
        assert_eq!(clean("Authorization: Bearer abc"), "[redacted]");
        // 模型文件名里的 token 前缀不是凭据，不能被整行丢掉。
        assert!(clean("downloading tokenizer.json").contains("tokenizer.json"));
    }

    #[test]
    fn long_lines_are_truncated() {
        let cleaned = clean(&"字".repeat(MAX_LINE_CHARS + 100));
        assert_eq!(
            cleaned.chars().count(),
            MAX_LINE_CHARS + 1,
            "截断并加省略号"
        );
    }

    #[test]
    fn tracker_reports_rate_and_stall() {
        let mut tracker = UsageTracker::default();
        assert!(tracker.cached().is_none(), "首次必须真实测量");
        let first = tracker.record(1024);
        assert_eq!(first.used_bytes, 1024);
        assert_eq!(first.stalled_ms, Some(0), "首次采样即视为刚有进展");
        // TTL 内复用读数，不再触发磁盘遍历。
        let cached = tracker.cached().expect("TTL 内应命中缓存");
        assert_eq!(cached.used_bytes, 1024);
    }

    #[test]
    fn tracker_reset_clears_history() {
        let mut tracker = UsageTracker::default();
        tracker.record(4096);
        tracker.reset();
        assert!(tracker.cached().is_none(), "reset 后缓存必须失效");
        let sample = tracker.record(8192);
        assert_eq!(sample.used_bytes, 8192);
        assert_eq!(sample.rate_bytes_per_sec, None);
    }

    #[tokio::test]
    async fn stall_watch_fires_when_directory_stops_growing() {
        let dir = tempfile::tempdir().unwrap();
        let watch = StallWatch::new(
            vec![dir.path().to_owned()],
            Duration::from_millis(60),
            Duration::from_millis(10),
        );
        // 目录始终为空 → 无增长 → 必须在 idle_limit 后判定停滞。
        tokio::time::timeout(Duration::from_secs(5), watch.wait_for_stall())
            .await
            .expect("看门狗应在空闲窗口后触发");
    }
}
