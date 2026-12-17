//! 默认忽略目录（用户 11-09 名单）的单测。工作区根**没有 `.gitignore`**（用户本机即如此）时：
//! - 应用私有目录、`.venv` / `__pycache__` / `.cache` 等、工作树 `wt-*` 里的写入一律不出批；
//! - `dist` / `build` 按规则忽略对待：增删不出批，已有文件的内容修改只进 `changed_files`；
//! - 普通源码目录照常上报；只认目录，同名普通文件不误伤；用户写了 `.gitignore` 时规则照常生效。

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use notify::event::{CreateKind, DataChange, ModifyKind, RemoveKind};
use notify::{Event, EventKind};

use super::batch::{Batch, BatchTiming};
use super::constants::{BUILD_OUTPUT_DIRS, COMMON_FIXED_IGNORED_DIRS};
use super::ignore_rules::{is_fixed_ignored_dir, IgnoreRules, Verdict};

const TIMING: BatchTiming = BatchTiming {
    debounce: Duration::from_millis(200),
    max_latency: Duration::from_millis(600),
    max_dirs: 200,
    max_files: 200,
};

const CONTENT: EventKind = EventKind::Modify(ModifyKind::Data(DataChange::Content));
const CREATE_FILE: EventKind = EventKind::Create(CreateKind::File);
const REMOVE_FILE: EventKind = EventKind::Remove(RemoveKind::File);

/// 终端日志相对私有目录的位置。
const TERMINAL_LOG: &str = ".cache/terminal_log";
/// 持续追加的次数（每次单独成批，等价于追加间隔长于去抖时间）。
const APPENDS: usize = 20;

/// 没有 `.gitignore` 的工作区：源码、私有目录日志、各类依赖 / 缓存 / 产物目录、工作树。
fn project() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    for sub in [
        "src",
        "dist",
        "build/sub",
        ".venv/Lib/site-packages",
        "venv",
        "python/app/__pycache__",
        "web/.next/cache",
        ".turbo",
        "packages/app/dist",
        "packages/app/.venv",
        "wt-x/src",
        "nested/wt-feature/src",
    ] {
        std::fs::create_dir_all(root.join(sub)).unwrap();
    }
    for private in [".stabledge", ".stabledge-internal"] {
        std::fs::create_dir_all(root.join(private).join(TERMINAL_LOG)).unwrap();
    }
    (dir, root)
}

fn event(kind: EventKind, path: &Path) -> Event {
    Event::new(kind).add_path(path.to_path_buf())
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn write(path: &Path) {
    std::fs::write(path, "x\n").unwrap();
}

/// 对每个路径写一次并吸收内容修改 + 新建 + 删除三种事件，返回出了几批。
fn batches_for(rules: &IgnoreRules, paths: &[PathBuf]) -> usize {
    let mut batches = 0;
    for path in paths {
        write(path);
        let mut batch = Batch::new(TIMING);
        let now = Instant::now();
        batch.absorb(rules, &event(CONTENT, path), now);
        batch.absorb(rules, &event(CREATE_FILE, path), now);
        batch.absorb(rules, &event(REMOVE_FILE, path), now);
        batches += usize::from(batch.take("R").is_some());
    }
    batches
}

#[test]
fn common_dirs_and_worktrees_are_fixed_ignored_by_name() {
    for name in COMMON_FIXED_IGNORED_DIRS {
        assert!(is_fixed_ignored_dir(name), "{name}");
    }
    for name in ["wt-x", "wt-perf-idle-045", "target", "target-codegen"] {
        assert!(is_fixed_ignored_dir(name), "{name}");
    }
    // 构建产物目录是规则级，不算固定目录；通配只认 `target*` / `wt-*` 前缀。
    for name in BUILD_OUTPUT_DIRS {
        assert!(!is_fixed_ignored_dir(name), "{name}");
    }
    for name in ["src", "wt", "my-wt-x", "venvs", ".cache-x", "pycache"] {
        assert!(!is_fixed_ignored_dir(name), "{name}");
    }
}

#[test]
fn no_gitignore_private_logs_and_noisy_dirs_never_reach_a_batch() {
    let (_dir, root) = project();
    assert!(!root.join(".gitignore").exists());
    let rules = IgnoreRules::load(&root);

    let mut log_batches = 0;
    for private in [".stabledge", ".stabledge-internal"] {
        let log = root.join(private).join(TERMINAL_LOG).join("term-1.txt");
        for line in 0..APPENDS {
            std::fs::write(&log, format!("line {line}\n")).unwrap();
            let mut batch = Batch::new(TIMING);
            batch.absorb(&rules, &event(CONTENT, &log), Instant::now());
            log_batches += usize::from(batch.take("R").is_some());
        }
    }
    assert_eq!(log_batches, 0, "终端日志持续追加不应出批");

    let noisy = [
        root.join(".venv/Lib/site-packages/pkg.py"),
        root.join("venv/pyvenv.cfg"),
        root.join("python/app/__pycache__/main.cpython-312.pyc"),
        root.join("web/.next/cache/chunk.js"),
        root.join(".turbo/run.log"),
        root.join("packages/app/.venv/x.py"),
        root.join("wt-x/src/main.ts"),
        root.join("nested/wt-feature/src/lib.rs"),
    ];
    for path in &noisy {
        assert_eq!(rules.classify(path), Verdict::Drop, "{}", path.display());
        assert!(!rules.in_rule_ignored_dir(path), "{}", path.display());
    }
    assert_eq!(batches_for(&rules, &noisy), 0);

    // `dist` / `build` 里的新建、删除与目录自身的 mtime 变化都不出批。
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    for path in [
        root.join("dist/chunk-1.js"),
        root.join("build/sub/out.bin"),
        root.join("packages/app/dist/index.js"),
    ] {
        write(&path);
        batch.absorb(&rules, &event(CREATE_FILE, &path), now);
        batch.absorb(&rules, &event(REMOVE_FILE, &path), now);
    }
    batch.absorb(&rules, &event(CONTENT, &root.join("dist")), now);
    batch.absorb(&rules, &event(CONTENT, &root.join("build/sub")), now);
    assert!(batch.take("R").is_none());
}

#[test]
fn no_gitignore_build_output_content_edit_only_lists_the_file() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let page = root.join("dist/index.html");
    let nested = root.join("packages/app/dist/app.html");
    write(&page);
    write(&nested);
    assert!(rules.in_rule_ignored_dir(&page));
    assert!(rules.in_rule_ignored_dir(&nested));
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    batch.absorb(&rules, &event(CONTENT, &page), now);
    batch.absorb(&rules, &event(CONTENT, &nested), now);
    let payload = batch.take("R").unwrap();
    assert_eq!(payload.changed_files, vec![text(&page), text(&nested)]);
    assert!(payload.dirs.is_empty() && payload.removed.is_empty());
    assert!(!payload.tracked_changed);
}

