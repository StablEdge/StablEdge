use std::path::PathBuf;

use super::{apply, decide, ResolvConf, Unusable, RESOLV_CONF};
use crate::security::sandbox::linux_args::SystemRoots;
use crate::security::sandbox::linux_ca_bundle::ResolvedFile;
use crate::security::sandbox::NetworkPolicy;

/// 假的系统、联网的策略和取只读路径的支撑。
#[path = "linux_resolv_conf_test_support.rs"]
mod support;

use support::{
    must_not_read_link, must_not_resolve, networked, policy, readonly_args, regular,
    systemd_resolved, unusable, FakeSystem, RESOLVED_DIR, RESOLVED_LINK_TEXT, RESOLVED_STUB,
};

#[test]
fn offline_calls_never_look_and_add_nothing() {
    let offline = policy(NetworkPolicy::Deny);
    assert_eq!(
        decide(&offline, must_not_read_link, must_not_resolve),
        ResolvConf::NotNeeded
    );
    let mut system = SystemRoots::detect(|_| false);
    let before = system.clone();
    assert_eq!(
        apply(&mut system, &offline, must_not_read_link, must_not_resolve),
        ResolvConf::NotNeeded
    );
    assert_eq!(system, before);
}

#[test]
fn systemd_resolved_layout_binds_the_one_target_file() {
    let decision = systemd_resolved().decide(&policy(networked()));
    assert_eq!(decision, ResolvConf::Bind(PathBuf::from(RESOLVED_STUB)));
}

#[test]
fn the_file_reaches_the_launcher_as_a_readonly_path_and_its_directory_does_not() {
    let networked_policy = policy(networked());
    let fake = systemd_resolved();
    let mut system = SystemRoots::detect(|_| false);
    let before = readonly_args(&networked_policy, &system);
    apply(
        &mut system,
        &networked_policy,
        fake.read_link(),
        fake.resolve(),
    );
    let after = readonly_args(&networked_policy, &system);
    // 只多这一个，排在原有的后面。
    let mut expected = before;
    expected.push(PathBuf::from(RESOLVED_STUB));
    assert_eq!(after, expected);
    // 那个目录里有 systemd-resolved 的控制 socket，不能整个交进去；`/run` 更不能。
    assert!(!after.contains(&PathBuf::from(RESOLVED_DIR)));
    assert!(!after.contains(&PathBuf::from("/run")));
    // 可执行的系统目录不动。
    let untouched = SystemRoots::detect(|_| false);
    assert_eq!(system.executable, untouched.executable);
}

#[test]
fn a_plain_file_in_etc_needs_nothing() {
    let fake = FakeSystem::new(&[], Some(regular(RESOLV_CONF)));
    let networked_policy = policy(networked());
    assert_eq!(fake.decide(&networked_policy), ResolvConf::AlreadyVisible);
    let mut system = SystemRoots::detect(|_| false);
    let before = system.clone();
    apply(
        &mut system,
        &networked_policy,
        fake.read_link(),
        fake.resolve(),
    );
    assert_eq!(system, before);
}

#[test]
fn an_absolute_link_into_run_is_bound() {
    const TARGET: &str = "/run/NetworkManager/resolv.conf";
    let fake = FakeSystem::new(&[(RESOLV_CONF, TARGET)], Some(regular(TARGET)));
    assert_eq!(
        fake.decide(&policy(networked())),
        ResolvConf::Bind(PathBuf::from(TARGET))
    );
}

