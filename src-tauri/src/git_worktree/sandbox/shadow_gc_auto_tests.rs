//! 影子仓库回收的触发（问题 ㉑）：启动 / 切换账号不跑；每日自动回收按落盘时间节流，
//! 只回收另起过根、留下旧链的仓库；手动回收照旧回收全部。

use std::path::Path;

use tempfile::tempdir;

use super::gc_policy::AUTO_GC_INTERVAL;
use super::shadow::SNAPSHOT_REF;
use super::shadow_chain::has_abandoned;
use super::shadow_chain_tests::{create, exists, non_git, remove, shadow_dir};
use super::shadow_gc::collect_auto;
use super::shadow_gc_schedule::{claim, read, stamp_path};
use super::tests::{git, git_available};
use super::*;

const HOUR_MS: i64 = 60 * 60 * 1000;
/// 测试用的「现在」：远离 0，减去间隔后仍为正。
const NOW_MS: i64 = 1_000 * 24 * HOUR_MS;
const PACK_EXT: &str = "pack";

fn interval_ms() -> i64 {
    AUTO_GC_INTERVAL.as_millis() as i64
}

/// 对象库里的包文件数：没 `repack` 过的影子仓库只有松散对象。
fn packs(git_dir: &Path) -> usize {
    std::fs::read_dir(git_dir.join("objects").join("pack"))
        .map(|entries| {
            entries
                .flatten()
                .filter(|entry| entry.path().extension().is_some_and(|ext| ext == PACK_EXT))
                .count()
        })
        .unwrap_or(0)
}

fn write_stamp(user_root: &Path, at_ms: i64) {
    let body = format!(r#"{{"lastRunAtMs":{at_ms}}}"#);
    std::fs::write(stamp_path(user_root), body).unwrap();
}

/// 拍一条链（a、b），分支删光后另起根（c）：返回旧链的第一个快照与新的根快照。
async fn leave_old_chain(u: &Path, p: &Path) -> (String, String) {
    std::fs::write(p.join("app.txt"), "first\n").unwrap();
    let old = create(u, p, "a").await;
    std::fs::write(p.join("app.txt"), "second\n").unwrap();
    create(u, p, "b").await;
    remove(u, "a").await;
    remove(u, "b").await;
    std::fs::write(p.join("app.txt"), "third\n").unwrap();
    let fresh = create(u, p, "c").await;
    (old, fresh)
}

/// 还有分支、快照一直接链（x 留着，y 删掉）：没有另起根。返回 x 的快照。
async fn keep_chain(u: &Path, p: &Path) -> String {
    std::fs::write(p.join("notes.txt"), "one\n").unwrap();
    let base = create(u, p, "x").await;
    std::fs::write(p.join("notes.txt"), "two\n").unwrap();
    create(u, p, "y").await;
    remove(u, "y").await;
    base
}

#[tokio::test]
async fn recover_does_not_run_shadow_gc() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), project.path());
    let (old, fresh) = leave_old_chain(u, p).await;
    let shadow = shadow_dir(u, p);
    assert!(has_abandoned(&shadow), "root snapshot leaves the marker");

    recover(u).await;
    assert!(
        exists(&shadow, &old),
        "startup must not prune the old chain"
    );
    assert!(exists(&shadow, &fresh));
    assert_eq!(packs(&shadow), 0, "startup must not repack");
    assert!(has_abandoned(&shadow), "marker kept for the next daily gc");
    assert!(
        read(&stamp_path(u)).is_none(),
        "startup records no shadow gc"
    );
}

#[tokio::test]
async fn auto_gc_skips_repos_without_old_chain() {
    let (user_root, with_old, clean) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(with_old.path()).await || !non_git(clean.path()).await {
        return;
    }
    let u = user_root.path();
    let (old, fresh) = leave_old_chain(u, with_old.path()).await;
    let base = keep_chain(u, clean.path()).await;
    let (abandoned, chained) = (shadow_dir(u, with_old.path()), shadow_dir(u, clean.path()));
    assert!(has_abandoned(&abandoned));
    assert!(
        !has_abandoned(&chained),
        "chained snapshots leave no marker"
    );

    let done = collect_auto(u).await;
    assert_eq!(
        (
            done.collected,
            done.skipped_clean,
            done.skipped_busy,
            done.skipped_locked
        ),
        (1, 1, 0, 0)
    );
    // 留下旧链的仓库照旧回收：旧快照离开磁盘，新根与快照 ref 还在，标记清掉。
    assert!(!exists(&abandoned, &old), "old chain collected");
    assert!(exists(&abandoned, &fresh));
    assert_eq!(git(&abandoned, &["rev-parse", SNAPSHOT_REF]), fresh);
    assert!(packs(&abandoned) > 0);
    assert!(!has_abandoned(&abandoned));
    // 没有旧链的仓库不 repack、不 prune。
    assert_eq!(packs(&chained), 0, "clean repo not repacked");
    assert!(exists(&chained, &base));

    // 回收之后没有再另起根：下一次自动回收两个都跳过。
    let again = collect_auto(u).await;
    assert_eq!((again.collected, again.skipped_clean), (0, 2));
}

#[tokio::test]
async fn manual_gc_still_collects_every_shadow_repo() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), project.path());
    let base = keep_chain(u, p).await;
    let shadow = shadow_dir(u, p);
    assert!(!has_abandoned(&shadow));

    gc(u).await.unwrap();
    assert!(
        packs(&shadow) > 0,
        "manual gc repacks repos without old chain too"
    );
    assert!(exists(&shadow, &base));
    assert!(read(&stamp_path(u)).is_some(), "manual gc records its run");
}

#[test]
fn shadow_gc_stamp_throttles_across_restarts() {
    let user_root = tempdir().unwrap();
    let u = user_root.path();
    // 沙箱目录还没有：没有影子仓库可回收，什么都不写。
    assert!(!claim(u, NOW_MS));
    assert!(!stamp_path(u).exists());
    std::fs::create_dir_all(sandboxes_root(u)).unwrap();

    // 从未运行：跑，并记下这次时间；间隔内再问不跑。
    assert!(claim(u, NOW_MS));
    assert_eq!(read(&stamp_path(u)), Some(NOW_MS));
    assert!(!claim(u, NOW_MS + HOUR_MS));
    assert_eq!(read(&stamp_path(u)), Some(NOW_MS));

    // 模拟重启：只剩上一个进程写下的文件（写盘成功时本进程不另记时间），间隔内照样跳过、不改文件。
    let recent = NOW_MS - interval_ms() + HOUR_MS;
    write_stamp(u, recent);
    assert!(!claim(u, NOW_MS));
    assert_eq!(read(&stamp_path(u)), Some(recent));

    // 超过间隔：跑，并写入新时间。
    write_stamp(u, NOW_MS - interval_ms() - 1);
    assert!(claim(u, NOW_MS));
    assert_eq!(read(&stamp_path(u)), Some(NOW_MS));

    // 文件损坏、时间在未来（时钟回拨）：按从未运行处理。
    std::fs::write(stamp_path(u), b"{oops").unwrap();
    assert!(claim(u, NOW_MS));
    assert_eq!(read(&stamp_path(u)), Some(NOW_MS));
    write_stamp(u, NOW_MS + HOUR_MS);
    assert!(claim(u, NOW_MS));
    assert_eq!(read(&stamp_path(u)), Some(NOW_MS));
}
