//! 一次调用的根和调用临时目录的基目录怎么分开（apart.rs）：可写根（对话的工作区）走 `keep_apart`，
//! 就是基目录或在它里面时不执行，在它上面时放行；只读根和可执行根（Skill 快照、运行时、解释器所在的
//! 目录）走 `CallTemp::check_roots`，叠在一起就不执行。

use super::tests::{private_home, DISK_ROOT_MOUNTS};
use super::*;
use crate::security::sandbox::{RuntimeKind, SandboxCommand};

/// `check_roots` 查的三个位置，按这个顺序轮流放进要试的目录。
const READ_ROOT_SLOTS: [&str; 3] = ["skill root", "runtime root", "executable root"];

/// 基目录 `<tmp>/local/app/sandbox-tmp`，里面有一次正在跑的别的调用。
struct OverlapFixture {
    tmp: tempfile::TempDir,
    app_dir: PathBuf,
    base: PathBuf,
    home: CallTempHome,
    other_call: CallTemp,
}

fn overlap_fixture() -> OverlapFixture {
    let tmp = tempfile::tempdir().unwrap();
    let app_dir = tmp.path().join("local").join("app");
    let base = app_dir.join("sandbox-tmp");
    let home = private_home(&base);
    let other_call = home.create_private(&base, Some(DISK_ROOT_MOUNTS)).unwrap();
    OverlapFixture {
        tmp,
        app_dir,
        base,
        home,
        other_call,
    }
}

fn entries_in(dir: &Path) -> usize {
    std::fs::read_dir(dir).unwrap().count()
}

/// 只有两种根有意义的运行时：`check_roots` 不看命令本身。
fn runtime_at(runtime_root: &Path, executable_root: &Path) -> RuntimeCommand {
    RuntimeCommand {
        command: SandboxCommand {
            program: runtime_root.join("interpreter"),
            args: Vec::new(),
            cwd: runtime_root.to_path_buf(),
            env: Vec::new(),
        },
        kind: RuntimeKind::Python,
        runtime_root: runtime_root.to_path_buf(),
        executable_roots: vec![executable_root.to_path_buf()],
    }
}

/// 把 `root` 放进 `slot` 指的那个位置，另外两个位置放 `elsewhere`，查一遍。
async fn check_with_root_in_slot(
    temp: &CallTemp,
    slot: usize,
    root: &Path,
    elsewhere: &Path,
) -> Result<(), SkillScriptError> {
    let mut roots = READ_ROOT_SLOTS.map(|_| elsewhere);
    roots[slot] = root;
    let [skill_root, runtime_root, executable_root] = roots;
    temp.check_roots(skill_root, &runtime_at(runtime_root, executable_root))
        .await
}

/// 可写根指到基目录本身、别的调用的子目录及其里面、基目录里不是调用目录的目录：都不执行，刚建的
/// 子目录不留下，别的调用的目录不动。
#[test]
fn writable_root_overlapping_the_base_is_refused() {
    let fixture = overlap_fixture();
    let inside_other_call = fixture.other_call.path().join("nested");
    std::fs::create_dir(&inside_other_call).unwrap();
    let stray = fixture.base.join("not-a-call-dir");
    std::fs::create_dir(&stray).unwrap();
    let before = entries_in(&fixture.base);
    let cases = [
        ("the base itself", fixture.base.clone()),
        (
            "another call's directory",
            fixture.other_call.path().to_path_buf(),
        ),
        ("inside another call's directory", inside_other_call),
        ("a stray directory in the base", stray),
    ];
    for (what, root) in cases {
        let temp = fixture
            .home
            .create_private(&fixture.base, Some(DISK_ROOT_MOUNTS))
            .unwrap();
        let error = keep_apart(temp, &root).unwrap_err();
        assert!(
            matches!(error, SkillScriptError::WorkspaceOverlapsSandboxTemp),
            "{what}"
        );
        assert_eq!(entries_in(&fixture.base), before, "{what}");
    }
    assert!(fixture.other_call.path().is_dir());
}

/// 可写根在基目录上面（紧挨着的本机应用目录、再往上的，主目录当工作区就是这样）：放行，目录照常
/// 建出来。别的调用的临时目录这时靠执行层遮住，不归这里管（`sandbox/linux_protected.rs`）。
#[test]
fn writable_root_above_the_base_is_accepted() {
    let fixture = overlap_fixture();
    let above = [fixture.app_dir.clone(), fixture.tmp.path().to_path_buf()];
    for root in above {
        let temp = fixture
            .home
            .create_private(&fixture.base, Some(DISK_ROOT_MOUNTS))
            .unwrap();
        let temp = keep_apart(temp, &root).unwrap();
        assert!(temp.path().is_dir());
    }
    assert!(fixture.other_call.path().is_dir());
}

/// 按分量比较：名字以基目录名开头的兄弟目录、别处的目录都不算叠在一起。
#[test]
fn writable_root_beside_the_base_is_accepted() {
    let fixture = overlap_fixture();
    let sibling = fixture.app_dir.join("sandbox-tmp-projects");
    let elsewhere = fixture.tmp.path().join("home").join("project");
    for root in [sibling, elsewhere] {
        std::fs::create_dir_all(&root).unwrap();
        let temp = fixture
            .home
            .create_private(&fixture.base, Some(DISK_ROOT_MOUNTS))
            .unwrap();
        let temp = keep_apart(temp, &root).unwrap();
        assert!(temp.path().is_dir());
    }
}

