//! 跨模块结构不变量（编译/测试期门禁）。
//!
//! 评审 §1 静态门禁：`state` 模块**生产区**对 lifecycle `Arc<RwLock<...>>`
//! 的写入路径必须收敛到 [`crate::state::lifecycle::set_lifecycle_snapshot`]，
//! 业务路径不得再以任何形态拿到 lifecycle 的 `RwLockWriteGuard`，也不得
//! 直接调 `crate::crash::record_lifecycle`。
//!
//! 这条测试存在的意义：单元测试
//! `set_lifecycle_snapshot_propagates_to_crash_global_cache` 只锁住 helper
//! 本身的语义；如果有人把 helper 绕过去，业务态可以被推进而 crash 缓存又
//! 落后，宿主在该缝隙 panic 时 crash 报告的 `lifecycle` 字段就会和真相
//! 不一致——我们要在编译/测试期就把这种回归挡掉。
//!
//! P7-4 拆分后扫描范围扩展到 `state/` 目录下**所有**生产源文件：
//!
//! - `lifecycle.rs`：唯一允许的 helper 定义点，必须出现一次
//!   `*lifecycle.write().await = snapshot.clone();` 与一次
//!   `crate::crash::record_lifecycle(`。
//! - 其它 `state/*.rs`：禁止出现任何 `(lifecycle|lifecycle_handle|sidecar_lifecycle).write()`
//!   或 `crate::crash::record_lifecycle(` 的生产区出现。
//!
//! 本仓库 lifecycle handle 命名稳定收敛到三种：函数参数 `lifecycle`、
//! `lifecycle_handle`，以及 `AppState` 字段名 `sidecar_lifecycle`。业务路径
//! 里只要拿了写锁，无论后面用赋值还是 guard，都会被本扫描看到。

const LIFECYCLE_WRITE_PATTERNS: &[&str] = &[
    "lifecycle.write()",
    "lifecycle_handle.write()",
    "sidecar_lifecycle.write()",
];
const RECORD_LIFECYCLE_CALL: &str = "crate::crash::record_lifecycle(";
const TEST_MODULE_SENTINEL: &str = "\n#[cfg(test)]\nmod tests";
const TEST_MODULE_SENTINEL_SHORT: &str = "\n#[cfg(test)]\nmod ";

fn production_segment(full: &str) -> String {
    let normalized = full.replace("\r\n", "\n");
    if let Some((prod, _)) = normalized.split_once(TEST_MODULE_SENTINEL) {
        return prod.to_string();
    }
    if let Some((prod, _)) = normalized.split_once(TEST_MODULE_SENTINEL_SHORT) {
        return prod.to_string();
    }
    normalized
}

/// 判定 `line` 是否属于注释/文档行——以 `//` 开头（忽略前导空白）即视为
/// 注释。门禁扫描需要跳过文档片段里抄写的"魔法字面量"，否则
/// `*lifecycle.write().await = snapshot.clone();` 出现在 doc 注释里也会
/// 被误判成第二处生产写锁。
fn is_comment_line(line: &str) -> bool {
    line.trim_start().starts_with("//")
}

