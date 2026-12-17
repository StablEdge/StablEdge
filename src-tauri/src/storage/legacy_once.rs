//! 旧版数据导入的进程级去重。
//!
//! 各域的 legacy 导入本身幂等（DB 标记或内容 hash），但调用点挂在每次开库 / 每条路由上，
//! 稳态下每次都要多一次查询或文件探测。这里按「导入类别 + 用户目录」记住本进程已完成的导入，
//! 只有导入函数成功返回才记下；失败的下次仍会重试。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

fn completed() -> &'static Mutex<HashSet<(&'static str, PathBuf)>> {
    static COMPLETED: OnceLock<Mutex<HashSet<(&'static str, PathBuf)>>> = OnceLock::new();
    COMPLETED.get_or_init(|| Mutex::new(HashSet::new()))
}

fn is_done(kind: &'static str, root: &Path) -> bool {
    completed()
        .lock()
        .map(|done| done.contains(&(kind, root.to_path_buf())))
        .unwrap_or(false)
}

fn mark_done(kind: &'static str, root: &Path) {
    if let Ok(mut done) = completed().lock() {
        done.insert((kind, root.to_path_buf()));
    }
}

/// 本进程内 `(kind, root)` 首次成功前每次都执行 `import`，成功后直接跳过。
pub fn run<E>(
    kind: &'static str,
    root: &Path,
    import: impl FnOnce() -> Result<(), E>,
) -> Result<(), E> {
    if is_done(kind, root) {
        return Ok(());
    }
    import()?;
    mark_done(kind, root);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn skips_after_first_success_and_retries_after_failure() {
        let root = Path::new("legacy-once-test-root");
        let calls = Cell::new(0);

        let failed: Result<(), &str> = run("test.retry", root, || {
            calls.set(calls.get() + 1);
            Err("boom")
        });
        assert!(failed.is_err());

        for _ in 0..2 {
            run::<&str>("test.retry", root, || {
                calls.set(calls.get() + 1);
                Ok(())
            })
            .unwrap();
        }
        assert_eq!(calls.get(), 2);

        run::<&str>("test.retry", Path::new("another-root"), || {
            calls.set(calls.get() + 1);
            Ok(())
        })
        .unwrap();
        assert_eq!(calls.get(), 3);
    }
}
