use super::*;
use crate::edit_cache::snapshot_before_write;

struct Sandbox {
    root: PathBuf,
}

impl Sandbox {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("ec_changes_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("work")).unwrap();
        Self { root }
    }

    fn user_root(&self) -> PathBuf {
        self.root.join("user")
    }

    fn file(&self, name: &str) -> PathBuf {
        self.root.join("work").join(name)
    }

    /// 模拟安全网关：写前快照，落盘，再累加过程增删行。
    fn agent_write(&self, thread: &str, path: &Path, content: &str) {
        let before = std::fs::read(path).unwrap_or_default();
        snapshot_before_write(&self.user_root(), thread, path).unwrap();
        std::fs::write(path, content).unwrap();
        let dir = crate::edit_cache::cache_dir_for(&self.user_root(), thread, path);
        record_churn(&dir, &before, content.as_bytes()).unwrap();
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn path_of(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

#[test]
fn lists_created_and_modified_files_against_first_baseline() {
    let sb = Sandbox::new("list");
    let existing = sb.file("a.txt");
    std::fs::write(&existing, "one\ntwo\nthree\n").unwrap();
    sb.agent_write("t1", &existing, "one\nTWO\nthree\n");
    sb.agent_write("t1", &existing, "one\nTWO\nthree\nfour\n");
    let created = sb.file("new.txt");
    sb.agent_write("t1", &created, "x\ny\n");
    sb.agent_write("t1", &created, "x\ny\nz\n");

    let changes = list_changes(&sb.user_root(), "t1");
    assert_eq!(changes.len(), 2);
    assert_eq!(changes[0].path, path_of(&existing));
    assert_eq!(changes[0].kind, EditChangeKind::Modified);
    assert_eq!((changes[0].added, changes[0].removed), (2, 1));
    assert_eq!(changes[1].path, path_of(&created));
    assert_eq!(changes[1].kind, EditChangeKind::Created);
    assert_eq!((changes[1].added, changes[1].removed), (3, 0));
}

#[test]
fn threads_accumulate_independently() {
    let sb = Sandbox::new("threads");
    let file = sb.file("a.txt");
    std::fs::write(&file, "base\n").unwrap();
    sb.agent_write("t1", &file, "t1 edit\n");
    assert_eq!(list_changes(&sb.user_root(), "t1").len(), 1);
    assert!(list_changes(&sb.user_root(), "t2").is_empty());
}

#[test]
fn reverting_to_baseline_by_hand_drops_the_entry() {
    let sb = Sandbox::new("same");
    let file = sb.file("a.txt");
    std::fs::write(&file, "base\n").unwrap();
    sb.agent_write("t1", &file, "edited\n");
    std::fs::write(&file, "base\n").unwrap();
    assert!(list_changes(&sb.user_root(), "t1").is_empty());
}

#[test]
fn keep_resets_the_baseline_to_the_current_content() {
    let sb = Sandbox::new("keep");
    let file = sb.file("a.txt");
    std::fs::write(&file, "base\n").unwrap();
    sb.agent_write("t1", &file, "v1\n");
    assert_eq!(keep_changes(&sb.user_root(), "t1", None), 1);
    assert!(list_changes(&sb.user_root(), "t1").is_empty());

    sb.agent_write("t1", &file, "v2\n");
    let diff = change_diff(&sb.user_root(), "t1", &path_of(&file)).unwrap();
    assert_eq!(diff.original, "v1\n");
    assert_eq!(diff.modified, "v2\n");
}

#[test]
fn undo_restores_modified_and_deletes_created() {
    let sb = Sandbox::new("undo");
    let file = sb.file("a.txt");
    std::fs::write(&file, "base\n").unwrap();
    sb.agent_write("t1", &file, "edited\n");
    let created = sb.file("new.txt");
    sb.agent_write("t1", &created, "new\n");

    let out = undo_changes(&sb.user_root(), "t1", None, |_| true);
    assert_eq!(out.restored, 2);
    assert!(out.failed.is_empty());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "base\n");
    assert!(!created.exists());
    assert!(list_changes(&sb.user_root(), "t1").is_empty());
}

#[test]
fn undo_restores_a_file_deleted_after_the_edit() {
    let sb = Sandbox::new("deleted");
    let file = sb.file("a.txt");
    std::fs::write(&file, "base\n").unwrap();
    sb.agent_write("t1", &file, "edited\n");
    std::fs::remove_file(&file).unwrap();

    let changes = list_changes(&sb.user_root(), "t1");
    assert_eq!(changes[0].kind, EditChangeKind::Deleted);
    undo_changes(&sb.user_root(), "t1", None, |_| true);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "base\n");
}

#[test]
fn undo_only_touches_selected_paths_and_keeps_denied_ones() {
    let sb = Sandbox::new("select");
    let a = sb.file("a.txt");
    let b = sb.file("b.txt");
    std::fs::write(&a, "a\n").unwrap();
    std::fs::write(&b, "b\n").unwrap();
    sb.agent_write("t1", &a, "a2\n");
    sb.agent_write("t1", &b, "b2\n");

    let out = undo_changes(&sb.user_root(), "t1", Some(&[path_of(&a)]), |_| false);
    assert_eq!(out.failed, vec![path_of(&a)]);
    assert_eq!(list_changes(&sb.user_root(), "t1").len(), 2);

    undo_changes(&sb.user_root(), "t1", Some(&[path_of(&a)]), |_| true);
    let left = list_changes(&sb.user_root(), "t1");
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].path, path_of(&b));
}

