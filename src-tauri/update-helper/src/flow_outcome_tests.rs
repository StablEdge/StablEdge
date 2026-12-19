//! 整条流程，后半：第 6、7 步各种被拒的情况，和装过以后的四种结局（成功、退出码 0 但版本
//! 没变、退出码非 0 但已经装好、装到一半）。环境见 flow_tests.rs 的 `World`。

use std::path::PathBuf;

use super::tests::{World, DEB_FIELDS_V2, DEB_V1, DEB_V2, EXIT_OK};
use super::*;
use crate::constants::{APT_GET, DNF, DPKG, DPKG_DEB, DPKG_QUERY, RPM};
use crate::test_support::{
    serial_with_child_spawns, FAKE_DEB, FAKE_RPM, FAKE_RPM_PUBKEY, FAKE_RPM_SIG, PAYLOAD, PUBKEY_A,
    SIG_A,
};

const EXIT_FAILED: i32 = 1;
const RPM_V1: &str = "0.4.5\t1\n";
const RPM_V2: &str = "0.4.5\t2\n";
const RPM_FIELDS_V2: &str = "stabledge\t0\t0.4.5\t2\tx86_64\t1048576\n";
const INSTALL_OUTPUT: &[u8] = b"E: something went wrong\n";
/// 上面那段输出放进结果以后的样子。
const INSTALL_DETAIL: &str = "E: something went wrong";

fn rpm_request(world: &World) -> Request<'static> {
    world.request(FAKE_RPM_SIG, FAKE_RPM_PUBKEY)
}

// ---- 第 6 步 ----

#[test]
fn step6_validly_signed_file_that_is_not_a_package_is_refused() {
    // 同一把密钥也签别的东西：签名对，但不是 deb 也不是 rpm。
    let world = World::new(PAYLOAD);
    world.assert_refused(world.request(SIG_A, PUBKEY_A), Outcome::BadPackage);
    assert!(world.system.queries.borrow().is_empty());
}

#[test]
fn step6_missing_installer_or_not_installed_is_a_system_problem() {
    let no_apt = World::new(FAKE_DEB);
    no_apt.system.missing_programs.borrow_mut().push(APT_GET);
    no_apt.assert_refused(no_apt.deb_request(), Outcome::BadSystemState);

    // 有 rpm 没有 dnf（用 rpm-ostree 的系统）。
    let no_dnf = World::new(FAKE_RPM);
    no_dnf.system.missing_programs.borrow_mut().push(DNF);
    no_dnf.assert_refused(rpm_request(&no_dnf), Outcome::BadSystemState);

    let not_installed = World::new(FAKE_DEB);
    not_installed.system.reply(DPKG_QUERY, EXIT_FAILED, "");
    not_installed.assert_refused(not_installed.deb_request(), Outcome::BadSystemState);
}

#[test]
fn step6_deb_the_user_put_on_hold_is_reported_as_held_and_left_alone() {
    let world = World::new(FAKE_DEB);
    world
        .system
        .reply(DPKG_QUERY, EXIT_OK, "hold ok installed\t0.4.5-1");
    // 只查了已装状态这一次就停：包里写的什么不用看，更不去替用户解除。
    let report = world.run(world.deb_request());
    assert_eq!(report.outcome, Outcome::PackageHeld, "{:?}", report.reason);
    // 给人看的那句话里要有解除的办法。
    let names_the_command = report
        .reason
        .is_some_and(|reason| reason.contains("apt-mark"));
    assert!(names_the_command, "{:?}", report.reason);
    assert_eq!(world.system.queries.borrow().len(), 1);
    assert!(world.system.installs.borrow().is_empty(), "不该调用安装");
    world.assert_no_leftovers();
}

#[test]
fn step6_wrong_package_name_is_a_bad_package() {
    let world = World::new(FAKE_DEB);
    world.system.reply(DPKG_QUERY, EXIT_OK, DEB_V1);
    let fields = DEB_FIELDS_V2.replace("stabledge", "stabledge-internal");
    world.system.reply(DPKG_DEB, EXIT_OK, &fields);
    world.assert_refused(world.deb_request(), Outcome::BadPackage);
}

#[test]
fn step6_same_or_older_version_is_not_newer() {
    let same = World::new(FAKE_DEB);
    same.system.reply(DPKG_QUERY, EXIT_OK, DEB_V2);
    same.system.reply(DPKG_DEB, EXIT_OK, DEB_FIELDS_V2);
    same.assert_refused(same.deb_request(), Outcome::NotNewer);

    // dnf 不拦降级，小程序是唯一的闸。
    let older = World::new(FAKE_RPM);
    older.system.reply(RPM, EXIT_OK, "0.4.6\t1\n");
    older.system.reply(RPM, EXIT_OK, RPM_FIELDS_V2);
    older.assert_refused(rpm_request(&older), Outcome::NotNewer);
}

#[test]
fn step6_no_room_on_the_install_target_is_no_space() {
    let world = World::new(FAKE_DEB);
    world.system.reply(DPKG_QUERY, EXIT_OK, DEB_V1);
    // 安装后大小写成比假系统报的空闲空间还大。
    let fields = DEB_FIELDS_V2.replace("1024", "999999999999");
    world.system.reply(DPKG_DEB, EXIT_OK, &fields);
    world.system.reply(DPKG, EXIT_OK, "");
    world.assert_refused(world.deb_request(), Outcome::NoSpace);
}