/// 指向基目录的符号链接按它指向的地方算。
#[cfg(unix)]
#[test]
fn symlink_to_the_base_is_refused() {
    let fixture = overlap_fixture();
    let link = fixture.tmp.path().join("link-to-base");
    std::os::unix::fs::symlink(&fixture.base, &link).unwrap();
    let temp = fixture.home.create_private(&fixture.base, None).unwrap();
    let error = keep_apart(temp, &link).unwrap_err();
    assert!(matches!(
        error,
        SkillScriptError::WorkspaceOverlapsSandboxTemp
    ));
}

/// 可写根解析不出来（不存在）时不执行，刚建的子目录不留下。
#[test]
fn unresolvable_writable_root_is_refused() {
    let fixture = overlap_fixture();
    let before = entries_in(&fixture.base);
    let temp = fixture.home.create_private(&fixture.base, None).unwrap();
    let error = keep_apart(temp, &fixture.tmp.path().join("missing")).unwrap_err();
    assert!(matches!(error, SkillScriptError::WorkspaceUnavailable));
    assert_eq!(entries_in(&fixture.base), before);
}

/// 系统临时目录（Windows、macOS）不查：可写根就是系统临时目录时照旧建得出来，行为不变。
#[test]
fn system_temp_is_not_checked_against_the_writable_root() {
    let temp = CallTempHome::at(Place::SystemTemp)
        .create(&std::env::temp_dir())
        .unwrap();
    assert!(temp.path().is_dir());
}

/// 只读根、可执行根包住基目录（就是基目录、它的上级）或落在基目录里面时不启动：Skill 快照、运行时、
/// 可执行根三个位置各试一遍，对外都是「脚本没能启动」。查的时候不删东西，本次和别的调用的目录都还在
/// （本次的目录由调用方提前返回时析构删）。
#[tokio::test]
async fn read_only_or_executable_root_overlapping_the_base_is_refused() {
    let fixture = overlap_fixture();
    let elsewhere = fixture.tmp.path().join("opt");
    std::fs::create_dir(&elsewhere).unwrap();
    let temp = fixture
        .home
        .create_private(&fixture.base, Some(DISK_ROOT_MOUNTS))
        .unwrap();
    let cases = [
        ("the base itself", fixture.base.clone()),
        ("the parent of the base", fixture.app_dir.clone()),
        ("a higher ancestor", fixture.tmp.path().to_path_buf()),
        (
            "another call's directory",
            fixture.other_call.path().to_path_buf(),
        ),
        ("this call's own directory", temp.path().to_path_buf()),
    ];
    for (what, root) in &cases {
        for (slot, slot_name) in READ_ROOT_SLOTS.iter().enumerate() {
            let error = check_with_root_in_slot(&temp, slot, root, &elsewhere)
                .await
                .unwrap_err();
            assert!(
                matches!(error, SkillScriptError::Execution),
                "{what} as the {slot_name}"
            );
        }
    }
    assert!(temp.path().is_dir());
    assert!(fixture.other_call.path().is_dir());
}

/// 三种根都在别处（包括名字以基目录名开头的兄弟目录）时照常通过。
#[tokio::test]
async fn read_only_and_executable_roots_beside_the_base_are_accepted() {
    let fixture = overlap_fixture();
    let sibling = fixture.app_dir.join("sandbox-tmp-runtimes");
    let elsewhere = fixture.tmp.path().join("opt");
    for dir in [&sibling, &elsewhere] {
        std::fs::create_dir(dir).unwrap();
    }
    let temp = fixture.home.create_private(&fixture.base, None).unwrap();
    for slot in 0..READ_ROOT_SLOTS.len() {
        check_with_root_in_slot(&temp, slot, &sibling, &elsewhere)
            .await
            .unwrap();
    }
}

/// 只读根是指向基目录的符号链接、或解析不出来（不存在）时，同样不启动。
#[cfg(unix)]
#[tokio::test]
async fn read_only_root_that_links_to_the_base_or_is_missing_is_refused() {
    let fixture = overlap_fixture();
    let elsewhere = fixture.tmp.path().join("opt");
    std::fs::create_dir(&elsewhere).unwrap();
    let link = fixture.tmp.path().join("link-to-base");
    std::os::unix::fs::symlink(&fixture.base, &link).unwrap();
    let missing = fixture.tmp.path().join("missing");
    let temp = fixture.home.create_private(&fixture.base, None).unwrap();
    for root in [&link, &missing] {
        for slot in 0..READ_ROOT_SLOTS.len() {
            let error = check_with_root_in_slot(&temp, slot, root, &elsewhere)
                .await
                .unwrap_err();
            assert!(matches!(error, SkillScriptError::Execution));
        }
    }
}

/// 系统临时目录（Windows、macOS）没有基目录，只读根、可执行根也不查：行为不变。
#[tokio::test]
async fn system_temp_is_not_checked_against_the_read_only_roots() {
    let system_temp = std::env::temp_dir();
    let temp = CallTempHome::at(Place::SystemTemp)
        .create(&system_temp)
        .unwrap();
    for slot in 0..READ_ROOT_SLOTS.len() {
        check_with_root_in_slot(&temp, slot, &system_temp, &system_temp)
            .await
            .unwrap();
    }
}
