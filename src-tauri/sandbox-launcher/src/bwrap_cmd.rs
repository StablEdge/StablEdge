//! 拼 bubblewrap 命令行（纯函数，不碰系统，方便单元测试逐项核对）。
//!
//! 无条件使用的只有 bubblewrap 0.6.1（Ubuntu 22.04 自带的版本）里已有的选项，否则在老
//! 系统上 bwrap 会直接以「未知选项」失败。较新的选项里，`--disable-userns` 只在
//! `BwrapFeatures` 说这台机器上能用时才加（怎么判断见 bwrap_features.rs）；
//! `--size`、`--perms`、`--clearenv`、`--chmod`、`--overlay` 一律不用。
//!
//! # 挂载的先后
//!
//! `--proc`、`--dev`（和盖在 `/dev/shm` 上的 `--shm-dir`）之后，调用方的路径、启动器自身、
//! `--mask` 的目录和为它钉住的上级目录排成**一个**序列，按路径由浅到深挂载：
//!
//! | 这一处是什么 | 用的选项 |
//! |---|---|
//! | `--ro` / `--rx` 的路径、启动器自身 | `--ro-bind X X` |
//! | `--rw` 的路径 | `--bind X X` |
//! | 被遮目录的上级（落在某条绑定里面、自己不是绑定的那几级） | 和包住它的最深那条绑定同一种，绑到自己身上 |
//! | `--mask` 的目录 | `--tmpfs X` |
//!
//! 由浅到深保证了三件事：上级先钉住、再遮（钉的那一下是把宿主上的目录重新绑一遍，要是排在
//! 遮住之后就把刚遮的又露出来了）；被遮目录里面单独交进来的路径排在遮住之后，盖在内存文件
//! 系统上面；父目录先于子目录。全部挂完以后，先把每个被遮目录改成只读（`--remount-ro X`，
//! 只改这一个挂载，不连带里面单独绑进来的），最后把根改成只读。为什么要这三样、实测结果见
//! mask.rs。`--tmpfs` 和 `--remount-ro` 在 0.6.1 里都有。
//!
//! 环境变量不在这里处理，也不用 `--clearenv` / `--setenv`（前者 0.6.1 没有，
//! 后者会把值写进命令行，别的用户从进程列表里看得到）。外层直接用空环境加
//! `--env-pass` 点名的变量 execve bwrap（见 outer.rs、env_pass.rs），bwrap 和内层都原样
//! 传下去，目标程序看到的就是这些，外加一个 `PWD`：bwrap 切到 `--chdir` 的目录后会
//! 自己设它，值就是 `--cwd`（bubblewrap 0.9.0 实测）。

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use crate::args::{InnerArgs, NetPolicy};
use crate::bwrap_features::BwrapFeatures;
use crate::run_args::RunArgs;
use crate::shm_dir::SHM_PATH;

/// 执行 bwrap 时的 argv[0]。
pub const BWRAP_ARGV0: &str = "bwrap";

/// 沙箱里的主机名：不暴露宿主机名。
pub const SANDBOX_HOSTNAME: &str = "stabledge-sandbox";

/// 内层固定放行的规则，排在调用方规则之后。
///
/// `/dev/pts`、`/dev/tty` 故意不放行：终端设备不给沙箱，免得目标程序操作宿主的终端。
///
/// `/dev/shm` 不在这张表里：`--dev` 建出的那个 `/dev/shm` 在内存文件系统上，往里写算内存，
/// 却不受 RLIMIT_AS / RLIMIT_DATA 约束，放行它等于让目标程序绕过内存上限。只有调用方用
/// `--shm-dir` 给了一个磁盘目录时才把那个目录绑上去并放行（见 shm_dir.rs）；没给就维持
/// 不放行，沙箱里用不了多进程的锁和进程池。
pub const FIXED_INNER_RULES: [(&str, &str); 6] = [
    ("--ro", "/proc"),
    ("--rw", "/dev/null"),
    ("--rw", "/dev/zero"),
    ("--rw", "/dev/full"),
    ("--ro", "/dev/random"),
    ("--ro", "/dev/urandom"),
];

