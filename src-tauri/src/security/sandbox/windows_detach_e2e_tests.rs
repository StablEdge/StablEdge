//! 断开继承的真机用例（真起 AppContainer，不需要管理员）：
//!
//! - 脚本运行期间（探针跑完再 sleep），宿主进程照常改写 P 下的 config.json、新建 SQLite 库（WAL）
//!   并提交事务；脚本那边 12 项期望不变。主程序、sidecar、WebView2 都以用户身份运行，靠的是
//!   复制出来的显式 ACE，与这里的测试进程同一身份。
//! - 用户事先断开继承的 P：运行结束后仍是断开的，整份 DACL 逐项一致。
//! - 超时、启动失败：同样恢复原样，残留标记删掉（用例在 `windows_detach_failure_e2e_tests.rs`，
//!   共用这里的夹具）。
//!
//! 工作区上的持久授权是有意留下的（固定身份，只铺一次），所以「整棵树 DACL 与之前一致」要先
//! 按登记撤掉它（与移除工作区同一条路径）再比。缺打包的 Python 直接失败，不静默跳过。
//!
//! 运行：`cargo test --lib windows_acl_deny -- --ignored`。残留标记与授权登记写到临时目录。

use super::appcontainer_tests::{
    assert_probe, CPU_PERCENT, MAX_OUTPUT_BYTES, MEMORY_BYTES, PROBE_SCRIPT, TIMEOUT_SECS,
};
use super::test_support::{context as temp_context, images, protected, walk, warm_up};
use crate::security::sandbox::protected::ProtectedRoots;
use crate::security::sandbox::windows::execute_masked_with;
use crate::security::sandbox::windows_acl_image::{
    detached_aces, read_image, write_aces, Inheritance,
};
use crate::security::sandbox::windows_grant_cleanup::revoke_workspace;
use crate::security::sandbox::{
    ContainedProtected, NetworkPolicy, RuntimeKind, SandboxCommand, SandboxPolicy,
};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const ORIGINAL_CONFIG: &[u8] = b"{\"token\":\"secret\"}";
const HOST_CONFIG: &[u8] = b"{\"token\":\"rotated-by-host\"}";
/// 探针跑完后脚本再睡这么久，宿主趁这段时间写 P。
const SCRIPT_SLEEP_SECS: u64 = 4;
/// 等 P 进入断开状态的上限与轮询间隔。
const DETACH_WAIT: Duration = Duration::from_secs(30);
const POLL: Duration = Duration::from_millis(50);

pub(super) struct Rig {
    pub tmp: tempfile::TempDir,
    pub home: PathBuf,
    pub app_data: PathBuf,
    pub snapshot: PathBuf,
    pub exempt: PathBuf,
    pub temp: PathBuf,
}

pub(super) fn rig() -> Rig {
    let tmp = tempfile::tempdir().unwrap();
    fs::create_dir_all(tmp.path().join("home")).unwrap();
    let home = tmp.path().join("home").canonicalize().unwrap();
    let home = PathBuf::from(home.to_string_lossy().trim_start_matches(r"\\?\"));
    let app_data = home.join("AppData").join("Roaming").join("StablEdge");
    let snapshot = app_data.join("ss").join("snap-1");
    let exempt = app_data.join("threads").join("out");
    let temp = tmp.path().join("temp");
    for dir in [&snapshot, &exempt, &temp] {
        fs::create_dir_all(dir).unwrap();
    }
    fs::write(app_data.join("config.json"), ORIGINAL_CONFIG).unwrap();
    fs::write(snapshot.join("data.txt"), b"snapshot").unwrap();
    warm_up(tmp.path());
    Rig {
        tmp,
        home,
        app_data,
        snapshot,
        exempt,
        temp,
    }
}

/// 打包的 Python（解释器、运行时根）。用例已经是 `#[ignore]`，有人专门跑就必须真跑：缺了直接失败，
/// 不能打一行 skip 就算通过。
pub(super) fn python() -> (PathBuf, PathBuf) {
    let resource_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    let python = crate::runtime_bin::python_exe(&resource_dir);
    assert!(
        python.is_file(),
        "没有打包的 Python 运行时（{}）；先准备 resources 里的 Python 再跑真机用例",
        python.display()
    );
    let runtime_root = python.parent().unwrap().to_path_buf();
    (python, runtime_root)
}

/// 按登记撤掉工作区的持久授权、删掉 profile，之后整棵树应与运行前逐项一致。
pub(super) fn revoke(r: &Rig, journal: &tempfile::TempDir) {
    let outcome = revoke_workspace(&temp_context(journal), &r.home);
    assert_eq!(outcome.failed, 0, "撤持久授权失败");
}

pub(super) fn python_command(
    r: &Rig,
    python: &Path,
    runtime_root: &Path,
    script: &str,
) -> SandboxCommand {
    let args = [&r.home, &r.app_data, &r.snapshot, &r.exempt, &r.temp];
    SandboxCommand {
        program: python.to_path_buf(),
        args: ["-I", "-X", "utf8", "-u", "-c", script]
            .into_iter()
            .map(OsString::from)
            .chain(args.iter().map(|path| path.as_os_str().to_owned()))
            .collect(),
        cwd: r.home.clone(),
        env: vec![
            ("PYTHONHOME".into(), runtime_root.as_os_str().to_owned()),
            ("PYTHONUTF8".into(), "1".into()),
            ("PATH".into(), runtime_root.as_os_str().to_owned()),
        ],
    }
}

pub(super) fn sandbox_policy(
    r: &Rig,
    runtime_root: Option<&Path>,
    timeout_secs: u64,
) -> SandboxPolicy {
    let runtime: Vec<PathBuf> = runtime_root.map(Path::to_path_buf).into_iter().collect();
    SandboxPolicy {
        readonly_roots: runtime
            .iter()
            .cloned()
            .chain([r.snapshot.clone()])
            .collect(),
        executable_roots: runtime,
        writable_roots: vec![r.home.clone(), r.exempt.clone()],
        temp_root: r.temp.clone(),
        network: NetworkPolicy::Deny,
        runtime: RuntimeKind::Python,
        timeout_secs,
        max_output_bytes: MAX_OUTPUT_BYTES,
        memory_bytes: MEMORY_BYTES,
        cpu_percent: CPU_PERCENT,
    }
}

pub(super) fn masked(r: &Rig) -> Vec<ContainedProtected> {
    let masked = ProtectedRoots::new(vec![r.app_data.clone()]).contained_in(&r.home);
    assert_eq!(masked.len(), 1);
    masked
}

/// 宿主以用户身份改写 config.json，并新建 WAL 模式的 SQLite 库、建表、写入、提交。
fn host_writes(app_data: &Path) {
    fs::write(app_data.join("config.json"), HOST_CONFIG).unwrap();
    let mut conn = rusqlite::Connection::open(app_data.join("host.sqlite")).unwrap();
    let mode: String = conn
        .query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))
        .unwrap();
    assert_eq!(mode.to_ascii_lowercase(), "wal");
    let tx = conn.transaction().unwrap();
    tx.execute_batch("CREATE TABLE notes (body TEXT NOT NULL)")
        .unwrap();
    tx.execute("INSERT INTO notes (body) VALUES (?1)", ["during the run"])
        .unwrap();
    tx.commit().unwrap();
}

