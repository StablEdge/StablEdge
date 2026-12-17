//! 同一路径上并发授予 / 撤销 ACL：每个 SID 的 ACE 增删都不能被别的 SID 的读改写覆盖。

use super::{grant_directory, revoke_path_access, with_path_acl_lock};
use rappct::sid::AppContainerSid;
use std::path::Path;
use std::sync::{Arc, Barrier};

/// 只需格式合法的 AppContainer SID，不注册 profile。
const SID_A: &str =
    "S-1-15-2-1000000001-1000000002-1000000003-1000000004-1000000005-1000000006-1000000007";
const SID_B: &str =
    "S-1-15-2-2000000001-2000000002-2000000003-2000000004-2000000005-2000000006-2000000007";
const SID_C: &str =
    "S-1-15-2-3000000001-3000000002-3000000003-3000000004-3000000005-3000000006-3000000007";
const GENERIC_READ: u32 = 0x0012_0089;

/// `path` 的 DACL 里是否有 `sid` 的允许型 ACE（显式或继承）。
fn has_allowed_ace(path: &Path, sid: &str) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Authorization::{
        ConvertStringSidToSidW, GetNamedSecurityInfoW, SE_FILE_OBJECT,
    };
    use windows::Win32::Security::{
        EqualSid, GetAce, ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, DACL_SECURITY_INFORMATION,
        PSECURITY_DESCRIPTOR, PSID,
    };

    let path_w: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let sid_w: Vec<u16> = sid.encode_utf16().chain([0]).collect();
    unsafe {
        let mut target = PSID::default();
        ConvertStringSidToSidW(PCWSTR(sid_w.as_ptr()), &mut target).unwrap();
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
        assert_eq!(status.0, 0, "GetNamedSecurityInfoW");
        let mut found = false;
        for index in 0..(*dacl).AceCount {
            let mut ace: *mut core::ffi::c_void = std::ptr::null_mut();
            if GetAce(dacl, u32::from(index), &mut ace).is_err() {
                continue;
            }
            if (*(ace as *const ACE_HEADER)).AceType != 0 {
                continue;
            }
            let allowed = &*(ace as *const ACCESS_ALLOWED_ACE);
            let ace_sid = PSID(std::ptr::addr_of!(allowed.SidStart) as *mut core::ffi::c_void);
            if EqualSid(ace_sid, target).is_ok() {
                found = true;
                break;
            }
        }
        let _ = LocalFree(Some(HLOCAL(descriptor.0)));
        let _ = LocalFree(Some(HLOCAL(target.0)));
        found
    }
}

/// 两个线程同时起跑，各做一次 ACL 操作。
fn race(root: &Path, first: Op, second: Op) {
    let barrier = Arc::new(Barrier::new(2));
    let workers: Vec<_> = [first, second]
        .into_iter()
        .map(|op| {
            let (barrier, root) = (Arc::clone(&barrier), root.to_path_buf());
            std::thread::spawn(move || {
                barrier.wait();
                op.apply(&root);
            })
        })
        .collect();
    for worker in workers {
        worker.join().unwrap();
    }
}

#[derive(Clone, Copy)]
enum Op {
    Grant(&'static str),
    Revoke(&'static str),
}

impl Op {
    fn apply(self, root: &Path) {
        match self {
            Op::Grant(sid) => {
                grant_directory(&AppContainerSid::from_sddl(sid), root, GENERIC_READ).unwrap();
            }
            Op::Revoke(sid) => revoke_path_access(root, sid).unwrap(),
        }
    }
}

fn assert_aces(paths: &[&Path], expected: &[(&str, bool)], round: usize) {
    for path in paths {
        for (sid, present) in expected {
            assert_eq!(
                has_allowed_ace(path, sid),
                *present,
                "round {round}: {sid} on {}",
                path.display()
            );
        }
    }
}

#[test]
fn concurrent_grants_and_interleaved_revokes_keep_each_sid_ace() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("shared-snapshot");
    std::fs::create_dir_all(root.join("scripts")).unwrap();
    let file = root.join("scripts").join("run.py");
    std::fs::write(&file, b"print(1)").unwrap();
    let paths = [root.as_path(), file.as_path()];
    for round in 0..16 {
        race(&root, Op::Grant(SID_A), Op::Grant(SID_B));
        assert_aces(&paths, &[(SID_A, true), (SID_B, true)], round);
        race(&root, Op::Revoke(SID_A), Op::Grant(SID_C));
        assert_aces(
            &paths,
            &[(SID_A, false), (SID_B, true), (SID_C, true)],
            round,
        );
        race(&root, Op::Revoke(SID_B), Op::Revoke(SID_C));
        assert_aces(
            &paths,
            &[(SID_A, false), (SID_B, false), (SID_C, false)],
            round,
        );
    }
}

#[test]
fn path_lock_serializes_the_same_path_under_different_spellings() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Shared");
    std::fs::create_dir_all(&root).unwrap();
    let other_spelling = dir.path().join("x").join("..").join("SHARED");
    std::fs::create_dir_all(dir.path().join("x")).unwrap();
    let barrier = Arc::new(Barrier::new(2));
    let inside = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let workers: Vec<_> = [root.clone(), other_spelling]
        .into_iter()
        .map(|path| {
            let (barrier, inside) = (Arc::clone(&barrier), Arc::clone(&inside));
            std::thread::spawn(move || {
                barrier.wait();
                with_path_acl_lock(&path, || {
                    use std::sync::atomic::Ordering;
                    assert_eq!(
                        inside.fetch_add(1, Ordering::SeqCst),
                        0,
                        "同一对象同时只有一个"
                    );
                    std::thread::sleep(std::time::Duration::from_millis(50));
                    inside.fetch_sub(1, Ordering::SeqCst);
                });
            })
        })
        .collect();
    for worker in workers {
        worker.join().unwrap();
    }
}
