//! 配真启动器的端到端用例，全部 `#[ignore]`：要一份已被 AppArmor 放行建 user namespace 的
//! `stabledge-sandbox`，路径由环境变量给（和沙箱执行层、启动器自己的端到端测试同一个变量）。
//!
//! 运行：`STABLEDGE_SBX_E2E_BIN=<路径> cargo test --lib plugin::process::linux::e2e_tests -- --ignored`
//!
//! 入口程序都是 shell 脚本或系统的 Python（`/usr/bin/python3`）。内置的 Python、Node 不在这里
//! 验：它们要等软件包里的运行时目录。包目录、数据目录、Worker 临时目录的基目录都建在 `/var/tmp` 下
//! （不在 `/tmp` 下面，不碰本机应用目录）；专门验临时目录的用例在 `linux_e2e_temp_tests.rs`。

use std::path::Path;

use super::test_support::{dir_outside_tmp, SYSTEM_TMP};

/// 找真启动器、建目录、起 Worker 并和它对话的支撑；接着本文件的几个测试文件也从这里取。
#[path = "linux_e2e_test_support.rs"]
mod support;

pub(super) use support::{
    start, start_with_memory, Package, Running, ENTRY_MODE, GONE_DEADLINE, GONE_POLL, SYSTEM_PYTHON,
};
use support::{wait_until_gone, wait_until_seen, HANDSHAKE_TOKEN, INSTANCE_ID};

/// Worker 试着在 /tmp 里建的文件名。
const TMP_PROBE_NAME: &str = "stabledge-worker-e2e-probe";

