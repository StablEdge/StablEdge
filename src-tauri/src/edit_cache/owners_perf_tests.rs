//! 场景计数（0.4.5 止血 a，宿主侧）：长期使用后的 `cache/edits`（上千个对话、每个几条记录）
//! 里反复跨对话查找同一文件，每次查找花多少时间、多少次文件操作。
//!
//! 只用基线已有的接口（`find_pending_in_project` / `snapshot_before_write` / `open_user_db`），
//! 可以原样拣到基线上跑：基线每次查找都整扫，计数随对话数线性增长，断言会失败但计数照样打印。
//!
//! 运行（只跑本场景，避免别的测试污染进程级 IO 计数）：
//! `cargo test --bin agent-desktop b5_metric -- --nocapture --test-threads=1`
//! 输出形如 `[b5-metric] pending-find-1362-threads <指标>=<数>`。

use std::path::{Path, PathBuf};
use std::time::Instant;

use rusqlite::params;
use tempfile::tempdir;

use super::find_pending_in_project;
use crate::edit_cache::constants::{CREATED_MARKER, EDITS_SUBDIR, ORIGIN_FILE};
use crate::edit_cache::snapshot_before_write;
use crate::state::paths::CACHE;
use crate::storage::db::open_user_db;

const SCENARIO: &str = "pending-find-1362-threads";
/// 回归报告里的真实规模：1362 个对话目录。
const THREADS: usize = 1362;
/// 每个对话目录里与目标文件无关的记录条数。
const ENTRIES_PER_THREAD: usize = 4;
/// 缓存里有、`thread` 表里没有的残留对话目录。
const GHOST_THREADS: usize = 20;
/// 反复查找的次数（编辑器标签在流式输出期间被反复触发）。
const LOOKUPS: usize = 50;
const PROJECT: &str = "ws-perf";
/// 两个写过目标文件的对话（下标）。
const WRITERS: [usize; 2] = [100, 900];

fn thread_id(index: usize) -> String {
    format!("thread-{index:04}")
}

/// 手工铺一条「新建文件」记录：新建标记 + 原路径旁注（与 `record_baseline` 落盘形态一致）。
fn fake_entry(edits: &Path, thread: &str, index: usize, work: &Path) {
    let dir = edits
        .join(thread)
        .join(format!("fake-{index}.txt-0000000000000000"));
    std::fs::create_dir_all(&dir).expect("entry dir");
    std::fs::write(dir.join(CREATED_MARKER), b"").expect("marker");
    let origin = work.join(thread).join(format!("fake-{index}.txt"));
    std::fs::write(dir.join(ORIGIN_FILE), origin.to_string_lossy().as_bytes()).expect("origin");
}

fn seed_threads(user_root: &Path) {
    let mut conn = open_user_db(user_root).expect("db");
    let tx = conn.transaction().expect("tx");
    for index in 0..THREADS {
        tx.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, workspace_uuid) \
             VALUES (?1, ?2, '{}', '1', ?3)",
            params![thread_id(index), format!("对话 {index}"), PROJECT],
        )
        .expect("insert thread");
    }
    tx.commit().expect("commit");
}

/// 进程级 IO 计数（读操作数, 其它操作数）；只有 Windows 有。
#[cfg(windows)]
fn io_ops() -> Option<(u64, u64)> {
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetProcessIoCounters, IO_COUNTERS,
    };
    let mut counters = IO_COUNTERS::default();
    // 当前进程的伪句柄无需关闭；counters 是本栈上的有效指针。
    let ok = unsafe { GetProcessIoCounters(GetCurrentProcess(), &mut counters) };
    (ok != 0).then_some((counters.ReadOperationCount, counters.OtherOperationCount))
}

#[cfg(not(windows))]
fn io_ops() -> Option<(u64, u64)> {
    None
}

fn delta(before: Option<(u64, u64)>, after: Option<(u64, u64)>) -> Option<(u64, u64)> {
    let ((r0, o0), (r1, o1)) = (before?, after?);
    Some((r1.saturating_sub(r0), o1.saturating_sub(o0)))
}

#[test]
fn b5_metric_pending_find_in_large_cache() {
    let user = tempdir().expect("user root");
    let work = tempdir().expect("work");
    let root = user.path();
    seed_threads(root);
    let edits = root.join(CACHE).join(EDITS_SUBDIR);
    for index in 0..THREADS {
        let thread = thread_id(index);
        for entry in 0..ENTRIES_PER_THREAD {
            fake_entry(&edits, &thread, entry, work.path());
        }
    }
    for ghost in 0..GHOST_THREADS {
        fake_entry(&edits, &format!("ghost-{ghost}"), 0, work.path());
    }
    let target: PathBuf = work.path().join("shared.ts");
    std::fs::write(&target, "base\n").expect("seed target");
    for (round, writer) in WRITERS.iter().enumerate() {
        snapshot_before_write(root, &thread_id(*writer), &target).expect("snapshot");
        std::fs::write(&target, format!("edited {round}\n")).expect("write target");
    }
    let target_text = target.to_string_lossy().into_owned();
    let find =
        || find_pending_in_project(root, Some(PROJECT), &target_text, |_| None).expect("find");

    let cold_started = Instant::now();
    let cold_before = io_ops();
    let first = find();
    let cold_io = delta(cold_before, io_ops());
    let cold_ms = cold_started.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(first.len(), WRITERS.len(), "两个对话都写过目标文件");

    let warm_started = Instant::now();
    let warm_before = io_ops();
    for _ in 1..LOOKUPS {
        assert_eq!(find().len(), WRITERS.len());
    }
    let warm_io = delta(warm_before, io_ops());
    let warm_calls = (LOOKUPS - 1) as f64;
    let warm_ms = warm_started.elapsed().as_secs_f64() * 1000.0 / warm_calls;

    println!("[b5-metric] {SCENARIO} threads={THREADS}");
    println!("[b5-metric] {SCENARIO} lookups={LOOKUPS}");
    println!("[b5-metric] {SCENARIO} first_call_ms={cold_ms:.2}");
    println!("[b5-metric] {SCENARIO} avg_call_ms_after_first={warm_ms:.3}");
    if let (Some((cold_reads, cold_other)), Some((reads, other))) = (cold_io, warm_io) {
        let avg_ops = (reads + other) as f64 / warm_calls;
        println!("[b5-metric] {SCENARIO} first_call_read_ops={cold_reads}");
        println!("[b5-metric] {SCENARIO} first_call_other_ops={cold_other}");
        println!(
            "[b5-metric] {SCENARIO} avg_read_ops_after_first={:.1}",
            reads as f64 / warm_calls
        );
        println!(
            "[b5-metric] {SCENARIO} avg_other_ops_after_first={:.1}",
            other as f64 / warm_calls
        );
        // 修复后：首次之后不再随对话数整扫，每次的文件操作数远小于对话数。
        assert!(
            avg_ops < THREADS as f64,
            "每次查找平均 {avg_ops:.1} 次文件操作，不应随对话数（{THREADS}）整扫"
        );
    }
}
