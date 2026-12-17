//! 配真启动器的端到端用例，接 `linux_e2e_tests.rs`（前提、怎么运行见那里的文件头）：Worker 的临时目录。
//! 全部 `#[ignore]`。
//!
//! 运行：`STABLEDGE_SBX_E2E_BIN=<路径> cargo test --lib plugin::process::linux::e2e_temp_tests -- --ignored`

use std::path::{Path, PathBuf};
use std::time::Instant;

use super::e2e_tests::{
    start, Package, Running, ENTRY_MODE, GONE_DEADLINE, GONE_POLL, SYSTEM_PYTHON,
};

/// 宿主给 Worker 的临时目录的名字都以它开头（`security/skill_script/call_temp.rs`）。
const WORKER_DIR_PREFIX: &str = "worker-";
/// 在 `TMPDIR` 里留一个子目录和一个文件，报出 `TMPDIR`，然后一直读标准输入。
const LEAVES_FILES: &str = "#!/bin/sh\n\
    mkdir \"$TMPDIR/sub\" && echo x > \"$TMPDIR/sub/file\"\n\
    echo \"tmpdir:$TMPDIR\"\n\
    while IFS= read -r line; do :; done\n";

/// 起一个在临时目录里留了文件的 Worker，返回它和它的临时目录（宿主上的路径）。
async fn start_leaving_files(package: &Package) -> (Running, PathBuf) {
    let entry = package.write("worker", LEAVES_FILES, Some(ENTRY_MODE));
    let mut worker = start(package, entry, None).await;
    let reply = worker.reply().await;
    let temp_dir = PathBuf::from(reply.strip_prefix("tmpdir:").expect("tmpdir line"));
    let name = temp_dir.file_name().and_then(|name| name.to_str());
    assert!(name.is_some_and(|name| name.starts_with(WORKER_DIR_PREFIX)));
    let written = temp_dir.join("sub").join("file");
    assert!(written.is_file(), "宿主上没看到 Worker 写的文件");
    (worker, temp_dir)
}

/// 临时目录在阻塞线程上删，放手以后要等一下。
pub(super) async fn wait_until_removed(path: &Path) {
    let deadline = Instant::now() + GONE_DEADLINE;
    while path.exists() {
        assert!(Instant::now() < deadline, "Worker 的临时目录没有删");
        tokio::time::sleep(GONE_POLL).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要已被 AppArmor 放行的启动器，见 linux_e2e_tests.rs 文件头"]
async fn temp_directory_stays_while_the_worker_is_held_and_goes_with_it() {
    let package = Package::new();
    let (mut worker, temp_dir) = start_leaving_files(&package).await;

    worker.child.terminate().await;
    assert!(temp_dir.is_dir(), "调用方还拿着 Worker，临时目录不动");
    drop(worker);
    wait_until_removed(&temp_dir).await;
}

/// 不调 terminate 直接放手：沙箱里的进程这时还活着，目录照样删。
#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要已被 AppArmor 放行的启动器，见 linux_e2e_tests.rs 文件头"]
async fn dropping_a_running_worker_removes_its_temp_directory() {
    let package = Package::new();
    let (worker, temp_dir) = start_leaving_files(&package).await;

    drop(worker);
    wait_until_removed(&temp_dir).await;
}

/// Python 的 `tempfile` 认 `TMPDIR`（`-I` 不影响它），临时文件建在给它的目录里。
#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要已被 AppArmor 放行的启动器和 /usr/bin/python3，见 linux_e2e_tests.rs 文件头"]
async fn python_tempfile_lands_in_the_workers_temp_directory() {
    assert!(
        Path::new(SYSTEM_PYTHON).is_file(),
        "这台机器没有 {SYSTEM_PYTHON}"
    );
    let package = Package::new();
    let script = "import os, sys, tempfile\n\
        given = os.environ.get('TMPDIR')\n\
        print('default:' + str(tempfile.gettempdir() == given))\n\
        with tempfile.NamedTemporaryFile() as handle:\n\
        \x20   handle.write(b'x')\n\
        \x20   print('made:' + str(os.path.dirname(handle.name) == given))\n\
        for line in sys.stdin:\n\
        \x20   pass\n";
    let entry = package.write("main.py", script, None);
    let mut worker = start(&package, entry, Some(SYSTEM_PYTHON)).await;

    assert_eq!(worker.reply().await, "default:True");
    assert_eq!(worker.reply().await, "made:True");
    worker.child.terminate().await;
}
