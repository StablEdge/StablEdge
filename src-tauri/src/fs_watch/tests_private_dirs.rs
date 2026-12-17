//! 应用私有目录（`.stabledge*` / `.sd*`，含 `.cache/terminal_log`）里的变化不出批；
//! 普通文件、规则忽略目录里的内容修改照常出批（回归：外部程序改已打开的文件照样被发现）。

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use notify::event::{CreateKind, DataChange, ModifyKind, RemoveKind};
use notify::{Event, EventKind};

use super::batch::{Batch, BatchTiming};
use super::constants::APP_PRIVATE_DIRS;
use super::ignore_rules::{is_fixed_ignored_dir, IgnoreRules, Verdict};

const TIMING: BatchTiming = BatchTiming {
    debounce: Duration::from_millis(200),
    max_latency: Duration::from_millis(600),
    max_dirs: 200,
    max_files: 200,
};

const CONTENT: EventKind = EventKind::Modify(ModifyKind::Data(DataChange::Content));

/// 终端日志相对私有目录的位置。
const TERMINAL_LOG: &str = ".cache/terminal_log";

/// 与真实仓库一样：`.gitignore` 里写了 `.stabledge/` 等目录（只靠规则时内容修改会上报）。
const GITIGNORE: &str = ".stabledge/\n.stabledge-internal/\ndist/\n";

fn project() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    std::fs::write(root.join(".gitignore"), GITIGNORE).unwrap();
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::create_dir_all(root.join("dist")).unwrap();
    for private in [".stabledge", ".stabledge-internal", ".sd-internal"] {
        std::fs::create_dir_all(root.join(private).join(TERMINAL_LOG)).unwrap();
    }
    // 项目标记 `.sd` 在真实项目里是文件。
    std::fs::write(root.join(".sd"), "{}").unwrap();
    (dir, root)
}

fn event(kind: EventKind, path: &Path) -> Event {
    Event::new(kind).add_path(path.to_path_buf())
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn append(path: &Path) {
    std::fs::write(path, "line\n").unwrap();
}

fn private_logs(root: &Path) -> Vec<PathBuf> {
    [".stabledge", ".stabledge-internal", ".sd-internal"]
        .iter()
        .map(|dir| root.join(dir).join(TERMINAL_LOG).join("term-1.txt"))
        .collect()
}

#[test]
fn app_private_dirs_are_fixed_ignored() {
    for name in APP_PRIVATE_DIRS {
        assert!(is_fixed_ignored_dir(name), "{name}");
    }
    assert!(!is_fixed_ignored_dir(".stabledge-notes-x"));
    assert!(!is_fixed_ignored_dir("sd"));
}

#[test]
fn private_dir_changes_never_reach_a_batch() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    for log in private_logs(&root) {
        append(&log);
        // 就算 `.gitignore` 写了它，也不走「规则忽略目录也报内容修改」那条路。
        assert!(!rules.in_rule_ignored_dir(&log), "{}", log.display());
        assert_eq!(rules.classify(&log), Verdict::Drop);
        batch.absorb(&rules, &event(CONTENT, &log), now);
        batch.absorb(
            &rules,
            &event(EventKind::Create(CreateKind::File), &log),
            now,
        );
        batch.absorb(
            &rules,
            &event(EventKind::Remove(RemoveKind::File), &log),
            now,
        );
    }
    // 标记文件 `.sd` 的内容变化也不出批。
    batch.absorb(&rules, &event(CONTENT, &root.join(".sd")), now);
    assert!(batch.take("R").is_none());
}

#[test]
fn private_dir_itself_appearing_only_refreshes_its_parent() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let private = root.join(".stabledge");
    assert_eq!(rules.classify(&private), Verdict::StructureOnly);
    let mut batch = Batch::new(TIMING);
    batch.absorb(
        &rules,
        &event(EventKind::Create(CreateKind::Folder), &private),
        Instant::now(),
    );
    let payload = batch.take("R").unwrap();
    assert_eq!(payload.dirs, vec![text(&root)]);
    assert!(!payload.tracked_changed);
    assert!(payload.changed_files.is_empty());
}

/// 回归：外部程序修改已打开的文件，照样出批（进 `changed_files`、触发 git 刷新）；
/// 与终端日志的持续追加混在同一批里时，只有普通文件被列出。
#[test]
fn regression_external_edit_of_open_file_is_still_batched() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    let open_file = root.join("src/main.ts");
    let built_page = root.join("dist/index.html");
    append(&open_file);
    append(&built_page);
    for log in private_logs(&root) {
        append(&log);
        batch.absorb(&rules, &event(CONTENT, &log), now);
    }
    batch.absorb(&rules, &event(CONTENT, &open_file), now);
    batch.absorb(&rules, &event(CONTENT, &built_page), now);
    let payload = batch.take("R").unwrap();
    assert_eq!(
        payload.changed_files,
        vec![text(&built_page), text(&open_file)]
    );
    assert!(payload.tracked_changed);
    assert!(!payload.changed_files_overflow && !payload.overflow);
}
