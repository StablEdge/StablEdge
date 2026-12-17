//! 断开继承的纯逻辑（复制件与认领）和恢复失败路径：用可注入的失败桩模拟 `SetNamedSecurityInfoW`
//! 报错，核对返回 `AclRestore`、日志带码且不带路径、残留标记留着；下次启动 / 下次运行都能恢复。

use super::test_support::{context, images, layout, policy, protected, walk, Layout, SID};
use super::{mask_protected, ProtectedKind};
use crate::security::sandbox::protected::ProtectedRoots;
use crate::security::sandbox::windows_acl_detach::{
    holders, recover, DetachContext, RESTORE_FAILED_LOG_CODE,
};
use crate::security::sandbox::windows_acl_edit::{ACCESS_ALLOWED_ACE_TYPE, ACCESS_DENIED_ACE_TYPE};
use crate::security::sandbox::windows_acl_image::{
    detached_aces, without_copies, write_aces, DaclImage, Inheritance,
};
use crate::security::sandbox::SandboxError;
use crate::test_support::log_capture::capture;
use rappct::sid::AppContainerSid;
use std::path::Path;
use windows::Win32::Security::{CONTAINER_INHERIT_ACE, INHERITED_ACE, OBJECT_INHERIT_ACE};

const INJECTED: &str = "injected SetNamedSecurityInfoW failure";
/// 合成 ACE 的 SID 颁发机构：5 = NT AUTHORITY（用户 / SYSTEM），15 = AppContainer。
const NT_AUTHORITY: u8 = 5;
const APP_PACKAGE_AUTHORITY: u8 = 15;
const SYNTHETIC_MASK: u32 = 0x0012_019F;
/// 4 字节头 + 4 字节掩码 + 12 字节 SID（修订号、1 个子授权、6 字节颁发机构、4 字节子授权）。
const SYNTHETIC_ACE_LEN: u16 = 20;
const SID_REVISION: u8 = 1;
const ONE_SUB_AUTHORITY: u8 = 1;
const SYNTHETIC_RID: u32 = 21;

fn flag(bits: u32) -> u8 {
    u8::try_from(bits).unwrap()
}

fn ace(kind: u8, flags: u8, authority: u8) -> Vec<u8> {
    let mut bytes = vec![kind, flags];
    bytes.extend_from_slice(&SYNTHETIC_ACE_LEN.to_le_bytes());
    bytes.extend_from_slice(&SYNTHETIC_MASK.to_le_bytes());
    bytes.extend_from_slice(&[SID_REVISION, ONE_SUB_AUTHORITY, 0, 0, 0, 0, 0, authority]);
    bytes.extend_from_slice(&SYNTHETIC_RID.to_le_bytes());
    bytes
}

fn failing_writer(
    _path: &Path,
    _revision: u8,
    _aces: &[Vec<u8>],
    _inheritance: Inheritance,
) -> Result<(), String> {
    Err(INJECTED.to_owned())
}

fn app_data_only(l: &Layout) -> Vec<crate::security::sandbox::ContainedProtected> {
    let masked = ProtectedRoots::new(vec![l.app_data.clone()]).contained_in(&l.home);
    assert_eq!(masked[0].kind, ProtectedKind::AppData);
    masked
}

/// 显式 ACE 原样；继承来的去掉 INHERITED 位复制（继承标志不变）；只丢 AppContainer 的继承允许，
/// AppContainer 的继承拒绝照样复制。
#[test]
fn detached_aces_copy_inheritance_except_app_package_allows() {
    let inherit = flag(CONTAINER_INHERIT_ACE.0 | OBJECT_INHERIT_ACE.0);
    let inherited = inherit | flag(INHERITED_ACE.0);
    let explicit_user = ace(ACCESS_ALLOWED_ACE_TYPE, inherit, NT_AUTHORITY);
    let inherited_user = ace(ACCESS_ALLOWED_ACE_TYPE, inherited, NT_AUTHORITY);
    let inherited_package = ace(ACCESS_ALLOWED_ACE_TYPE, inherited, APP_PACKAGE_AUTHORITY);
    let inherited_deny = ace(ACCESS_DENIED_ACE_TYPE, inherited, APP_PACKAGE_AUTHORITY);
    let image = DaclImage {
        control: 0,
        revision: SID_REVISION,
        aces: vec![
            explicit_user.clone(),
            inherited_user,
            inherited_package,
            inherited_deny,
        ],
    };
    let (aces, copies) = detached_aces(&image);
    let user_copy = ace(ACCESS_ALLOWED_ACE_TYPE, inherit, NT_AUTHORITY);
    let deny_copy = ace(ACCESS_DENIED_ACE_TYPE, inherit, APP_PACKAGE_AUTHORITY);
    assert_eq!(copies, vec![user_copy.clone(), deny_copy.clone()]);
    assert_eq!(aces, vec![explicit_user, user_copy, deny_copy]);
}

