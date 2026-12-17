use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::{handed_in, plan, OnDisk, Refusal};
use crate::security::sandbox::linux_args::{
    build_run_args, SystemRoots, OPT_EXECUTABLE, OPT_READONLY, OPT_WRITABLE, PROGRAM_SEPARATOR,
};
use crate::security::sandbox::linux_protected::{link_at_on_disk, look_on_disk};
use crate::security::sandbox::{NetworkPolicy, RuntimeKind, SandboxCommand, SandboxPolicy};

/// 假的系统和几个常用路径；`linux_mask_link_tests.rs` 也从这里取。
#[path = "linux_mask_test_support.rs"]
mod support;

pub(super) use support::{
    machine, paths, planned, FakeDisk, APP_CONFIG, CALL_TEMP, HOME, WORKSPACE,
};
use support::{APP_DATA, CACHE, PROTECTED, SKILL};

/// 启动器收路径的三个选项。
const PATH_OPTIONS: [&str; 3] = [OPT_READONLY, OPT_EXECUTABLE, OPT_WRITABLE];

/// 每次调用都有的那几条，加上这次的工作区。
fn roots_with(workspace: &'static str) -> Vec<&'static str> {
    vec![SKILL, "/etc", "/usr", "/lib64", workspace, CALL_TEMP]
}

#[test]
fn workspace_outside_the_home_needs_no_mask() {
    // 调用临时目录和 Skill 快照在应用数据目录里面：沙箱里只看得到这两处，不用遮什么。
    let plan = planned(&machine(), &PROTECTED, &roots_with(WORKSPACE));
    assert_eq!(plan, Ok(Vec::new()));
}

#[test]
fn home_as_workspace_masks_every_app_directory() {
    let plan = planned(&machine(), &PROTECTED, &roots_with(HOME));
    // 网页视图目录在应用数据目录里面，只留外面那个；按路径排好，和给的顺序无关。
    assert_eq!(plan, Ok(paths(&[CACHE, APP_CONFIG, APP_DATA])));
}

#[test]
fn repeated_directories_count_once() {
    let twice = [APP_DATA, APP_CONFIG, "/home/u/.local/share/app/", APP_DATA];
    let plan = planned(&machine(), &twice, &roots_with(HOME));
    assert_eq!(plan, Ok(paths(&[APP_CONFIG, APP_DATA])));
}

#[test]
fn only_what_the_sandbox_can_see_is_masked() {
    // 工作区在应用数据目录里面：应用数据目录本身沙箱里看不到，要遮的只有工作区里的那一处。
    let workspace = "/home/u/.local/share/app/ws";
    let inner = "/home/u/.local/share/app/ws/secret";
    let mut disk = machine();
    disk.dirs.push(inner);
    let plan = planned(&disk, &[APP_DATA, inner, CACHE], &[workspace, "/usr"]);
    assert_eq!(plan, Ok(paths(&[inner])));
}

#[test]
fn directory_handed_in_whole_is_refused() {
    let plan = planned(&machine(), &PROTECTED, &[APP_DATA, "/usr"]);
    assert_eq!(plan, Err(Refusal::ProtectedIsRoot));
    // 上面还有一条包住它的也一样。
    let plan = planned(&machine(), &[APP_CONFIG], &[HOME, APP_CONFIG]);
    assert_eq!(plan, Err(Refusal::ProtectedIsRoot));
}

#[test]
fn missing_directory_inside_the_sandbox_is_refused() {
    let missing = "/home/u/.cache/not-yet/app";
    // 位置在工作区下面：脚本可以抢先建出来。
    let plan = planned(&machine(), &[missing], &roots_with(HOME));
    assert_eq!(plan, Err(Refusal::ProtectedMissing));
    // 位置不在任何一条下面：不存在也无所谓。
    let plan = planned(&machine(), &[missing], &roots_with(WORKSPACE));
    assert_eq!(plan, Ok(Vec::new()));
}

#[test]
fn something_else_in_the_place_of_a_directory_is_refused() {
    let mut disk = machine();
    disk.dirs = vec![WORKSPACE, CALL_TEMP];
    disk.files = vec![APP_CONFIG];
    let plan = planned(&disk, &[APP_CONFIG], &[HOME]);
    assert_eq!(plan, Err(Refusal::ProtectedUnresolved));
    // 沙箱里看不到的位置上是什么都无所谓。
    let plan = planned(&disk, &[APP_CONFIG], &[WORKSPACE]);
    assert_eq!(plan, Ok(Vec::new()));
    // 上级是个文件：位置都定不了，不执行。
    let below_a_file = "/home/u/.config/app/data";
    let plan = planned(&disk, &[below_a_file], &[WORKSPACE]);
    assert_eq!(plan, Err(Refusal::ProtectedUnresolved));
}

#[test]
fn directories_that_cannot_be_located_are_refused() {
    let mut disk = machine();
    disk.unreadable = vec![CACHE];
    for dir in [CACHE, "relative/app", "/home/u/../u/.config/app", ""] {
        // 哪怕工作区和它不相干：定不了位置就说不清看不看得到。
        let plan = planned(&disk, &[APP_CONFIG, dir], &[WORKSPACE]);
        assert_eq!(plan, Err(Refusal::ProtectedUnresolved), "{dir}");
    }
}

#[test]
fn roots_that_cannot_be_resolved_are_refused() {
    let mut disk = machine();
    disk.unreadable = vec!["/mnt/locked"];
    for root in ["/srv/missing", "/mnt/locked/ws"] {
        let plan = planned(&disk, &[], &[HOME, root]);
        assert_eq!(plan, Err(Refusal::RootUnresolved), "{root}");
    }
}

#[test]
fn nested_directory_behind_a_root_is_refused() {
    // 应用数据目录里有一条交进沙箱的路径，那条路径里面又有要护住的目录：外面遮住以后里面那条
    // 被绑回来，里面那个目录露出来，启动器又不收互相包含的遮住。
    let inside = "/home/u/.local/share/app/skills/demo/private";
    let mut disk = machine();
    disk.dirs.push(inside);
    let plan = planned(&disk, &[APP_DATA, inside], &roots_with(HOME));
    assert_eq!(plan, Err(Refusal::NestedBehindRoot));
    // 中间没有隔着交进去的路径时，只留外面那个。
    let plan = planned(&disk, &[APP_DATA, inside], &[HOME, CALL_TEMP]);
    assert_eq!(plan, Ok(paths(&[APP_DATA])));
}

#[test]
fn log_codes_are_fixed_words_and_distinct() {
    let all = [
        Refusal::RootUnresolved,
        Refusal::ProtectedUnresolved,
        Refusal::ProtectedMissing,
        Refusal::ProtectedIsRoot,
        Refusal::BehindLinkedRoot,
        Refusal::NestedBehindRoot,
        Refusal::LinkInsideRoot,
    ];
    let mut codes: Vec<&str> = all.iter().map(|refusal| refusal.log_code()).collect();
    let plain = |byte: u8| byte.is_ascii_lowercase() || byte == b'_';
    let all_plain = codes.iter().all(|code| code.bytes().all(plain));
    assert!(all_plain, "{codes:?}");
    codes.sort_unstable();
    codes.dedup();
    assert_eq!(codes.len(), all.len());
}

#[test]
fn handed_in_lists_every_path_the_launcher_is_given() {
    let policy = SandboxPolicy {
        readonly_roots: paths(&[SKILL, "/opt/app/rt"]),
        executable_roots: paths(&["/opt/app/rt/python"]),
        writable_roots: paths(&[HOME]),
        temp_root: PathBuf::from(CALL_TEMP),
        network: NetworkPolicy::Deny,
        runtime: RuntimeKind::Python,
        timeout_secs: 30,
        max_output_bytes: 1024,
        memory_bytes: 536_870_912,
        cpu_percent: 50,
    };
    let system = SystemRoots {
        executable: paths(&["/usr", "/lib64"]),
        readonly: paths(&["/etc", "/run/systemd/resolve/stub-resolv.conf"]),
    };
    let command = SandboxCommand {
        program: PathBuf::from("/opt/app/rt/python/bin/python3"),
        args: vec!["--ro".into(), "/not/a/root".into()],
        cwd: PathBuf::from(HOME),
        env: Vec::new(),
    };
    let shm_dir = Path::new(CALL_TEMP).join(".dev-shm");
    let masks = paths(&["/home/u/.config/app"]);
    let args = build_run_args(&command, &policy, &system, &shm_dir, &masks);

    // 启动器的参数里 `--` 之前、跟在三种路径选项后面的值（`--mask` 不算交进去的路径）。
    let end = args.iter().position(|arg| arg == PROGRAM_SEPARATOR);
    let options = &args[..end.expect("应有 --")];
    let is_path_option = |arg: &OsString| PATH_OPTIONS.iter().any(|option| arg == option);
    let mut given: Vec<PathBuf> = options
        .windows(2)
        .filter(|pair| is_path_option(&pair[0]))
        .map(|pair| PathBuf::from(&pair[1]))
        .collect();
    let mut listed = handed_in(&policy, &system);
    given.sort();
    listed.sort();
    assert_eq!(listed, given);
    assert_eq!(listed.len(), 9);
}

#[test]
fn look_on_disk_tells_directories_files_links_and_gaps_apart() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let base = tmp.path().canonicalize().expect("真实路径");
    let dir = base.join("home/.config/app");
    std::fs::create_dir_all(&dir).expect("建目录");
    let file = base.join("home/file");
    std::fs::write(&file, b"x").expect("写文件");
    let link = base.join("link");
    std::os::unix::fs::symlink(base.join("home/.config"), &link).expect("建链接");

    let found = |real: &Path, is_dir| OnDisk::Found {
        real: real.to_path_buf(),
        is_dir,
    };
    assert_eq!(look_on_disk(&dir), found(&dir, true));
    assert_eq!(look_on_disk(&file), found(&file, false));
    // 经链接走到的，报的是真实路径。
    assert_eq!(look_on_disk(&link.join("app")), found(&dir, true));
    let gap = base.join("home/nowhere/app");
    assert_eq!(look_on_disk(&gap), OnDisk::Missing);
    assert_eq!(look_on_disk(&file.join("below")), OnDisk::Unreadable);

    // 整条路走真的文件系统：主目录当工作区，按带链接的写法给要护住的目录。
    let roots = [base.join("home")];
    let masks = plan(&[link.join("app")], &roots, look_on_disk, link_at_on_disk);
    assert_eq!(masks, Ok(vec![dir]));
}