/// 一处挂载怎么做。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MountKind {
    /// 只读绑定。
    ReadOnly,
    /// 可写绑定。
    Writable,
    /// `--mask`：盖一个空的内存文件系统，全部挂载做完后改成只读。
    Mask,
}

/// 按挂载先后排好的全部挂载：键见 `bind_key`。
type Mounts = BTreeMap<(usize, Vec<u8>), (PathBuf, MountKind)>;

/// 排序键：先按路径分量个数，再按路径字节序。分量少的先挂载，保证父目录先于
/// 子目录挂载（后挂的子目录盖在父目录上，而不是反过来被父目录整个盖掉）。
/// 路径已经由 `run_args` 规范化，按字节比较就等于按路径比较。
fn bind_key(path: &Path) -> (usize, Vec<u8>) {
    (
        path.components().count(),
        path.as_os_str().as_bytes().to_vec(),
    )
}

/// 合并 ro、rx、rw 和启动器自身四类绑定：排序、去重；同一路径既有只读又有
/// 可写时取可写（和内层 Landlock 规则取并集的结果一致）；启动器自身和调用方
/// 某条路径相同时以调用方的为准。
fn collect_binds(inner: &InnerArgs, self_path: &Path) -> Mounts {
    let mut binds = Mounts::new();
    let read_only = inner
        .ro
        .iter()
        .chain(inner.rx.iter())
        .map(|path| (path, MountKind::ReadOnly));
    let writable = inner.rw.iter().map(|path| (path, MountKind::Writable));
    for (path, kind) in read_only.chain(writable) {
        let entry = binds
            .entry(bind_key(path))
            .or_insert_with(|| (path.clone(), kind));
        if kind == MountKind::Writable {
            entry.1 = MountKind::Writable;
        }
    }
    // 内层是在沙箱里重新执行启动器自己，所以它必须在沙箱里可见；
    // 只读绑定，沙箱里的程序改不了它。
    binds
        .entry(bind_key(self_path))
        .or_insert_with(|| (self_path.to_path_buf(), MountKind::ReadOnly));
    binds
}

/// `path` 落在哪条绑定里面（它自己就是绑定的那一条不算）：取最深的那条的绑定方式。不在任何
/// 绑定里面时返回 `None`。
fn covering_kind(binds: &Mounts, path: &Path) -> Option<MountKind> {
    binds
        .values()
        .filter(|(root, _)| path != root.as_path() && path.starts_with(root))
        .max_by_key(|(root, _)| root.components().count())
        .map(|(_, kind)| *kind)
}

/// 被遮目录要钉住的上级：它的每一级上级里，落在某条绑定里面的那几级。绑定方式跟包住它的最深
/// 那条绑定走：钉住只是让它变成挂载点（挂载点不能改名、不能删），不改变它原来可不可写。
///
/// 不在任何绑定里面的那几级（比如绑的是 `/home/u` 时的 `/home`）不用钉：它们是 bwrap 在只读的
/// 根上建的目录，本来就改不了。自己就是绑定的也不用：已经是挂载点，调用方给的绑定方式不动。
/// 被遮目录彼此不嵌套（mask.rs 查过），所以上级不会落在另一个被遮目录里面，钉住不会把遮掉
/// 的东西重新露出来。
fn collect_pins(binds: &Mounts, masks: &[PathBuf]) -> Vec<(PathBuf, MountKind)> {
    let mut pins = Vec::new();
    for mask in masks {
        // ancestors 的第一个是它自己，跳过。
        for parent in mask.ancestors().skip(1) {
            if let Some(kind) = covering_kind(binds, parent) {
                pins.push((parent.to_path_buf(), kind));
            }
        }
    }
    pins
}

/// 全部挂载，按先后排好（见文件头「挂载的先后」）。
fn collect_mounts(run: &RunArgs, self_path: &Path) -> Vec<(PathBuf, MountKind)> {
    let mut mounts = collect_binds(&run.inner, self_path);
    for (path, kind) in collect_pins(&mounts, &run.mask) {
        // 已经是绑定的不动（两个被遮目录共用的上级也只钉一次）。
        mounts.entry(bind_key(&path)).or_insert((path, kind));
    }
    for mask in &run.mask {
        // 直接覆盖：同一路径上要是已经有绑定（调用方的路径 mask.rs 已经拒掉，只剩启动器自身
        // 这一种），取遮住——宁可跑不起来，不能该遮的没遮。
        mounts.insert(bind_key(mask), (mask.clone(), MountKind::Mask));
    }
    mounts.into_values().collect()
}

