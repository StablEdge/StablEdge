//! 配真启动器的端到端用例，接 `linux_e2e_tests.rs`（前提、怎么运行见那里的文件头）：Worker 的
//! `/dev/shm` 和 `HOME`。全部 `#[ignore]`。
//!
//! 运行：`STABLEDGE_SBX_E2E_BIN=<路径> cargo test --lib plugin::process::linux::e2e_shm_home_tests -- --ignored`
//!
//! 两处都在宿主给这个 Worker 建的临时目录下面（`.dev-shm`、`home`），随 Worker 结束一起删：
//! `security/sandbox/linux_worker.rs`。
//!
use std::path::{Path, PathBuf};

use super::e2e_temp_tests::wait_until_removed;
use super::e2e_tests::{start, Package, ENTRY_MODE, SYSTEM_PYTHON};

/// Worker 往沙箱的 `/dev/shm` 里写的文件名。
const SHM_PROBE: &str = "stabledge-worker-shm-probe";
/// Worker 往 `HOME` 里写的文件名。
const HOME_PROBE: &str = "written.txt";

/// 用一次 Python 的进程池（要 `/dev/shm` 里的信号量），再往 `/dev/shm` 写一个文件，报出 `TMPDIR`。
const POOL_AND_SHM: &str = r#"
import os, sys
from multiprocessing import Pool


def square(value):
    return value * value


with Pool(2) as pool:
    print("pool:" + str(pool.map(square, [1, 2, 3, 4])))
path = "/dev/shm/" + "stabledge-worker-shm-probe"
with open(path, "w") as handle:
    handle.write("x")
print("shm:" + str(os.path.exists(path)))
print("tmpdir:" + os.environ["TMPDIR"])
for line in sys.stdin:
    pass
"#;

/// 报出 `HOME` 和 `TMPDIR`，并往 `HOME` 里写一个文件。
const HOME_WRITER: &str = "#!/bin/sh\n\
    echo \"home:${HOME-unset}\"\n\
    echo \"tmpdir:${TMPDIR-unset}\"\n\
    if echo x > \"$HOME/written.txt\" 2>/dev/null; then echo wrote:yes; else echo wrote:no; fi\n\
    while IFS= read -r line; do :; done\n";

/// 从一行 `名字:值` 的应答里取出路径。
fn path_from(reply: String, prefix: &str) -> PathBuf {
    PathBuf::from(
        reply
            .strip_prefix(prefix)
            .unwrap_or_else(|| panic!("{prefix} 开头的应答")),
    )
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要已被 AppArmor 放行的启动器和 /usr/bin/python3，见 linux_e2e_tests.rs 文件头"]
async fn python_process_pool_works_and_shared_memory_lands_in_the_worker_temp_directory() {
    assert!(
        Path::new(SYSTEM_PYTHON).is_file(),
        "这台机器没有 {SYSTEM_PYTHON}"
    );
    let package = Package::new();
    let entry = package.write("main.py", POOL_AND_SHM, None);
    let mut worker = start(&package, entry, Some(SYSTEM_PYTHON)).await;

    // 进程池要 /dev/shm 里的信号量：没有可写的 /dev/shm 时这一步就抛异常。
    assert_eq!(worker.reply().await, "pool:[1, 4, 9, 16]");
    assert_eq!(worker.reply().await, "shm:True");
    let temp_dir = path_from(worker.reply().await, "tmpdir:");
    worker.child.terminate().await;

    // 宿主这边：写的东西落在这个 Worker 的临时目录下面，不在系统真的 /dev/shm 里。
    assert!(
        temp_dir.join(".dev-shm").join(SHM_PROBE).is_file(),
        "宿主上没看到 Worker 写进 /dev/shm 的文件"
    );
    assert!(
        !Path::new("/dev/shm").join(SHM_PROBE).exists(),
        "Worker 写到了系统真的 /dev/shm 里"
    );

    drop(worker);
    wait_until_removed(&temp_dir).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要已被 AppArmor 放行的启动器，见 linux_e2e_tests.rs 文件头"]
async fn home_is_a_subdirectory_of_the_worker_temp_directory_and_goes_with_it() {
    let package = Package::new();
    let entry = package.write("worker", HOME_WRITER, Some(ENTRY_MODE));
    let mut worker = start(&package, entry, None).await;

    let home = path_from(worker.reply().await, "home:");
    let temp_dir = path_from(worker.reply().await, "tmpdir:");
    assert_eq!(worker.reply().await, "wrote:yes");
    worker.child.terminate().await;

    // HOME 是临时目录下的 home 子目录，不是账号的主目录；写的东西宿主在磁盘上看得到。
    assert_eq!(
        home,
        temp_dir.join("home"),
        "HOME 不是临时目录下的 home 子目录"
    );
    assert!(home.is_dir(), "宿主上没有 HOME 指的目录");
    assert!(
        home.join(HOME_PROBE).is_file(),
        "宿主上没看到 Worker 写进 HOME 的文件"
    );

    drop(worker);
    wait_until_removed(&temp_dir).await;
}