// ---- 第 7 步 ----

#[test]
fn step7_busy_package_manager_is_refused_without_installing() {
    let world = World::new(FAKE_DEB);
    world.script_deb_checks();
    world.system.lock_held_for_checks.set(u64::MAX);
    world.assert_refused(world.deb_request(), Outcome::PkgManagerBusy);
}

// ---- 第 7、8、9 步：四种结局 ----

#[test]
fn deb_success_installs_the_verified_copy_once_and_cleans_up() {
    // 末尾要在流程放开锁以后马上再取一次。
    let _serial = serial_with_child_spawns();
    let world = World::new(FAKE_DEB);
    world.script_deb_checks();
    world.system.reply(DPKG_QUERY, EXIT_OK, DEB_V2);
    let report = world.run(world.deb_request());
    assert_eq!(report, Report::success());
    assert_eq!(world.system.scrubs.get(), 1);
    {
        let installs = world.system.installs.borrow();
        assert_eq!(installs.len(), 1);
        let call = installs.first().expect("应当装了一次");
        assert_eq!(call.program, APT_GET);
        // 装的是管理员目录里的拷贝，不是调用方给的路径。
        let installed_path = PathBuf::from(call.args.last().expect("应当有参数"));
        assert!(installed_path.starts_with(&world.layout.admin_update_dir));
        assert!(installed_path.ends_with("package.deb"));
        assert!(!call.args.contains(&world.package.clone().into_os_string()));
    }
    // 第一次查询在验签之后，查的是已装的包。
    let first_query = world.system.queries.borrow().first().cloned();
    assert_eq!(
        first_query.map(|(program, _)| program),
        Some(DPKG_QUERY.to_owned())
    );
    world.assert_no_leftovers();
    // 调用方的文件原样留着，锁已经放开。
    let original = std::fs::read(&world.package).expect("原文件应当还在");
    assert_eq!(original, FAKE_DEB);
    let retaken = take_run_lock(&world.layout.lock_file);
    assert!(retaken.is_ok(), "锁应当已经放开");
}

#[test]
fn rpm_success_goes_through_dnf_and_never_asks_dpkg() {
    let world = World::new(FAKE_RPM);
    world.system.reply(RPM, EXIT_OK, RPM_V1);
    world.system.reply(RPM, EXIT_OK, RPM_FIELDS_V2);
    world.system.reply(RPM, EXIT_OK, RPM_V2);
    let report = world.run(rpm_request(&world));
    assert_eq!(report, Report::success());
    {
        let installs = world.system.installs.borrow();
        assert_eq!(installs.len(), 1);
        let call = installs.first().expect("应当装了一次");
        assert_eq!(call.program, DNF);
        let installed_path = PathBuf::from(call.args.last().expect("应当有参数"));
        assert!(installed_path.ends_with("package.rpm"));
    }
    for program in [DPKG, DPKG_DEB, DPKG_QUERY] {
        assert!(!world.system.queried(program));
    }
    world.assert_no_leftovers();
}

/// 核对都过、装了一次之后：`exit_ok` 是包管理器的退出码是不是 0，`after` 是装完再查到的。
fn report_after_install(exit_ok: bool, after: &str) -> Report {
    let world = World::new(FAKE_DEB);
    world.script_deb_checks();
    world.system.reply(DPKG_QUERY, EXIT_OK, after);
    world.system.install_exit_ok.set(exit_ok);
    *world.system.install_output.borrow_mut() = INSTALL_OUTPUT.to_vec();
    let report = world.run(world.deb_request());
    assert_eq!(world.system.installs.borrow().len(), 1);
    world.assert_no_leftovers();
    report
}

#[test]
fn exit_zero_but_version_unchanged_is_install_failed() {
    let report = report_after_install(true, DEB_V1);
    assert_eq!(report.outcome, Outcome::InstallFailed);
    assert_eq!(report.detail, INSTALL_DETAIL);
}

#[test]
fn nonzero_exit_but_already_installed_is_ok_with_detail() {
    let report = report_after_install(false, DEB_V2);
    assert_eq!(report.outcome, Outcome::Ok);
    assert_eq!(report.detail, INSTALL_DETAIL);
}

#[test]
fn half_done_install_is_install_incomplete() {
    let report = report_after_install(false, "install ok half-configured\t0.4.5-2");
    assert_eq!(report.outcome, Outcome::InstallIncomplete);
    assert_eq!(report.detail, INSTALL_DETAIL);
}

#[test]
fn rpm_scriptlet_failure_with_the_new_version_in_place_is_ok_with_detail() {
    let world = World::new(FAKE_RPM);
    world.system.reply(RPM, EXIT_OK, RPM_V1);
    world.system.reply(RPM, EXIT_OK, RPM_FIELDS_V2);
    world.system.reply(RPM, EXIT_OK, RPM_V2);
    world.system.install_exit_ok.set(false);
    *world.system.install_output.borrow_mut() = INSTALL_OUTPUT.to_vec();
    let report = world.run(rpm_request(&world));
    assert_eq!(report.outcome, Outcome::Ok);
    assert_eq!(report.detail, INSTALL_DETAIL);
    world.assert_no_leftovers();
}