#[test]
fn binary_files_report_no_line_stats_or_diff() {
    let sb = Sandbox::new("binary");
    let file = sb.file("a.bin");
    std::fs::write(&file, [0u8, 1, 2]).unwrap();
    snapshot_before_write(&sb.user_root(), "t1", &file).unwrap();
    std::fs::write(&file, [0u8, 9, 9]).unwrap();

    let changes = list_changes(&sb.user_root(), "t1");
    assert!(changes[0].binary);
    assert!(change_diff(&sb.user_root(), "t1", &path_of(&file)).is_none());
}

#[test]
fn verbatim_prefixed_paths_are_reported_and_undone_in_plain_form() {
    let sb = Sandbox::new("verbatim");
    let file = sb.file("a.txt");
    std::fs::write(&file, "base\n").unwrap();
    let canonical = file.canonicalize().unwrap();
    sb.agent_write("t1", &canonical, "edited\n");

    let changes = list_changes(&sb.user_root(), "t1");
    assert_eq!(changes.len(), 1);
    assert!(!changes[0].path.starts_with(r"\\?\"));
    assert_eq!(
        Path::new(&changes[0].path).canonicalize().unwrap(),
        canonical
    );

    let out = undo_changes(
        &sb.user_root(),
        "t1",
        Some(&[changes[0].path.clone()]),
        |_| true,
    );
    assert_eq!(out.restored, 1);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "base\n");
}

#[test]
fn legacy_verbatim_origin_records_are_normalised_on_read() {
    let sb = Sandbox::new("legacy");
    let file = sb.file("a.txt");
    std::fs::write(&file, "base\n").unwrap();
    sb.agent_write("t1", &file, "edited\n");
    let dir = std::fs::read_dir(thread_dir(&sb.user_root(), "t1"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let verbatim = file.canonicalize().unwrap();
    std::fs::write(dir.join(ORIGIN_FILE), verbatim.to_string_lossy().as_bytes()).unwrap();

    let changes = list_changes(&sb.user_root(), "t1");
    assert_eq!(changes[0].path, external_string(&verbatim));
    assert!(change_diff(&sb.user_root(), "t1", &changes[0].path).is_some());
}

#[test]
fn partial_keep_moves_the_baseline_without_reordering() {
    let sb = Sandbox::new("partial");
    let first = sb.file("a.txt");
    std::fs::write(&first, "a\nb\nc\n").unwrap();
    sb.agent_write("t1", &first, "A\nb\nC\n");
    let second = sb.file("new.txt");
    sb.agent_write("t1", &second, "x\ny\n");

    let user = sb.user_root();
    assert!(set_baseline(&user, "t1", &path_of(&first), "A\nb\nc\n").unwrap());
    assert!(set_baseline(&user, "t1", &path_of(&second), "x\n").unwrap());
    assert!(!set_baseline(&user, "t1", &path_of(&sb.file("none.txt")), "").unwrap());

    let changes = list_changes(&user, "t1");
    assert_eq!(changes[0].path, path_of(&first));
    assert_eq!((changes[0].added, changes[0].removed), (1, 1));
    assert_eq!(changes[1].kind, EditChangeKind::Modified);

    undo_changes(&user, "t1", None, |_| true);
    assert_eq!(std::fs::read_to_string(&first).unwrap(), "A\nb\nc\n");
    assert_eq!(std::fs::read_to_string(&second).unwrap(), "x\n");
}

#[test]
fn churn_counts_lines_that_the_net_diff_no_longer_shows() {
    let sb = Sandbox::new("churn");
    let created = sb.file("new.txt");
    sb.agent_write("t1", &created, "a\nb\nc\n");
    sb.agent_write("t1", &created, "a\nc\nd\n");

    let change = &list_changes(&sb.user_root(), "t1")[0];
    assert_eq!((change.added, change.removed), (3, 0));
    assert_eq!((change.churn_added, change.churn_removed), (4, 1));
}

#[test]
fn keep_and_undo_reset_churn_but_partial_keep_does_not() {
    let sb = Sandbox::new("churn_reset");
    let file = sb.file("a.txt");
    std::fs::write(&file, "base\n").unwrap();
    sb.agent_write("t1", &file, "v1\n");
    let user = sb.user_root();
    assert!(set_baseline(&user, "t1", &path_of(&file), "base\nhalf\n").unwrap());
    assert_eq!(list_changes(&user, "t1")[0].churn_added, 1);

    keep_changes(&user, "t1", None);
    sb.agent_write("t1", &file, "v2\n");
    let change = &list_changes(&user, "t1")[0];
    assert_eq!((change.churn_added, change.churn_removed), (1, 1));

    undo_changes(&user, "t1", None, |_| true);
    sb.agent_write("t1", &file, "v1\nmore\n");
    let change = &list_changes(&user, "t1")[0];
    assert_eq!((change.churn_added, change.churn_removed), (1, 0));
}

#[test]
fn churn_skips_binary_writes_and_unrecorded_files() {
    let sb = Sandbox::new("churn_skip");
    let file = sb.file("a.bin");
    std::fs::write(&file, [0u8, 1]).unwrap();
    sb.agent_write("t1", &file, "text now\n");
    assert_eq!(list_changes(&sb.user_root(), "t1")[0].churn_added, 0);

    let untracked = sb.root.join("user").join("elsewhere");
    record_churn(&untracked, b"", b"x\n").unwrap();
    assert!(!untracked.join(CHURN_FILE).exists());
}

#[test]
fn line_stats_ignore_unchanged_head_and_tail() {
    assert_eq!(line_stats("a\nb\nc\n", "a\nB\nc\n"), (1, 1));
    assert_eq!(line_stats("", "a\nb\n"), (2, 0));
    assert_eq!(line_stats("a\nb\n", "a\n"), (0, 1));
}
