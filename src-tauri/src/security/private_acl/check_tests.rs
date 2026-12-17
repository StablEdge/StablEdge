//! 核对规则逐条测：用内存里拼的描述符，不碰文件系统。

use windows_sys::Win32::Security::{
    EqualSid, SetSecurityDescriptorControl, SetSecurityDescriptorDacl, WinBuiltinUsersSid,
    WinWorldSid, ACE_FLAGS, INHERITED_ACE, SE_DACL_PROTECTED,
};

use super::check::{judge_descriptor, Violation};
use super::descriptor::{Descriptor, Grant, Sid};

const NO_FLAGS: ACE_FLAGS = 0;
const CLEARED: u16 = 0;

struct People {
    user: Sid,
    system: Sid,
}

fn people() -> People {
    People {
        user: Sid::current_user().expect("user sid"),
        system: Sid::local_system().expect("system sid"),
    }
}

fn judge(descriptor: &Descriptor, people: &People) -> Result<(), Violation> {
    // SAFETY: `descriptor` 自己持有描述符及其属主、ACL，判定期间一直活着。
    unsafe { judge_descriptor(descriptor.as_ptr(), &people.user, &people.system) }
}

fn grant(sid: &Sid) -> Grant<'_> {
    Grant {
        sid,
        flags: NO_FLAGS,
    }
}

#[test]
fn user_and_system_only_is_accepted() {
    let p = people();
    let descriptor =
        Descriptor::build(&p.user, &[grant(&p.user), grant(&p.system)]).expect("build");
    assert_eq!(judge(&descriptor, &p), Ok(()));
}

/// 空 DACL（一条 ACE 都没有）谁都进不来，可以收。
#[test]
fn empty_protected_dacl_is_accepted() {
    let p = people();
    let descriptor = Descriptor::build(&p.user, &[]).expect("build");
    assert_eq!(judge(&descriptor, &p), Ok(()));
}

#[test]
fn everyone_entry_is_refused() {
    let p = people();
    let world = Sid::well_known(WinWorldSid).expect("world sid");
    let descriptor = Descriptor::build(&p.user, &[grant(&p.user), grant(&world)]).expect("build");
    assert_eq!(judge(&descriptor, &p), Err(Violation::ForeignGrantee));
}

#[test]
fn users_group_entry_is_refused() {
    let p = people();
    let users = Sid::well_known(WinBuiltinUsersSid).expect("users sid");
    let descriptor = Descriptor::build(&p.user, &[grant(&users)]).expect("build");
    assert_eq!(judge(&descriptor, &p), Err(Violation::ForeignGrantee));
}

#[test]
fn foreign_owner_is_refused() {
    let p = people();
    // SAFETY: 两个 SID 都由 `Sid` 自己持有。以 SYSTEM 身份跑测试时两者相同，此条不适用。
    if unsafe { EqualSid(p.user.as_psid(), p.system.as_psid()) } != 0 {
        return;
    }
    let descriptor =
        Descriptor::build(&p.system, &[grant(&p.user), grant(&p.system)]).expect("build");
    assert_eq!(judge(&descriptor, &p), Err(Violation::ForeignOwner));
}

#[test]
fn inherited_entry_is_refused() {
    let p = people();
    let inherited = Grant {
        sid: &p.user,
        flags: INHERITED_ACE,
    };
    let descriptor = Descriptor::build(&p.user, &[inherited]).expect("build");
    assert_eq!(judge(&descriptor, &p), Err(Violation::InheritedEntry));
}

#[test]
fn unprotected_dacl_is_refused() {
    let p = people();
    let descriptor = Descriptor::build(&p.user, &[grant(&p.user)]).expect("build");
    // SAFETY: 描述符由 `descriptor` 持有且是绝对格式，可以就地改控制位。
    let ok =
        unsafe { SetSecurityDescriptorControl(descriptor.as_ptr(), SE_DACL_PROTECTED, CLEARED) };
    assert_ne!(ok, 0);
    assert_eq!(judge(&descriptor, &p), Err(Violation::InheritsFromParent));
}

/// 空 DACL 指针（NULL DACL）表示人人可访问，必须拒绝。
#[test]
fn null_dacl_is_refused() {
    let p = people();
    let descriptor = Descriptor::build(&p.user, &[grant(&p.user)]).expect("build");
    // SAFETY: 同上；把 DACL 换成 NULL DACL（present 但指针为空）。
    let ok = unsafe { SetSecurityDescriptorDacl(descriptor.as_ptr(), 1, std::ptr::null(), 0) };
    assert_ne!(ok, 0);
    assert_eq!(judge(&descriptor, &p), Err(Violation::MissingDacl));
}

#[test]
fn violation_text_names_the_rule_not_the_content() {
    let text = Violation::ForeignGrantee.to_string();
    assert!(text.contains("SYSTEM"));
}
