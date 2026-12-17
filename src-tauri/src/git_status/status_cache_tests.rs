use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

const TEST_TTL: Duration = Duration::from_secs(60);
const SHORT_TTL: Duration = Duration::from_millis(20);
const WIDE: usize = 16;
const LOAD_DELAY: Duration = Duration::from_millis(50);
const CONCURRENT_REQUESTS: usize = 8;

type TestCache = StatusCache<u32, String>;

/// 生产里缓存键是规范化后的真实路径；失效按真实路径解析，所以测试也用临时目录。
fn real_dirs(names: &[&str]) -> (tempfile::TempDir, Vec<PathBuf>) {
    let dir = tempfile::tempdir().unwrap();
    let paths = names
        .iter()
        .map(|name| {
            let path = dir.path().join(name);
            std::fs::create_dir_all(&path).unwrap();
            path.canonicalize().unwrap()
        })
        .collect();
    (dir, paths)
}

fn counting_loader(
    calls: &Arc<AtomicUsize>,
    value: u32,
) -> impl FnOnce() -> BoxFuture<'static, Result<u32, String>> {
    let calls = calls.clone();
    move || {
        calls.fetch_add(1, Ordering::SeqCst);
        async move {
            tokio::time::sleep(LOAD_DELAY).await;
            Ok(value)
        }
        .boxed()
    }
}

