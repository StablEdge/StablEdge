use super::*;
#[cfg(windows)]
use std::time::Instant;

const ROOT: u32 = 100;
const CHILD: u32 = 200;
const GRANDCHILD: u32 = 300;
const UNRELATED: u32 = 900;
const SYSTEM_PID: u32 = 4;
/// 真实快照除了时限本身，再给调度留的余量。
#[cfg(windows)]
const CAPTURE_SLACK: Duration = Duration::from_millis(500);

fn entry(pid: u32, parent_pid: u32, name: &str) -> ProcessEntry {
    ProcessEntry {
        pid,
        parent_pid,
        name: name.to_string(),
        path: None,
    }
}

fn pids(entries: &[ProcessEntry]) -> Vec<u32> {
    entries.iter().map(|e| e.pid).collect()
}

#[test]
fn descendants_follow_parent_pids_and_skip_unrelated() {
    let table = [
        entry(SYSTEM_PID, 0, "System"),
        entry(ROOT, SYSTEM_PID, "msedge.exe"),
        entry(CHILD, ROOT, "msedge.exe"),
        entry(GRANDCHILD, CHILD, "msedge.exe"),
        entry(UNRELATED, SYSTEM_PID, "msedge.exe"),
    ];
    let snapshot = select(ROOT, &table);
    assert_eq!(pids(&snapshot.tree), vec![CHILD, GRANDCHILD]);
    assert!(snapshot.updaters.is_empty());
    assert_eq!(snapshot.job_active_processes, None);
}

#[test]
fn pid_cycles_do_not_loop() {
    // PID 复用会让父子链绕回来：根的 PID 又出现在后代下面、同一个 PID 出现两次。
    let table = [
        entry(CHILD, ROOT, "msedge.exe"),
        entry(GRANDCHILD, CHILD, "msedge.exe"),
        entry(ROOT, GRANDCHILD, "msedge.exe"),
        entry(CHILD, GRANDCHILD, "msedge.exe"),
    ];
    let snapshot = select(ROOT, &table);
    assert_eq!(pids(&snapshot.tree), vec![CHILD, GRANDCHILD]);
}

#[test]
fn updater_processes_are_matched_case_insensitively() {
    let table = [
        entry(CHILD, SYSTEM_PID, "SETUP.EXE"),
        entry(GRANDCHILD, SYSTEM_PID, "microsoftedgeupdate.exe"),
        entry(UNRELATED, SYSTEM_PID, "setup.exe.bak"),
        entry(ROOT, SYSTEM_PID, "msedge.exe"),
    ];
    let snapshot = select(ROOT, &table);
    assert_eq!(pids(&snapshot.updaters), vec![CHILD, GRANDCHILD]);
    assert!(snapshot.tree.is_empty());
}

#[test]
fn the_tree_is_capped() {
    let first_child = ROOT + 1;
    let count = MAX_LISTED_PROCESSES as u32 * 2;
    let table: Vec<ProcessEntry> = (first_child..first_child + count)
        .map(|pid| entry(pid, ROOT, "msedge.exe"))
        .collect();
    let snapshot = select(ROOT, &table);
    assert_eq!(snapshot.tree.len(), MAX_LISTED_PROCESSES);

    let updaters: Vec<ProcessEntry> = (first_child..first_child + count)
        .map(|pid| entry(pid, SYSTEM_PID, UPDATER_EXE_NAMES[0]))
        .collect();
    assert_eq!(select(ROOT, &updaters).updaters.len(), MAX_LISTED_PROCESSES);
}

#[test]
fn summaries_prefer_full_paths() {
    let full = r"C:\Program Files (x86)\Microsoft\Edge\Application\158.0.4370.33\msedge.exe";
    let snapshot = ProcessSnapshot {
        tree: vec![
            ProcessEntry {
                path: Some(full.to_string()),
                ..entry(CHILD, ROOT, "msedge.exe")
            },
            entry(GRANDCHILD, CHILD, "msedge.exe"),
        ],
        updaters: vec![entry(UNRELATED, SYSTEM_PID, "setup.exe")],
        job_active_processes: Some(2),
    };
    assert_eq!(
        snapshot.tree_summary(),
        format!("pid={CHILD} ppid={ROOT} {full}{ENTRY_SEPARATOR}pid={GRANDCHILD} ppid={CHILD} msedge.exe")
    );
    assert_eq!(
        snapshot.updaters_summary(),
        format!("pid={UNRELATED} ppid={SYSTEM_PID} setup.exe")
    );
    assert_eq!(ProcessSnapshot::default().tree_summary(), "");
}

// 真拍 Toolhelp 快照，只有 Windows 有（mac 分支加门控，保护清单 §62）。
#[cfg(windows)]
#[tokio::test]
async fn capturing_our_own_process_tree_is_read_only_and_bounded() {
    let active = Some(3);
    let started = Instant::now();
    let snapshot = capture(std::process::id(), active)
        .await
        .expect("Toolhelp32 snapshot of the test process");
    assert!(started.elapsed() < SNAPSHOT_TIMEOUT + CAPTURE_SLACK);
    assert_eq!(snapshot.job_active_processes, active);
    assert!(snapshot.tree.len() <= MAX_LISTED_PROCESSES);

    let own_image = win::image_path(std::process::id()).expect("own image path");
    assert!(Path::new(&own_image).is_absolute(), "{own_image}");
}

#[test]
fn the_diagnosis_line_tolerates_missing_fields() {
    let exe = Path::new(r"C:\does-not-exist\msedge.exe");
    let evidence = UpdateEvidence::default();
    log_launch_failure(exe, &LaunchFailure::Other(String::new()), &evidence);
    let with_snapshot = LaunchFailure::PipeClosed {
        exit_code: Some(0),
        message: String::new(),
        snapshot: Some(ProcessSnapshot::default()),
        leftover: None,
    };
    log_launch_failure(exe, &with_snapshot, &evidence);
}