fn push_strs(argv: &mut Vec<OsString>, items: &[&str]) {
    argv.extend(items.iter().map(OsString::from));
}

/// 一个挂载选项加它的路径参数。
fn push_mount(argv: &mut Vec<OsString>, option: &str, paths: &[&PathBuf]) {
    argv.push(OsString::from(option));
    argv.extend(paths.iter().map(|path| path.as_os_str().to_os_string()));
}

fn push_rules(argv: &mut Vec<OsString>, option: &str, paths: &[PathBuf]) {
    for path in paths {
        argv.push(OsString::from(option));
        argv.push(path.as_os_str().to_os_string());
    }
}

fn push_rlimit(argv: &mut Vec<OsString>, option: &str, value: Option<u64>) {
    if let Some(value) = value {
        argv.push(OsString::from(option));
        argv.push(OsString::from(value.to_string()));
    }
}

/// 传给内层的参数（从 `inner` 开始，不含启动器自身路径）。
///
/// 调用方的 `--ro` / `--rx` / `--rw` 按类别原样传下去（同类内保持原来的顺序，
/// 不去重：Landlock 规则重复添加没有副作用）。`allow_shm` 是「`/dev/shm` 上已经绑了
/// `--shm-dir` 的目录」，这时多放行一条 `--rw /dev/shm`：能读写，不能执行里面的文件。
pub fn build_inner_args(inner: &InnerArgs, allow_shm: bool) -> Vec<OsString> {
    let mut argv = vec![OsString::from("inner")];
    push_rules(&mut argv, "--ro", &inner.ro);
    push_rules(&mut argv, "--rx", &inner.rx);
    push_rules(&mut argv, "--rw", &inner.rw);
    for (option, path) in FIXED_INNER_RULES {
        push_strs(&mut argv, &[option, path]);
    }
    if allow_shm {
        push_strs(&mut argv, &["--rw", SHM_PATH]);
    }
    // 内层拿到的策略和外层用的是同一个值，不会一层断网一层不断。
    push_strs(&mut argv, &["--net", inner.net.as_value()]);
    push_rlimit(&mut argv, "--rlimit-as", inner.rlimit_as);
    push_rlimit(&mut argv, "--rlimit-data", inner.rlimit_data);
    push_rlimit(&mut argv, "--rlimit-cpu", inner.rlimit_cpu);
    push_rlimit(&mut argv, "--rlimit-nproc", inner.rlimit_nproc);
    argv.push(OsString::from("--"));
    argv.push(inner.program.as_os_str().to_os_string());
    argv.extend(inner.program_args.iter().cloned());
    argv
}