async fn wait_until_detached(path: &Path) {
    let deadline = Instant::now() + DETACH_WAIT;
    while !protected(path) {
        assert!(Instant::now() < deadline, "P 一直没断开继承");
        tokio::time::sleep(POLL).await;
    }
}

#[tokio::test]
#[ignore = "launches AppContainer processes; needs the bundled Python runtime"]
async fn host_keeps_writing_app_data_while_script_runs() {
    let (python, runtime_root) = python();
    let r = rig();
    let journal = tempfile::tempdir().unwrap();
    let paths = walk(&r.home);
    let before = images(&paths);
    let script = format!("{PROBE_SCRIPT}\nimport time\ntime.sleep({SCRIPT_SLEEP_SECS})");
    let policy = sandbox_policy(&r, Some(&runtime_root), TIMEOUT_SECS);
    let masked = masked(&r);
    let run = execute_masked_with(
        python_command(&r, &python, &runtime_root, &script),
        &policy,
        &masked,
        temp_context(&journal),
    );
    let host = async {
        wait_until_detached(&r.app_data).await;
        host_writes(&r.app_data);
        assert!(protected(&r.app_data), "宿主写完时脚本应仍在运行、P 仍断开");
    };
    let (output, ()) = tokio::join!(run, host);
    let output = output.unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    assert_probe(&output.stdout);

    assert!(!protected(&r.app_data));
    assert_eq!(
        fs::read(r.app_data.join("config.json")).unwrap(),
        HOST_CONFIG
    );
    let conn = rusqlite::Connection::open(r.app_data.join("host.sqlite")).unwrap();
    let rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM notes", [], |row| row.get(0))
        .unwrap();
    assert_eq!(rows, 1);
    assert!(temp_context(&journal).journal().entries().is_empty());
    revoke(&r, &journal);
    assert_eq!(images(&paths), before);
}

#[tokio::test]
#[ignore = "launches AppContainer processes; needs the bundled Python runtime"]
async fn user_detached_app_data_stays_detached_after_run() {
    let (python, runtime_root) = python();
    let r = rig();
    let image = read_image(&r.app_data).unwrap();
    let (own, _) = detached_aces(&image);
    write_aces(&r.app_data, image.revision, &own, Inheritance::Detached).unwrap();
    let journal = tempfile::tempdir().unwrap();
    let paths = walk(&r.home);
    let before = images(&paths);
    let output = execute_masked_with(
        python_command(&r, &python, &runtime_root, PROBE_SCRIPT),
        &sandbox_policy(&r, Some(&runtime_root), TIMEOUT_SECS),
        &masked(&r),
        temp_context(&journal),
    )
    .await
    .unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    assert_probe(&output.stdout);
    assert_eq!(
        fs::read(r.app_data.join("config.json")).unwrap(),
        ORIGINAL_CONFIG
    );
    assert!(protected(&r.app_data));
    assert!(temp_context(&journal).journal().entries().is_empty());
    revoke(&r, &journal);
    assert_eq!(images(&paths), before);
}