/// 评审 §1 静态门禁：lifecycle 写锁与 crash 全局缓存 record 调用必须**仅**
/// 出现在 `state::lifecycle::set_lifecycle_snapshot` 唯一一行。
///
/// 扫描方式：
/// 1. 对 `lifecycle.rs` 的生产区，按下列模式各匹配恰好 1 次，且匹配的
///    `lifecycle.write()` 行必须形如 helper 体内的赋值。
/// 2. 对 `state/` 内其他生产文件，按 `LIFECYCLE_WRITE_PATTERNS` /
///    `RECORD_LIFECYCLE_CALL` 全部匹配 0 次。
#[test]
fn state_lifecycle_writes_go_through_set_lifecycle_snapshot() {
    let lifecycle_src = include_str!("lifecycle.rs").to_string();
    let lifecycle_prod = production_segment(&lifecycle_src);

    assert_eq!(
        lifecycle_src
            .replace("\r\n", "\n")
            .matches(TEST_MODULE_SENTINEL)
            .count(),
        1,
        "expected exactly one `#[cfg(test)] mod tests` block in state/lifecycle.rs; \
         scanning helper relies on this invariant"
    );

    let lifecycle_write_calls: Vec<(&str, &str)> = lifecycle_prod
        .lines()
        .filter(|line| !is_comment_line(line))
        .flat_map(|line| {
            LIFECYCLE_WRITE_PATTERNS
                .iter()
                .filter(move |p| line.contains(*p))
                .map(move |p| (*p, line))
        })
        .collect();
    assert_eq!(
        lifecycle_write_calls.len(),
        1,
        "exactly one lifecycle write-lock acquisition expected (inside \
         set_lifecycle_snapshot helper); got {} occurrences: {:?}",
        lifecycle_write_calls.len(),
        lifecycle_write_calls
    );
    let (matched_pattern, matched_line) = lifecycle_write_calls[0];
    assert_eq!(
        matched_pattern, "lifecycle.write()",
        "the only allowed lifecycle write must use the helper-local \
         parameter name `lifecycle`; got pattern `{}` on line `{}`",
        matched_pattern, matched_line
    );
    assert!(
        matched_line.contains("*lifecycle.write().await = snapshot.clone()"),
        "the only allowed lifecycle write-lock must be the helper line \
         `*lifecycle.write().await = snapshot.clone();`; got: `{}`",
        matched_line
    );

    let record_calls: Vec<&str> = lifecycle_prod
        .lines()
        .filter(|line| !is_comment_line(line) && line.contains(RECORD_LIFECYCLE_CALL))
        .collect();
    assert_eq!(
        record_calls.len(),
        1,
        "crate::crash::record_lifecycle must only be invoked inside \
         set_lifecycle_snapshot helper; got {} occurrences: {:?}",
        record_calls.len(),
        record_calls
    );

    // 其它 state 文件：lifecycle write 与 record_lifecycle 都不允许出现。
    for (label, src) in [
        ("state/mod.rs", include_str!("mod.rs")),
        ("state/initialize.rs", include_str!("initialize.rs")),
        (
            "state/sidecar_runtime.rs",
            include_str!("sidecar_runtime.rs"),
        ),
        (
            "state/sidecar_runtime/startup.rs",
            include_str!("sidecar_runtime/startup.rs"),
        ),
        (
            "state/sidecar_runtime/scope_push.rs",
            include_str!("sidecar_runtime/scope_push.rs"),
        ),
        ("state/stream_abort.rs", include_str!("stream_abort.rs")),
        ("state/types.rs", include_str!("types.rs")),
        ("state/paths.rs", include_str!("paths.rs")),
        (
            "state/sidecar_lifecycle.rs",
            include_str!("sidecar_lifecycle.rs"),
        ),
    ] {
        let prod = production_segment(src);
        let writes: Vec<(&str, &str)> = prod
            .lines()
            .filter(|line| !is_comment_line(line))
            .flat_map(|line| {
                LIFECYCLE_WRITE_PATTERNS
                    .iter()
                    .filter(move |p| line.contains(*p))
                    .map(move |p| (*p, line))
            })
            .collect();
        assert!(
            writes.is_empty(),
            "{} must not acquire lifecycle write lock outside lifecycle.rs helper; got {:?}",
            label,
            writes
        );

        let records: Vec<&str> = prod
            .lines()
            .filter(|line| !is_comment_line(line) && line.contains(RECORD_LIFECYCLE_CALL))
            .collect();
        assert!(
            records.is_empty(),
            "{} must not invoke crate::crash::record_lifecycle outside lifecycle.rs helper; got {:?}",
            label,
            records
        );
    }
}