/// 完整的 bwrap argv（含 argv[0]）。顺序固定，改动时同步改单元测试。
pub fn build_bwrap_argv(run: &RunArgs, self_path: &Path, features: BwrapFeatures) -> Vec<OsString> {
    let mut argv = vec![OsString::from(BWRAP_ARGV0)];
    // --unshare-cgroup-try：内核不支持 cgroup 命名空间时不报错，其余命名空间必须建成。
    push_strs(
        &mut argv,
        &[
            "--unshare-user",
            "--unshare-pid",
            "--unshare-ipc",
            "--unshare-uts",
            "--unshare-cgroup-try",
        ],
    );
    match run.inner.net {
        // 独立的网络命名空间里只有回环接口，连不到外面；内层 seccomp / Landlock 之外再挡一道。
        NetPolicy::Deny => push_strs(&mut argv, &["--unshare-net"]),
        // 不建网络命名空间：沙箱和宿主共用网络，宿主回环上的端口、宿主的抽象 Unix socket
        // 都在同一个命名空间里。只少这一项，其余选项（用户、进程号、IPC、UTS 命名空间，
        // 丢全部 capability，只读的根）一项不少。抽象 socket 这时只靠内层 Landlock 的
        // 作用域挡，老内核上挡不住，见 landlock_rules.rs。
        NetPolicy::Host => {}
    }
    if features.disable_userns {
        // 沙箱里不能再建 user namespace 的第二道（第一道是内层 seccomp）。bwrap 的做法是把
        // user.max_user_namespaces 设成 1 再进一层 user namespace，里面改不回来。
        push_strs(&mut argv, &["--disable-userns"]);
    }
    push_strs(
        &mut argv,
        &[
            "--hostname",
            SANDBOX_HOSTNAME,
            // 宿主进程死掉时沙箱跟着结束，不留孤儿进程。宿主让一次调用超时也靠它：宿主只
            // 结束外层 bwrap，里面的进程由这一条带走（用例 tests/run_e2e_kill.rs）。
            "--die-with-parent",
            // 新会话：脱离宿主的控制终端，防止往终端里塞输入（TIOCSTI）。
            "--new-session",
            // 永远丢掉全部 capability，永远不加 --cap-add。
            "--cap-drop",
            "ALL",
            "--proc",
            "/proc",
            "--dev",
            "/dev",
        ],
    );
    if let Some(shm_dir) = &run.shm_dir {
        // 把调用方给的磁盘目录盖在 --dev 建出的 /dev/shm 上，所以必须排在 --dev 之后。
        // 这是唯一一处源和目标不同的绑定：目标固定是 /dev/shm，调用方选不了。
        argv.push(OsString::from("--bind"));
        argv.push(shm_dir.as_os_str().to_os_string());
        argv.push(OsString::from(SHM_PATH));
    }
    let mounts = collect_mounts(run, self_path);
    for (path, kind) in &mounts {
        match kind {
            // 绑定的源和目标是同一个路径。
            MountKind::ReadOnly => push_mount(&mut argv, "--ro-bind", &[path, path]),
            MountKind::Writable => push_mount(&mut argv, "--bind", &[path, path]),
            // 空的内存文件系统盖在那个目录上：只有目标，没有源。
            MountKind::Mask => push_mount(&mut argv, "--tmpfs", &[path]),
        }
    }
    // 被遮目录上的内存文件系统改成只读：不然往里写的内容算内存，不受 rlimit 约束。要等所有挂载
    // 做完：里面单独交进来的路径要先在它上面建挂载点。只改这一个挂载，里面绑进来的不受影响。
    for (path, kind) in &mounts {
        if *kind == MountKind::Mask {
            push_mount(&mut argv, "--remount-ro", &[path]);
        }
    }
    // bwrap 的根是一个 tmpfs，默认可写。所有挂载都做完以后把它改成只读，
    // 避免沙箱里的程序往根下写文件占内存（tmpfs 的内容算在内存里，且不受
    // rlimit 约束）。内层 Landlock 也会拒绝写根目录，这里是第二道。
    // 必须放在所有绑定之后：bwrap 要在根下建挂载点目录。
    push_strs(&mut argv, &["--remount-ro", "/"]);
    argv.push(OsString::from("--chdir"));
    argv.push(run.cwd.as_os_str().to_os_string());
    argv.push(OsString::from("--"));
    argv.push(self_path.as_os_str().to_os_string());
    argv.extend(build_inner_args(&run.inner, run.shm_dir.is_some()));
    argv
}

#[cfg(test)]
#[path = "bwrap_cmd_test_support.rs"]
mod test_support;

#[cfg(test)]
#[path = "bwrap_cmd_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "bwrap_cmd_inner_tests.rs"]
mod inner_tests;

#[cfg(test)]
#[path = "bwrap_cmd_feature_tests.rs"]
mod feature_tests;

#[cfg(test)]
#[path = "bwrap_cmd_shm_tests.rs"]
mod shm_tests;

#[cfg(test)]
#[path = "bwrap_cmd_net_tests.rs"]
mod net_tests;

#[cfg(test)]
#[path = "bwrap_cmd_mask_tests.rs"]
mod mask_tests;

#[cfg(test)]
#[path = "bwrap_cmd_mask_pin_tests.rs"]
mod mask_pin_tests;
