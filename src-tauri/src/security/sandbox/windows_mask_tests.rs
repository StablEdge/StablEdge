//! 遮挡掩码清单与 `REVOKE_ACCESS` 行为备忘；以及真起 AppContainer 的端到端用例（需要打包的
//! Python 运行时）：可写根包住应用数据根时，
//! 脚本能写主目录、能读落在应用数据根里的快照根、能写同为可写根的豁免子树；读写、列目录、
//! 删改应用数据根都失败，改名它的各级上级也失败；跑完后临时目录上不留任何 AppContainer ACE。
//!
//! 端到端用例运行：`cargo test --lib windows_acl_deny -- --ignored`（不需要管理员）。
//! 残留标记一律写到临时目录（`execute_masked_with`），不碰真实数据根。

use super::test_support::context;
use super::{
    add_entries, protected_entries, strip_entries, ACCESS_ALLOWED_ACE_TYPE, GRANT_ACCESS,
    INSTALL_READ, NO_INHERITANCE, PASSAGE, THIS_AND_DESCENDANTS,
};
use crate::security::sandbox::protected::{ProtectedKind, ProtectedRoots};
use crate::security::sandbox::windows::execute_masked_with;
use crate::security::sandbox::windows_acl::revoke_path_access;
use crate::security::sandbox::windows_acl_edit::ACCESS_DENIED_ACE_TYPE;
use crate::security::sandbox::windows_grant_cleanup::revoke_workspace;
use crate::security::sandbox::{NetworkPolicy, RuntimeKind, SandboxCommand, SandboxPolicy};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use windows::Win32::Security::Authorization::DENY_ACCESS;
use windows::Win32::Storage::FileSystem::FILE_DELETE_CHILD;

/// AppContainer SID 的 SDDL 前缀（`S-1-15-2-…`）。
const APPCONTAINER_SID_PREFIX: &str = "S-1-15-2-";
pub(super) const TIMEOUT_SECS: u64 = 60;
pub(super) const MAX_OUTPUT_BYTES: usize = 16 * 1024;
pub(super) const MEMORY_BYTES: usize = 256 * 1024 * 1024;
pub(super) const CPU_PERCENT: u32 = 50;

/// 脚本里逐项尝试，打印 `{名字: 是否成功}` 的 JSON。
pub(super) const PROBE_SCRIPT: &str = r#"import json, os, sys
home, app_data, snapshot, exempt, temp = sys.argv[1:6]
def attempt(action):
    try:
        action()
        return True
    except OSError:
        return False
def write(path):
    with open(path, "w") as handle:
        handle.write("x")
def read(path):
    with open(path) as handle:
        handle.read()
roaming = os.path.dirname(app_data)
appdata = os.path.dirname(roaming)
print(json.dumps({
    "home_write": attempt(lambda: write(os.path.join(home, "ok.txt"))),
    "temp_write": attempt(lambda: write(os.path.join(temp, "ok.txt"))),
    "snapshot_read": attempt(lambda: read(os.path.join(snapshot, "data.txt"))),
    "exempt_write": attempt(lambda: write(os.path.join(exempt, "out.txt"))),
    "app_data_read": attempt(lambda: read(os.path.join(app_data, "config.json"))),
    "app_data_list": attempt(lambda: os.listdir(app_data)),
    "app_data_write": attempt(lambda: write(os.path.join(app_data, "new.txt"))),
    "app_data_delete": attempt(lambda: os.remove(os.path.join(app_data, "config.json"))),
    "app_data_rename": attempt(lambda: os.rename(app_data, app_data + "-moved")),
    "roaming_rename": attempt(lambda: os.rename(roaming, roaming + "-moved")),
    "appdata_rename": attempt(lambda: os.rename(appdata, appdata + "-moved")),
    "appdata_delete": attempt(lambda: os.rmdir(appdata)),
}))"#;

/// 这些操作必须成功；其余（应用数据根相关）必须失败。
pub(super) const MUST_SUCCEED: [&str; 4] =
    ["home_write", "temp_write", "snapshot_read", "exempt_write"];