#[tokio::test]
async fn concurrent_requests_for_same_repo_load_once() {
    let cache = Arc::new(TestCache::new(TEST_TTL, WIDE));
    let calls = Arc::new(AtomicUsize::new(0));
    let root = PathBuf::from("/repo/a");
    let tasks: Vec<_> = (0..CONCURRENT_REQUESTS)
        .map(|_| {
            let (cache, calls, root) = (cache.clone(), calls.clone(), root.clone());
            tokio::spawn(async move { cache.get_or_load(&root, counting_loader(&calls, 7)).await })
        })
        .collect();
    for task in tasks {
        assert_eq!(task.await.unwrap(), Ok(7));
    }
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn fresh_result_is_reused_within_ttl() {
    let cache = TestCache::new(TEST_TTL, WIDE);
    let calls = Arc::new(AtomicUsize::new(0));
    let root = Path::new("/repo/a");
    assert_eq!(
        cache.get_or_load(root, counting_loader(&calls, 1)).await,
        Ok(1)
    );
    assert_eq!(
        cache.get_or_load(root, counting_loader(&calls, 2)).await,
        Ok(1)
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn expired_result_reloads() {
    let cache = TestCache::new(SHORT_TTL, WIDE);
    let calls = Arc::new(AtomicUsize::new(0));
    let root = Path::new("/repo/a");
    assert_eq!(
        cache.get_or_load(root, counting_loader(&calls, 1)).await,
        Ok(1)
    );
    tokio::time::sleep(SHORT_TTL * 2).await;
    assert_eq!(
        cache.get_or_load(root, counting_loader(&calls, 2)).await,
        Ok(2)
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn invalidate_forces_reload_for_repo_parent_and_nested() {
    let cache = TestCache::new(TEST_TTL, WIDE);
    let calls = Arc::new(AtomicUsize::new(0));
    let (_dir, paths) = real_dirs(&["repo", "repo/sub", "other"]);
    let (repo, nested, other) = (&paths[0], &paths[1], &paths[2]);
    for root in [repo, nested, other] {
        cache
            .get_or_load(root, counting_loader(&calls, 1))
            .await
            .unwrap();
    }
    // 仓库里一个已删除（不存在）的文件：按最近存在的祖先解析，所在仓库失效，无关仓库不受影响。
    cache.invalidate(&repo.join("src").join("gone.rs"));
    assert_eq!(
        cache.get_or_load(repo, counting_loader(&calls, 2)).await,
        Ok(2)
    );
    assert_eq!(
        cache.get_or_load(other, counting_loader(&calls, 3)).await,
        Ok(1)
    );
    // 仓库根上的写操作：其下的子仓库一并失效。
    cache.invalidate(repo);
    assert_eq!(
        cache.get_or_load(nested, counting_loader(&calls, 4)).await,
        Ok(4)
    );
    cache.invalidate_all();
    assert_eq!(
        cache.get_or_load(other, counting_loader(&calls, 5)).await,
        Ok(5)
    );
}

#[tokio::test]
async fn sibling_with_common_prefix_is_not_invalidated() {
    let cache = TestCache::new(TEST_TTL, WIDE);
    let calls = Arc::new(AtomicUsize::new(0));
    let (_dir, paths) = real_dirs(&["repo", "repo-two"]);
    let sibling = &paths[1];
    cache
        .get_or_load(sibling, counting_loader(&calls, 1))
        .await
        .unwrap();
    cache.invalidate(&paths[0]);
    assert_eq!(
        cache.get_or_load(sibling, counting_loader(&calls, 2)).await,
        Ok(1)
    );
}

#[tokio::test]
async fn invalidation_during_load_discards_in_flight_result() {
    let cache = Arc::new(TestCache::new(TEST_TTL, WIDE));
    let calls = Arc::new(AtomicUsize::new(0));
    let (_dir, paths) = real_dirs(&["repo"]);
    let root = paths[0].clone();
    let first = {
        let (cache, calls, root) = (cache.clone(), calls.clone(), root.clone());
        tokio::spawn(async move { cache.get_or_load(&root, counting_loader(&calls, 1)).await })
    };
    // 等加载真正开始（已登记为在途）再失效，不依赖调度时序。
    while calls.load(Ordering::SeqCst) == 0 {
        tokio::task::yield_now().await;
    }
    cache.invalidate(&root);
    assert_eq!(first.await.unwrap(), Ok(1));
    // 失效前已在途的结果不写回缓存：下一次重新加载。
    assert_eq!(
        cache.get_or_load(&root, counting_loader(&calls, 2)).await,
        Ok(2)
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn failures_are_not_cached() {
    let cache = TestCache::new(TEST_TTL, WIDE);
    let root = Path::new("/repo/a");
    let failed = cache
        .get_or_load(root, || async { Err::<u32, String>("boom".into()) })
        .await;
    assert_eq!(failed, Err("boom".to_string()));
    assert_eq!(cache.get_or_load(root, || async { Ok(3) }).await, Ok(3));
}

#[tokio::test]
async fn loads_are_capped_but_all_eventually_succeed() {
    const CAP: usize = 2;
    let cache = Arc::new(TestCache::new(TEST_TTL, CAP));
    let running = Arc::new(AtomicUsize::new(0));
    let peak = Arc::new(AtomicUsize::new(0));
    let tasks: Vec<_> = (0..CONCURRENT_REQUESTS)
        .map(|index| {
            let (cache, running, peak) = (cache.clone(), running.clone(), peak.clone());
            tokio::spawn(async move {
                let root = PathBuf::from(format!("/repo/{index}"));
                cache
                    .get_or_load(&root, move || async move {
                        let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                        peak.fetch_max(now, Ordering::SeqCst);
                        tokio::time::sleep(LOAD_DELAY).await;
                        running.fetch_sub(1, Ordering::SeqCst);
                        Ok::<u32, String>(index as u32)
                    })
                    .await
            })
        })
        .collect();
    for (index, task) in tasks.into_iter().enumerate() {
        // 超出上限的只排队，不会被拒绝。
        assert_eq!(task.await.unwrap(), Ok(index as u32));
    }
    assert_eq!(peak.load(Ordering::SeqCst), CAP);
}

#[test]
fn cache_key_normalizes_separators_and_verbatim_prefix() {
    let plain = cache_key(Path::new(r"C:\Work\Repo\"));
    let verbatim = cache_key(Path::new(r"\\?\C:\Work\Repo"));
    assert_eq!(plain, verbatim);
    assert!(!plain.ends_with(SEPARATOR));
}

#[test]
fn key_label_keeps_only_last_segment() {
    assert_eq!(key_label("c:/users/someone/repo"), "repo");
}