#[test]
fn links_that_stay_in_visible_directories_are_followed() {
    // /etc/resolv.conf → /etc/alternatives/resolv.conf → /run/…：前两步沙箱里都看得到。
    const MIDDLE: &str = "/etc/alternatives/resolv.conf";
    let fake = FakeSystem::new(
        &[
            (RESOLV_CONF, "alternatives/resolv.conf"),
            (MIDDLE, "../../run/resolvconf/resolv.conf"),
        ],
        Some(regular("/run/resolvconf/resolv.conf")),
    );
    assert_eq!(
        fake.decide(&policy(networked())),
        ResolvConf::Bind(PathBuf::from("/run/resolvconf/resolv.conf"))
    );
    // 最后落在 /usr 里的：本来就看得到。
    let in_usr = FakeSystem::new(
        &[(RESOLV_CONF, "../usr/lib/systemd/resolv.conf")],
        Some(regular("/usr/lib/systemd/resolv.conf")),
    );
    assert_eq!(
        in_usr.decide(&policy(networked())),
        ResolvConf::AlreadyVisible
    );
}

#[test]
fn a_link_through_a_place_the_sandbox_cannot_see_is_not_bound() {
    // /var/run 自己是指到 /run 的链接：沙箱里没有 /var/run，绑了 /run 下的真实文件也走不到。
    let fake = FakeSystem::new(
        &[(RESOLV_CONF, "/var/run/NetworkManager/resolv.conf")],
        Some(regular("/run/NetworkManager/resolv.conf")),
    );
    assert_eq!(
        fake.decide(&policy(networked())),
        unusable(Unusable::LinkChain)
    );
    // /etc 里的一级目录是指到别处的链接：字面上还在 /etc 里，真实文件不在。
    let directory_link = FakeSystem::new(&[], Some(regular("/run/netconfig/resolv.conf")));
    assert_eq!(
        directory_link.decide(&policy(networked())),
        unusable(Unusable::LinkChain)
    );
}

#[test]
fn a_chain_that_never_ends_is_not_bound() {
    let fake = FakeSystem::new(
        &[(RESOLV_CONF, "resolv.conf")],
        Some(regular(RESOLVED_STUB)),
    );
    assert_eq!(
        fake.decide(&policy(networked())),
        unusable(Unusable::LinkChain)
    );
}

#[test]
fn missing_or_not_a_regular_file_is_not_bound() {
    let dangling = FakeSystem::new(&[(RESOLV_CONF, RESOLVED_LINK_TEXT)], None);
    assert_eq!(
        dangling.decide(&policy(networked())),
        unusable(Unusable::Missing)
    );
    let directory = ResolvedFile {
        is_regular_file: false,
        ..regular(RESOLVED_STUB)
    };
    let fake = FakeSystem::new(&[(RESOLV_CONF, RESOLVED_LINK_TEXT)], Some(directory));
    assert_eq!(
        fake.decide(&policy(networked())),
        unusable(Unusable::NotRegularFile)
    );
}

#[test]
fn targets_outside_run_or_in_a_user_runtime_directory_are_not_bound() {
    for target in [
        "/home/u/resolv.conf",
        "/tmp/resolv.conf",
        "/var/lib/net/resolv.conf",
        "/run/user/1000/resolv.conf",
        "/runtime/resolv.conf",
    ] {
        let fake = FakeSystem::new(&[(RESOLV_CONF, target)], Some(regular(target)));
        assert_eq!(
            fake.decide(&policy(networked())),
            unusable(Unusable::OutsideRun),
            "{target}"
        );
    }
}

#[test]
fn an_unusable_file_changes_nothing() {
    let fake = FakeSystem::new(&[(RESOLV_CONF, RESOLVED_LINK_TEXT)], None);
    let networked_policy = policy(networked());
    let mut system = SystemRoots::detect(|_| false);
    let before = system.clone();
    let decision = apply(
        &mut system,
        &networked_policy,
        fake.read_link(),
        fake.resolve(),
    );
    assert_eq!(decision, unusable(Unusable::Missing));
    assert_eq!(system, before);
}

#[test]
fn a_target_already_inside_a_policy_root_needs_nothing() {
    const TARGET: &str = "/home/u/project/etc/resolv.conf";
    let fake = FakeSystem::new(&[(RESOLV_CONF, TARGET)], Some(regular(TARGET)));
    assert_eq!(
        fake.decide(&policy(networked())),
        ResolvConf::AlreadyVisible
    );
}