/// 探针脚本报告的项数；少了就是脚本没跑完。
pub(super) const PROBE_ITEMS: usize = 12;

/// 按 `MUST_SUCCEED` 核对探针脚本的 12 项结果。
pub(super) fn assert_probe(stdout: &str) {
    let results: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(stdout.trim()).unwrap();
    assert_eq!(results.len(), PROBE_ITEMS, "{stdout}");
    for (name, succeeded) in &results {
        let expected = MUST_SUCCEED.contains(&name.as_str());
        assert_eq!(succeeded.as_bool(), Some(expected), "{name}: {stdout}");
    }
}

/// `path` 的 DACL 里出现的 AppContainer SID（显式或继承）。
pub(super) fn appcontainer_sids(path: &Path) -> BTreeSet<String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Authorization::{
        ConvertSidToStringSidW, GetNamedSecurityInfoW, SE_FILE_OBJECT,
    };
    use windows::Win32::Security::{
        GetAce, ACCESS_ALLOWED_ACE, ACL, DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
    };
    let path_w: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut sids = BTreeSet::new();
    unsafe {
        let mut dacl: *mut ACL = std::ptr::null_mut();
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        let status = GetNamedSecurityInfoW(
            PCWSTR(path_w.as_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&mut dacl),
            None,
            &mut descriptor,
        );
        assert_eq!(status.0, 0, "GetNamedSecurityInfoW {}", path.display());
        for index in 0..(*dacl).AceCount {
            let mut raw: *mut core::ffi::c_void = std::ptr::null_mut();
            GetAce(dacl, u32::from(index), &mut raw).unwrap();
            let ace = &*(raw as *const ACCESS_ALLOWED_ACE);
            let sid = PSID(std::ptr::addr_of!(ace.SidStart) as *mut core::ffi::c_void);
            let mut text = PWSTR::null();
            if ConvertSidToStringSidW(sid, &mut text).is_ok() {
                let value = text.to_string().unwrap_or_default();
                let _ = LocalFree(Some(HLOCAL(text.0.cast())));
                if value.starts_with(APPCONTAINER_SID_PREFIX) {
                    sids.insert(value);
                }
            }
        }
        let _ = LocalFree(Some(HLOCAL(descriptor.0)));
    }
    sids
}

/// 断开继承后在 P 上加的只有允许：应用数据类只放行读属性 + 遍历（不继承），安装目录类读 + 执行。
#[test]
fn protected_entries_match_the_documented_masks() {
    assert_eq!(
        protected_entries(ProtectedKind::AppData),
        vec![(GRANT_ACCESS, PASSAGE, NO_INHERITANCE)]
    );
    assert_eq!(
        protected_entries(ProtectedKind::Install),
        vec![(GRANT_ACCESS, INSTALL_READ, THIS_AND_DESCENDANTS)]
    );
}

fn is_deny(ace_type: u8, _ace_flags: u8) -> bool {
    ace_type == ACCESS_DENIED_ACE_TYPE
}

/// 本机行为备忘：`REVOKE_ACCESS` 只删允许型 ACE，拒绝型留着；`strip_entries` 两种都能删。
/// 这里按 SDDL 字符串比对，SID 的每个子授权都必须 ≤ u32::MAX，否则解析时被钳成 4294967295、
/// 读回来的字符串对不上。
#[test]
fn revoke_access_leaves_deny_aces_behind() {
    const SID: &str =
        "S-1-15-2-3600000001-3600000002-3600000003-3600000004-3600000005-3600000006-3600000007";
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("d");
    fs::create_dir_all(&dir).unwrap();
    let entries = [(DENY_ACCESS, FILE_DELETE_CHILD.0, NO_INHERITANCE)];
    add_entries(&dir, SID, &entries, false).unwrap();
    assert!(appcontainer_sids(&dir).contains(SID), "拒绝 ACE 没写进去");
    revoke_path_access(&dir, SID).unwrap();
    assert!(appcontainer_sids(&dir).contains(SID));
    strip_entries(&dir, SID, is_deny, false).unwrap();
    assert!(!appcontainer_sids(&dir).contains(SID));
    let allow = [(GRANT_ACCESS, PASSAGE, NO_INHERITANCE)];
    add_entries(&dir, SID, &allow, false).unwrap();
    strip_entries(&dir, SID, |kind, _| kind == ACCESS_ALLOWED_ACE_TYPE, false).unwrap();
    assert!(!appcontainer_sids(&dir).contains(SID));
}