fn canonical(path: &Path) -> String {
    let resolved = path.canonicalize().expect("canonicalize");
    resolved.to_string_lossy().into_owned()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn worker_talks_over_real_pipes_and_sees_only_its_own_environment() {
    let package = Package::new();
    // 每读到一行就回一行；另外报出收到的参数、三个环境变量、工作目录，HOME 和 TMPDIR 是什么，和沙箱里
    // 有没有 /tmp 这个名字。
    let script = "#!/bin/sh\n\
        echo \"args:$*\"\n\
        echo \"instance:$STABLEDGE_PLUGIN_INSTANCE_ID\"\n\
        echo \"token:$STABLEDGE_PLUGIN_HANDSHAKE_TOKEN\"\n\
        echo \"data:$STABLEDGE_PLUGIN_DATA_DIR\"\n\
        echo \"cwd:$PWD\"\n\
        echo \"home:${HOME-unset}\"\n\
        echo \"tmpdir:${TMPDIR-unset}\"\n\
        if [ -e /tmp ]; then echo tmp:present; else echo tmp:absent; fi\n\
        while IFS= read -r line; do echo \"echo:$line\"; done\n";
    let entry = package.write("worker", script, Some(ENTRY_MODE));
    let mut worker = start(&package, entry, None).await;

    assert_eq!(worker.reply().await, "args:--stabledge-plugin");
    assert_eq!(worker.reply().await, format!("instance:{INSTANCE_ID}"));
    assert_eq!(worker.reply().await, format!("token:{HANDSHAKE_TOKEN}"));
    let data = canonical(package.data.path());
    assert_eq!(worker.reply().await, format!("data:{data}"));
    let package_root = canonical(package.package.path());
    assert_eq!(worker.reply().await, format!("cwd:{package_root}"));
    // HOME 是临时目录下的 home 子目录，不是账号的主目录。
    let home = worker.reply().await;
    let home = Path::new(home.strip_prefix("home:").expect("home line"));
    // TMPDIR 指向宿主给这个 Worker 建的目录。
    let temp_dir = worker.reply().await;
    let temp_dir = Path::new(temp_dir.strip_prefix("tmpdir:").expect("tmpdir line"));
    assert!(temp_dir.is_dir(), "宿主上没有 TMPDIR 指的目录");
    assert_eq!(
        home,
        temp_dir.join("home"),
        "HOME 不是临时目录下的 home 子目录"
    );
    assert!(home.is_dir(), "宿主上没有 HOME 指的目录");
    // 沙箱里只有绑进来的那几处。包目录、数据目录、临时目录都不在 /tmp 下面，所以连这个名字都没有。
    assert!(temp_dir.starts_with(canonical(package.temp_base.path())));
    assert_eq!(worker.reply().await, "tmp:absent");

    worker.send("first").await;
    assert_eq!(worker.reply().await, "echo:first");
    worker.send("second").await;
    assert_eq!(worker.reply().await, "echo:second");
    assert!(!worker.child.has_exited().expect("has_exited"), "还在运行");

    worker.child.terminate().await;
    assert!(worker.child.has_exited().expect("has_exited"));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn worker_can_write_its_data_and_temp_directories_and_nothing_else() {
    let package = Package::new();
    let outside = dir_outside_tmp();
    let outside_file = outside.path().join("planted.txt");
    // 依次试着写数据目录、包目录、一个没给它的目录、/tmp、TMPDIR，每次报成没成。
    let script = format!(
        "#!/bin/sh\n\
         try() {{\n\
         if echo x > \"$1\" 2>/dev/null; then echo \"$2:written\"\n\
         else echo \"$2:refused\"; fi\n\
         }}\n\
         try \"$STABLEDGE_PLUGIN_DATA_DIR/kept.txt\" data\n\
         try \"$PWD/planted.txt\" package\n\
         try '{}' outside\n\
         try {SYSTEM_TMP}/{TMP_PROBE_NAME} tmp\n\
         try \"$TMPDIR/scratch.txt\" tmpdir\n\
         while IFS= read -r line; do :; done\n",
        outside_file.display()
    );
    let entry = package.write("worker", &script, Some(ENTRY_MODE));
    let mut worker = start(&package, entry, None).await;

    assert_eq!(worker.reply().await, "data:written");
    assert_eq!(worker.reply().await, "package:refused");
    assert_eq!(worker.reply().await, "outside:refused");
    // 沙箱里没有 /tmp，写不进；临时文件写在 TMPDIR 指的目录里。
    assert_eq!(worker.reply().await, "tmp:refused");
    assert_eq!(worker.reply().await, "tmpdir:written");
    worker.child.terminate().await;

    assert!(package.data.path().join("kept.txt").is_file());
    assert!(!package.package.path().join("planted.txt").exists());
    assert!(!outside_file.exists());
    assert!(!Path::new(SYSTEM_TMP).join(TMP_PROBE_NAME).exists());
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn terminate_leaves_no_sandboxed_process_behind() {
    let package = Package::new();
    // 睡眠时长带上本进程号，当作在 /proc 里认这个进程的标记。
    let marker = format!("86400.{}", std::process::id());
    let script = format!("#!/bin/sh\necho ready\nexec /usr/bin/sleep {marker}\n");
    let entry = package.write("worker", &script, Some(ENTRY_MODE));
    let mut worker = start(&package, entry, None).await;
    assert_eq!(worker.reply().await, "ready");
    wait_until_seen(&marker).await;

    worker.child.terminate().await;
    assert!(worker.child.has_exited().expect("has_exited"));
    wait_until_gone(&marker).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn dropping_the_worker_leaves_no_sandboxed_process_behind() {
    let package = Package::new();
    let marker = format!("86401.{}", std::process::id());
    let script = format!("#!/bin/sh\necho ready\nexec /usr/bin/sleep {marker}\n");
    let entry = package.write("worker", &script, Some(ENTRY_MODE));
    let mut worker = start(&package, entry, None).await;
    assert_eq!(worker.reply().await, "ready");
    wait_until_seen(&marker).await;

    // 不调 terminate，直接放手：调用方出错提前返回时就是这样。
    drop(worker);
    wait_until_gone(&marker).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要已被 AppArmor 放行的启动器和 /usr/bin/python3，见文件头"]
async fn python_worker_starts_under_the_default_memory_limit() {
    assert!(
        Path::new(SYSTEM_PYTHON).is_file(),
        "这台机器没有 {SYSTEM_PYTHON}"
    );
    let package = Package::new();
    let script = "import sys\n\
        print('argv:' + ' '.join(sys.argv[1:]))\n\
        print('isolated:' + str(sys.flags.isolated))\n\
        for line in sys.stdin:\n\
        \x20   print('echo:' + line.rstrip('\\n'))\n";
    let entry = package.write("main.py", script, None);
    let mut worker = start(&package, entry, Some(SYSTEM_PYTHON)).await;

    assert_eq!(worker.reply().await, "argv:--stabledge-plugin");
    assert_eq!(worker.reply().await, "isolated:1");
    worker.send("hello").await;
    assert_eq!(worker.reply().await, "echo:hello");
    worker.child.terminate().await;
}
