//! 遮挡核验的落盘用例（临时目录 + 假 SID，不起 AppContainer）。

use super::*;
use crate::security::sandbox::windows_acl::{grant_directory, grant_file};
use crate::security::sandbox::windows_acl_deny::test_support::{
    aces, layout, DIRECTORY_READ, DIRECTORY_READ_WRITE, SID,
};
use crate::security::sandbox::windows_acl_image::write_local;
use crate::security::sandbox::windows_grant_ace::{allow_ace, descendant_flags};
use rappct::sid::AppContainerSid;

fn forbidden() -> Vec<Vec<u8>> {
    forbidden_sids(SID, &[], false).unwrap()
}

#[test]
fn clean_protected_dir_passes_and_run_roots_are_not_inspected() {
    let l = layout();
    let sid = AppContainerSid::from_sddl(SID);
    let run_root = l.app_data.join("threads");
    grant_directory(&sid, &run_root, DIRECTORY_READ).unwrap();
    verify(std::slice::from_ref(&l.app_data), &[run_root], &forbidden()).unwrap();
}

#[test]
fn explicit_allow_on_a_child_fails_closed_and_is_left_alone() {
    let l = layout();
    let sid = AppContainerSid::from_sddl(SID);
    grant_file(&sid, &l.secret, DIRECTORY_READ).unwrap();
    match verify(std::slice::from_ref(&l.app_data), &[], &forbidden()) {
        Err(SandboxError::MaskIncomplete) => {}
        Err(other) => panic!("expected MASK_INCOMPLETE, got {other}"),
        Ok(()) => panic!("expected MASK_INCOMPLETE, got Ok"),
    }
    assert_eq!(aces(&l.secret).len(), 1, "不替用户改显式 ACE");
}

#[test]
fn inherited_allow_on_a_child_is_stripped_then_passes() {
    let l = layout();
    let sid = sid_bytes(SID).unwrap();
    let image = read_image(&l.secret).unwrap();
    let mut planted = image.aces.clone();
    planted.push(allow_ace(
        descendant_flags(false),
        DIRECTORY_READ_WRITE,
        &sid,
    ));
    write_local(&l.secret, image.control, image.revision, &planted).unwrap();
    assert_eq!(aces(&l.secret).len(), 1);
    verify(std::slice::from_ref(&l.app_data), &[], &forbidden()).unwrap();
    assert!(aces(&l.secret).is_empty());
    assert_eq!(read_image(&l.secret).unwrap(), image);
}

#[test]
fn online_runs_also_forbid_internet_client_capability() {
    let offline = forbidden_sids(SID, &[], false).unwrap();
    let online = forbidden_sids(SID, &[], true).unwrap();
    assert_eq!(online.len(), offline.len() + 1);
    assert_eq!(
        online.last().unwrap(),
        &sid_bytes(INTERNET_CLIENT_CAPABILITY).unwrap()
    );
}