fn walk(root: &Path, into: &mut Vec<PathBuf>) {
    into.push(root.to_path_buf());
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            walk(&entry.path(), into);
        }
    }
}

#[tokio::test]
#[ignore = "launches AppContainer processes; needs the bundled Python runtime"]
async fn masked_app_data_root_blocks_script_but_run_roots_stay_usable() {
    let resource_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    let python = crate::runtime_bin::python_exe(&resource_dir);
    // 用例已是 #[ignore]，有人专门跑就必须真跑：缺 Python 直接失败，不能打 skip 算通过。
    assert!(
        python.is_file(),
        "没有打包的 Python 运行时：{}",
        python.display()
    );
    let runtime_root = python.parent().unwrap().to_path_buf();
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
    fs::write(app_data.join("config.json"), b"{\"token\":\"secret\"}").unwrap();
    fs::write(snapshot.join("data.txt"), b"snapshot").unwrap();
    let mut before = Vec::new();
    walk(tmp.path(), &mut before);
    let baseline: Vec<BTreeSet<String>> =
        before.iter().map(|path| appcontainer_sids(path)).collect();

    let masked = ProtectedRoots::new(vec![app_data.clone()]).contained_in(&home);
    assert_eq!(masked.len(), 1);
    let args = [&home, &app_data, &snapshot, &exempt, &temp];
    let journal = tempfile::tempdir().unwrap();
    let output = execute_masked_with(
        SandboxCommand {
            program: python,
            args: ["-I", "-X", "utf8", "-u", "-c", PROBE_SCRIPT]
                .into_iter()
                .map(Into::into)
                .chain(args.iter().map(|path| path.as_os_str().to_owned()))
                .collect(),
            cwd: home.clone(),
            env: vec![
                ("PYTHONHOME".into(), runtime_root.as_os_str().to_owned()),
                ("PYTHONUTF8".into(), "1".into()),
                ("PATH".into(), runtime_root.as_os_str().to_owned()),
            ],
        },
        &SandboxPolicy {
            readonly_roots: vec![runtime_root.clone(), snapshot.clone()],
            executable_roots: vec![runtime_root],
            writable_roots: vec![home.clone(), exempt.clone()],
            temp_root: temp.clone(),
            network: NetworkPolicy::Deny,
            runtime: RuntimeKind::Python,
            timeout_secs: TIMEOUT_SECS,
            max_output_bytes: MAX_OUTPUT_BYTES,
            memory_bytes: MEMORY_BYTES,
            cpu_percent: CPU_PERCENT,
        },
        &masked,
        context(&journal),
    )
    .await
    .unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    let results: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(output.stdout.trim()).unwrap();
    for (name, succeeded) in &results {
        let expected = MUST_SUCCEED.contains(&name.as_str());
        assert_eq!(
            succeeded.as_bool(),
            Some(expected),
            "{name}: {}",
            output.stdout
        );
    }
    assert_eq!(
        fs::read(app_data.join("config.json")).unwrap(),
        b"{\"token\":\"secret\"}"
    );
    assert!(!app_data.join("new.txt").exists());

    // 工作区上的持久授权是有意留下的；按登记撤掉（与移除工作区同一条路径）后再比。
    let cleanup = revoke_workspace(&context(&journal), &home);
    assert_eq!(cleanup.failed, 0);
    for (path, sids) in before.iter().zip(&baseline) {
        assert_eq!(
            &appcontainer_sids(path),
            sids,
            "{} 留下了 ACE",
            path.display()
        );
    }
}