#[test]
fn no_gitignore_source_dir_changes_are_still_batched() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let edited = root.join("src/main.ts");
    let created = root.join("src/new.ts");
    write(&edited);
    write(&created);
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    batch.absorb(&rules, &event(CONTENT, &edited), now);
    batch.absorb(&rules, &event(CREATE_FILE, &created), now);
    let payload = batch.take("R").unwrap();
    assert_eq!(payload.changed_files, vec![text(&edited), text(&created)]);
    assert_eq!(payload.dirs, vec![text(&root.join("src"))]);
    assert!(payload.tracked_changed);
}

#[test]
fn files_named_like_ignored_dirs_are_not_ignored() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    // 名字与忽略目录完全相同（或只是前缀相同）的普通文件，根下与深层都照常上报。
    for rel in [
        ".cache",
        "__pycache__",
        "src/venv",
        "src/.next",
        "src/wt-x",
        "src/wt-notes.md",
        "src/dist",
        "src/build",
    ] {
        let path = root.join(rel);
        write(&path);
        assert!(path.is_file(), "{rel}");
        assert_eq!(rules.classify(&path), Verdict::Track, "{rel}");
        let mut batch = Batch::new(TIMING);
        batch.absorb(&rules, &event(CONTENT, &path), Instant::now());
        let payload = batch.take("R").unwrap();
        assert_eq!(payload.changed_files, vec![text(&path)], "{rel}");
        assert!(payload.tracked_changed, "{rel}");
    }
}

#[test]
fn ignored_dir_itself_appearing_only_refreshes_its_parent() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    for dir in [".venv", "wt-x", "dist", "python/app/__pycache__"] {
        let path = root.join(dir);
        assert_eq!(rules.classify(&path), Verdict::StructureOnly, "{dir}");
        let mut batch = Batch::new(TIMING);
        let create = EventKind::Create(CreateKind::Folder);
        batch.absorb(&rules, &event(create, &path), Instant::now());
        let payload = batch.take("R").unwrap();
        assert_eq!(payload.dirs, vec![text(path.parent().unwrap())], "{dir}");
        assert!(!payload.tracked_changed, "{dir}");
        assert!(payload.changed_files.is_empty(), "{dir}");
    }
}

#[test]
fn user_gitignore_rules_still_apply_alongside_defaults() {
    let (_dir, root) = project();
    std::fs::write(root.join(".gitignore"), "*.log\ngenerated/\n").unwrap();
    std::fs::create_dir_all(root.join("generated")).unwrap();
    let rules = IgnoreRules::load(&root);
    let log = root.join("src/debug.log");
    write(&log);
    assert_eq!(rules.classify(&log), Verdict::StructureOnly);
    let generated = root.join("generated/api.ts");
    write(&generated);
    assert_eq!(rules.classify(&generated), Verdict::Drop);
    assert!(rules.in_rule_ignored_dir(&generated));
    assert_eq!(
        rules.classify(&root.join(".venv/Lib/site-packages/pkg.py")),
        Verdict::Drop
    );
    assert_eq!(rules.classify(&root.join("src/main.ts")), Verdict::Track);
}
