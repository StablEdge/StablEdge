//! 安装命令、等空闲、装完下结论。「安装」是假的：只记下被调用的参数。
//! 从等空闲到装完再查的整段用例在 install_confirm_tests.rs。

use super::*;
use crate::constants::{DPKG_QUERY, RPM, RPM_TRANSACTION_LOCK};
use crate::package_parse::PkgId;
use crate::test_support::{FakeSystem, TempDir};

pub(super) const EXIT_OK: i32 = 0;
const EXIT_FAILED: i32 = 1;
/// 300 秒里每 2 秒看一次：睡 150 次，看 151 次。
const EXPECTED_SLEEPS: u64 = 150;
const EXPECTED_CHECKS: u64 = 151;
/// 任何一条安装命令里都不许出现的字样：允许降级、跳过签名检查、顺手卸别的包。
const FORBIDDEN_IN_INSTALL_ARGS: [&str; 8] = [
    "downgrade",
    "nogpgcheck",
    "gpgcheck=0",
    "unauthenticated",
    "force-yes",
    "allowerasing",
    "skip-broken",
    "nobest",
];

fn strs(items: &[&str]) -> Vec<OsString> {
    items.iter().map(OsString::from).collect()
}

fn deb_id(version: &str) -> PkgId {
    PkgId::Deb(version.to_owned())
}

fn rpm_id(version: &str, release: &str) -> PkgId {
    PkgId::Rpm {
        version: version.to_owned(),
        release: release.to_owned(),
    }
}

pub(super) fn deb_plan() -> Plan {
    Plan {
        kind: PkgKind::Deb,
        before: deb_id("0.4.5-1"),
        candidate: deb_id("0.4.5-2"),
    }
}

pub(super) fn rpm_plan() -> Plan {
    Plan {
        kind: PkgKind::Rpm,
        before: rpm_id("0.4.5", "1"),
        candidate: rpm_id("0.4.5", "2"),
    }
}

// ---- 安装命令 ----

#[test]
fn apt_command_is_exactly_this() {
    let command = install_command(PkgKind::Deb, Path::new("/stage/package.deb"));
    assert_eq!(command.program, "/usr/bin/apt-get");
    assert_eq!(
        command.args,
        strs(&[
            "install",
            "-y",
            "--no-remove",
            "-o",
            "Dpkg::Options::=--force-confdef",
            "-o",
            "Dpkg::Options::=--force-confold",
            "-o",
            "DPkg::Lock::Timeout=30",
            "/stage/package.deb",
        ])
    );
    assert_eq!(
        command.extra_env,
        vec![("DEBIAN_FRONTEND", "noninteractive")]
    );
}

#[test]
fn dnf_command_is_exactly_this() {
    let command = install_command(PkgKind::Rpm, Path::new("/stage/package.rpm"));
    assert_eq!(command.program, "/usr/bin/dnf");
    assert_eq!(
        command.args,
        strs(&[
            "install",
            "-y",
            "--setopt=*.skip_if_unavailable=1",
            "/stage/package.rpm",
        ])
    );
    assert!(command.extra_env.is_empty());
}

#[test]
fn no_install_command_allows_downgrade_or_skips_signature_checks() {
    for kind in [PkgKind::Deb, PkgKind::Rpm] {
        let command = install_command(kind, Path::new("/stage/package"));
        for arg in &command.args {
            let text = arg.to_string_lossy().to_lowercase();
            for forbidden in FORBIDDEN_IN_INSTALL_ARGS {
                assert!(!text.contains(forbidden), "{text} 里有 {forbidden}");
            }
        }
    }
}

// ---- 等空闲 ----

#[test]
fn free_lock_means_no_waiting() {
    let system = FakeSystem::new();
    assert!(wait_until_free(&system, PkgKind::Deb));
    assert_eq!(system.sleeps.get(), 0);
    assert_eq!(system.lock_checks.get(), 1);
}

#[test]
fn waiting_ends_as_soon_as_the_lock_is_released() {
    let system = FakeSystem::new();
    system.lock_held_for_checks.set(3);
    assert!(wait_until_free(&system, PkgKind::Deb));
    assert_eq!(system.sleeps.get(), 3);
    assert_eq!(system.lock_checks.get(), 4);
}

#[test]
fn waiting_gives_up_after_the_limit() {
    let system = FakeSystem::new();
    system.lock_held_for_checks.set(u64::MAX);
    assert!(!wait_until_free(&system, PkgKind::Deb));
    assert_eq!(system.sleeps.get(), EXPECTED_SLEEPS);
    assert_eq!(system.lock_checks.get(), EXPECTED_CHECKS);
    // 最后一次看的时候刚好放开，仍算等到了。
    let released_late = FakeSystem::new();
    released_late.lock_held_for_checks.set(EXPECTED_SLEEPS);
    assert!(wait_until_free(&released_late, PkgKind::Deb));
}