/// 复制件按字节逐条认领（重复的也各认一条），缺一条就整体放弃。
#[test]
fn without_copies_claims_each_copy_once_or_gives_up() {
    let user = ace(ACCESS_ALLOWED_ACE_TYPE, 0, NT_AUTHORITY);
    let other = ace(ACCESS_DENIED_ACE_TYPE, 0, NT_AUTHORITY);
    let copies = vec![user.clone(), user.clone()];
    let current = vec![other.clone(), user.clone(), user.clone()];
    assert_eq!(without_copies(&current, &copies), Some(vec![other.clone()]));
    assert_eq!(without_copies(&[other, user], &copies), None);
}

/// ② 恢复失败：返回 AclRestore，日志带码和底层错误、不带路径，标记留着；启动恢复再失败也留着，
/// 换成真实写盘后恢复成功，整份 DACL 与之前一致。日志经全局的线程缓冲捕获
/// （[`crate::test_support::log_capture`]）：那几条 WARN 在调用 `finish` / `recover` 的本线程同步打出。
#[test]
fn restore_failure_returns_error_logs_code_and_keeps_marker_for_startup() {
    let l = layout();
    let journal = tempfile::tempdir().unwrap();
    let paths = walk(&l.home);
    let before = images(&paths);
    let failing = DetachContext::new(journal.path().to_path_buf(), failing_writer);
    let sid = AppContainerSid::from_sddl(SID);
    let program = l.snapshot.join("run.py");
    let guard = mask_protected(
        &sid,
        &app_data_only(&l),
        &policy(&l),
        &program,
        failing.clone(),
    )
    .unwrap();
    let (result, log) = capture(|| guard.finish());
    assert!(
        matches!(result, Err(SandboxError::AclRestore)),
        "{result:?}"
    );
    assert!(log.contains(RESTORE_FAILED_LOG_CODE), "{log}");
    assert!(log.contains(INJECTED), "{log}");
    assert!(!log.contains(&*l.app_data.to_string_lossy()), "{log}");
    assert!(!log.contains(&*l.home.to_string_lossy()), "{log}");
    let marker = failing.journal().file_for(&l.app_data);
    assert!(marker.is_file());
    assert!(protected(&l.app_data));
    assert_eq!(holders(&l.app_data), 0);

    let (counts, log) = capture(|| recover(failing.journal(), failing_writer));
    assert_eq!(counts, (0, 1));
    assert!(log.contains(RESTORE_FAILED_LOG_CODE), "{log}");
    assert!(marker.is_file());

    assert_eq!(recover(failing.journal(), write_aces), (1, 0));
    assert!(!marker.exists());
    assert_eq!(images(&paths), before);
}

/// 恢复失败留下的标记被下次运行直接接管（不再断一次），那次运行结束时一并恢复。
#[test]
fn leftover_marker_is_adopted_by_the_next_run() {
    let l = layout();
    let journal = tempfile::tempdir().unwrap();
    let paths = walk(&l.home);
    let before = images(&paths);
    let failing = DetachContext::new(journal.path().to_path_buf(), failing_writer);
    let sid = AppContainerSid::from_sddl(SID);
    let program = l.snapshot.join("run.py");
    let masked = app_data_only(&l);
    let first = mask_protected(&sid, &masked, &policy(&l), &program, failing).unwrap();
    assert!(matches!(first.finish(), Err(SandboxError::AclRestore)));
    let marker = context(&journal).journal().file_for(&l.app_data);
    let recorded = std::fs::read(&marker).unwrap();

    let next = mask_protected(&sid, &masked, &policy(&l), &program, context(&journal)).unwrap();
    assert_eq!(holders(&l.app_data), 1);
    assert!(protected(&l.app_data));
    assert_eq!(
        std::fs::read(&marker).unwrap(),
        recorded,
        "接管时不该重写记录"
    );
    next.finish().unwrap();
    assert!(context(&journal).journal().entries().is_empty());
    assert_eq!(images(&paths), before);
}
