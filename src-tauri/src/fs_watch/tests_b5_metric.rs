//! 场景计数（0.4.5 止血 b，宿主侧）：终端日志持续追加到 `.stabledge/.cache/terminal_log`
//! （`.gitignore` 里写了 `.stabledge/`）时，监听一共出了多少批、带了多少个 `changed_files`。
//! 每批都会让前端做一次磁盘核对，所以批数就是前端被叫醒的次数。
//!
//! 只用基线已有的接口（`Batch` / `IgnoreRules`），可以原样拣到基线上跑：基线每次追加都出一批，
//! 断言会失败但计数照样打印。
//!
//! 运行：`cargo test --bin agent-desktop b5_metric -- --nocapture --test-threads=1`
//! 输出形如 `[b5-metric] fswatch-terminal-log-200 <指标>=<数>`。

use std::path::Path;
use std::time::{Duration, Instant};

use notify::event::{DataChange, ModifyKind};
use notify::{Event, EventKind};

use super::batch::{Batch, BatchTiming};
use super::ignore_rules::IgnoreRules;

const SCENARIO: &str = "fswatch-terminal-log-200";
/// 日志追加次数（每次追加单独成一个去抖窗口，等价于追加间隔长于去抖时间）。
const APPENDS: usize = 200;
const ROOT_LABEL: &str = "R";

const TIMING: BatchTiming = BatchTiming {
    debounce: Duration::from_millis(200),
    max_latency: Duration::from_millis(600),
    max_dirs: 200,
    max_files: 200,
};

const CONTENT: EventKind = EventKind::Modify(ModifyKind::Data(DataChange::Content));

fn content_event(path: &Path) -> Event {
    Event::new(CONTENT).add_path(path.to_path_buf())
}

#[test]
fn b5_metric_terminal_log_appends_do_not_wake_the_frontend() {
    let dir = tempfile::tempdir().expect("root");
    let root = dir.path();
    std::fs::write(root.join(".gitignore"), ".stabledge/\n").expect("gitignore");
    let log_dir = root.join(".stabledge").join(".cache").join("terminal_log");
    std::fs::create_dir_all(&log_dir).expect("log dir");
    let log = log_dir.join("term-1.txt");
    let open_file = root.join("main.ts");
    std::fs::write(&open_file, "v1\n").expect("open file");
    let rules = IgnoreRules::load(root);

    let mut batches = 0usize;
    let mut changed_files = 0usize;
    for line in 0..APPENDS {
        std::fs::write(&log, format!("line {line}\n")).expect("append");
        let mut batch = Batch::new(TIMING);
        batch.absorb(&rules, &content_event(&log), Instant::now());
        if let Some(payload) = batch.take(ROOT_LABEL) {
            batches += 1;
            changed_files += payload.changed_files.len();
        }
    }
    println!("[b5-metric] {SCENARIO} appends={APPENDS}");
    println!("[b5-metric] {SCENARIO} batches={batches}");
    println!("[b5-metric] {SCENARIO} changed_files={changed_files}");

    // 对照：外部程序改已打开的文件照样出批。
    std::fs::write(&open_file, "v2\n").expect("edit open file");
    let mut batch = Batch::new(TIMING);
    batch.absorb(&rules, &content_event(&open_file), Instant::now());
    let open_batches = usize::from(batch.take(ROOT_LABEL).is_some());
    println!("[b5-metric] {SCENARIO} open_file_edit_batches={open_batches}");

    assert_eq!(open_batches, 1, "外部改已打开的文件必须出批");
    assert_eq!(batches, 0, "终端日志追加不应出批");
    assert_eq!(changed_files, 0);
}