#[test]
fn rpm_watches_the_rpm_transaction_lock_and_waits_the_same_way() {
    // 路径是在 Fedora 43、44、45 上实测出来的，写死在这里：改它之前要重新实测。
    assert_eq!(RPM_TRANSACTION_LOCK, "/usr/lib/sysimage/rpm/.rpm.lock");
    assert_eq!(RPM_BUSY_LOCKS, [RPM_TRANSACTION_LOCK].as_slice());

    let free = FakeSystem::new();
    assert!(wait_until_free(&free, PkgKind::Rpm));
    assert_eq!(free.sleeps.get(), 0);
    assert_eq!(free.lock_checks.get(), 1);

    let released = FakeSystem::new();
    released.lock_held_for_checks.set(3);
    assert!(wait_until_free(&released, PkgKind::Rpm));
    assert_eq!(released.sleeps.get(), 3);

    let stuck = FakeSystem::new();
    stuck.lock_held_for_checks.set(u64::MAX);
    assert!(!wait_until_free(&stuck, PkgKind::Rpm));
    assert_eq!(stuck.sleeps.get(), EXPECTED_SLEEPS);
    assert_eq!(stuck.lock_checks.get(), EXPECTED_CHECKS);
}

// ---- 下结论 ----

#[test]
fn conclusion_follows_the_table() {
    let plan = deb_plan();
    let healthy = |version: &str| Installed::Healthy(deb_id(version));
    assert_eq!(conclude(&plan, &healthy("0.4.5-2")), Outcome::Ok);
    assert_eq!(conclude(&plan, &healthy("0.4.5-1")), Outcome::InstallFailed);
    for after in [
        healthy("0.4.5-3"),
        healthy(""),
        Installed::Repairable(deb_id("0.4.5-2")),
        Installed::Repairable(deb_id("0.4.5-1")),
        Installed::Unusable,
        // 装的过程中被人锁住：不知道停在哪个版本上，照样算装到一半。
        Installed::Held,
        // 写法对不上类型（不会出现）也算装到一半。
        Installed::Healthy(rpm_id("0.4.5", "2")),
    ] {
        assert_eq!(
            conclude(&plan, &after),
            Outcome::InstallIncomplete,
            "{after:?}"
        );
    }
    let rpm = rpm_plan();
    assert_eq!(
        conclude(&rpm, &Installed::Healthy(rpm_id("0.4.5", "2"))),
        Outcome::Ok
    );
    assert_eq!(
        conclude(&rpm, &Installed::Healthy(rpm_id("0.4.5", "1"))),
        Outcome::InstallFailed
    );
}

#[test]
fn query_installed_tells_healthy_repairable_held_and_unusable_apart() {
    let scratch = TempDir::new();
    let system = FakeSystem::new();
    system.reply(DPKG_QUERY, EXIT_OK, "install ok installed\t0.4.5-1");
    system.reply(DPKG_QUERY, EXIT_OK, "install ok half-configured\t0.4.5-2");
    system.reply(DPKG_QUERY, EXIT_OK, "hold ok installed\t0.4.5-1");
    // 锁住的同时状态也不对，仍按「锁住」报：不解除什么都动不了。
    system.reply(DPKG_QUERY, EXIT_OK, "hold ok half-configured\t0.4.5-1");
    // 只认第一个词正好是 hold 的。
    system.reply(DPKG_QUERY, EXIT_OK, "holding ok installed\t0.4.5-1");
    system.reply(RPM, EXIT_OK, "0.4.5\t1\n");
    system.reply(RPM, EXIT_FAILED, "0.4.5\t1\n");
    let ask = |kind| query_installed(&system, kind, scratch.path());
    assert_eq!(ask(PkgKind::Deb), Installed::Healthy(deb_id("0.4.5-1")));
    assert_eq!(ask(PkgKind::Deb), Installed::Repairable(deb_id("0.4.5-2")));
    assert_eq!(ask(PkgKind::Deb), Installed::Held);
    assert_eq!(ask(PkgKind::Deb), Installed::Held);
    assert_eq!(ask(PkgKind::Deb), Installed::Unusable);
    assert_eq!(ask(PkgKind::Rpm), Installed::Healthy(rpm_id("0.4.5", "1")));
    // 退出码不是 0 时不看输出。
    assert_eq!(ask(PkgKind::Rpm), Installed::Unusable);
}
