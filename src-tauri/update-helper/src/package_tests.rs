//! 核对包这一步。查询命令的回应由假的系统接口给；没有排回应的查询一旦被调用，用例会当场
//! 失败，所以每条用例同时也在断言「没有多调别的命令」。

use super::*;
use crate::identity::{effective_uid, Caller};
use crate::staging::{copy_into_admin_dir, open_callers_file, prepare_admin_dirs};
use crate::test_support::{layout_under, FakeSystem, TempDir, FAKE_DEB, FAKE_RPM, PAYLOAD};

const DEB_INSTALLED_1: &str = "install ok installed\t0.4.5-1";
const DEB_FIELDS_2: &str =
    "Package: stabledge\nVersion: 0.4.5-2\nArchitecture: amd64\nInstalled-Size: 1024\n";
const RPM_INSTALLED_1: &str = "0.4.5\t1\n";
const RPM_FIELDS_2: &str = "stabledge\t0\t0.4.5\t2\tx86_64\t1048576\n";
/// 上面两份包信息里写的安装后大小（字节）。
const INSTALLED_BYTES: u64 = 1_048_576;
const EXIT_FAILED: i32 = 1;

/// 一份已经拷进管理员目录的文件，和配套的假系统。字段的先后就是丢掉的先后。
struct Fixture {
    staged: Staged,
    layout: Layout,
    system: FakeSystem,
    _root: TempDir,
}

fn fixture(content: &[u8]) -> Fixture {
    let root = TempDir::new();
    let layout = layout_under(root.path());
    let system = FakeSystem::new();
    prepare_admin_dirs(&layout).expect("应当建得出管理员目录");
    let source = root.path().join("update.bin");
    std::fs::write(&source, content).expect("建不了文件");
    let caller = Caller {
        uid: effective_uid(),
    };
    let (file, size) =
        open_callers_file(&system, &layout, &source, caller, u64::MAX).expect("应当打得开");
    let staged = copy_into_admin_dir(&system, &layout, file, size).expect("应当拷得进去");
    Fixture {
        staged,
        layout,
        system,
        _root: root,
    }
}

impl Fixture {
    fn inspect(&mut self) -> Result<Plan, Failure> {
        inspect(&self.system, &self.layout, &mut self.staged)
    }

    fn assert_fails(&mut self, expected: Outcome) {
        let failure = self.inspect().expect_err("应当被拒绝");
        assert_eq!(failure.outcome, expected, "{}", failure.reason);
        assert!(self.system.installs.borrow().is_empty());
    }
}

fn deb_fixture(installed: &str, fields: &str) -> Fixture {
    let fixture = fixture(FAKE_DEB);
    fixture.system.reply(DPKG_QUERY, EXIT_OK, installed);
    fixture.system.reply(DPKG_DEB, EXIT_OK, fields);
    fixture
}

fn rpm_fixture(installed: &str, fields: &str) -> Fixture {
    let fixture = fixture(FAKE_RPM);
    fixture.system.reply(RPM, EXIT_OK, installed);
    fixture.system.reply(RPM, EXIT_OK, fields);
    fixture
}

fn strs(items: &[&str]) -> Vec<OsString> {
    items.iter().map(OsString::from).collect()
}

#[test]
fn deb_passes_and_the_queries_are_exactly_these() {
    let mut fixture = deb_fixture(DEB_INSTALLED_1, DEB_FIELDS_2);
    fixture.system.reply(DPKG, EXIT_OK, "");
    let plan = fixture.inspect().expect("应当通过");
    assert_eq!(plan.kind, PkgKind::Deb);
    assert_eq!(plan.before, PkgId::Deb("0.4.5-1".to_owned()));
    assert_eq!(plan.candidate, PkgId::Deb("0.4.5-2".to_owned()));
    let package = fixture.staged.package().to_path_buf();
    assert_eq!(package, fixture.staged.dir().join("package.deb"));
    assert!(package.is_file());

    let mut dpkg_deb_args = vec![OsString::from("-f"), package.into_os_string()];
    dpkg_deb_args.extend(strs(&[
        "Package",
        "Version",
        "Architecture",
        "Installed-Size",
    ]));
    let expected = vec![
        (
            "/usr/bin/dpkg-query".to_owned(),
            strs(&["-W", "--showformat=${Status}\\t${Version}", "stabledge"]),
        ),
        ("/usr/bin/dpkg-deb".to_owned(), dpkg_deb_args),
        (
            "/usr/bin/dpkg".to_owned(),
            strs(&["--compare-versions", "0.4.5-2", "gt", "0.4.5-1"]),
        ),
    ];
    assert_eq!(*fixture.system.queries.borrow(), expected);
}

#[test]
fn rpm_passes_and_the_queries_are_exactly_these() {
    let mut fixture = rpm_fixture(RPM_INSTALLED_1, RPM_FIELDS_2);
    let plan = fixture.inspect().expect("应当通过");
    assert_eq!(plan.kind, PkgKind::Rpm);
    let package = fixture.staged.package().to_path_buf();
    assert_eq!(package, fixture.staged.dir().join("package.rpm"));

    let mut file_args = strs(&[
        "-qp",
        "--qf",
        "%{NAME}\\t%{EPOCHNUM}\\t%{VERSION}\\t%{RELEASE}\\t%{ARCH}\\t%{LONGSIZE}\\n",
    ]);
    file_args.push(package.into_os_string());
    let expected = vec![
        (
            "/usr/bin/rpm".to_owned(),
            strs(&["-q", "--qf", "%{VERSION}\\t%{RELEASE}\\n", "stabledge"]),
        ),
        ("/usr/bin/rpm".to_owned(), file_args),
    ];
    // rpm 上不调 dpkg。
    assert_eq!(*fixture.system.queries.borrow(), expected);
}

#[test]
fn signed_file_of_another_type_is_rejected_before_any_query() {
    let mut fixture = fixture(PAYLOAD);
    fixture.assert_fails(Outcome::BadPackage);
    assert!(fixture.system.queries.borrow().is_empty());
}

#[test]
fn missing_installer_is_rejected_before_any_query() {
    let mut deb = fixture(FAKE_DEB);
    deb.system.missing_programs.borrow_mut().push(APT_GET);
    deb.assert_fails(Outcome::BadSystemState);
    assert!(deb.system.queries.borrow().is_empty());

    // 有 rpm 没有 dnf（用 rpm-ostree 的系统）。
    let mut rpm = fixture(FAKE_RPM);
    rpm.system.missing_programs.borrow_mut().push(DNF);
    rpm.assert_fails(Outcome::BadSystemState);
    assert!(rpm.system.queries.borrow().is_empty());
}

#[test]
fn half_configured_deb_is_let_through_for_repair() {
    let mut fixture = deb_fixture("install ok half-configured\t0.4.5-1", DEB_FIELDS_2);
    fixture.system.reply(DPKG, EXIT_OK, "");
    let plan = fixture.inspect().expect("半配置的应当放过去");
    assert_eq!(plan.before, PkgId::Deb("0.4.5-1".to_owned()));
}

#[test]
fn other_deb_states_are_a_system_problem() {
    // 锁住不升的（`hold …`）不在这里：它单独报，见 flow_outcome_tests.rs 和 install_tests.rs。
    for installed in [
        "install ok unpacked\t0.4.5-1",
        "install ok half-installed\t0.4.5-1",
        "install reinstreq installed\t0.4.5-1",
        "deinstall ok config-files\t",
        "install ok installed 0.4.5-1",
        "",
    ] {
        let mut fixture = fixture(FAKE_DEB);
        fixture.system.reply(DPKG_QUERY, EXIT_OK, installed);
        fixture.assert_fails(Outcome::BadSystemState);
    }
}

#[test]
fn not_installed_or_unqueryable_is_a_system_problem() {
    let mut deb = fixture(FAKE_DEB);
    deb.system.reply(DPKG_QUERY, EXIT_FAILED, "");
    deb.assert_fails(Outcome::BadSystemState);

    let mut deb_timeout = fixture(FAKE_DEB);
    deb_timeout.system.reply_unavailable(DPKG_QUERY);
    deb_timeout.assert_fails(Outcome::BadSystemState);

    let mut rpm = fixture(FAKE_RPM);
    rpm.system
        .reply(RPM, EXIT_FAILED, "package stabledge is not installed\n");
    rpm.assert_fails(Outcome::BadSystemState);

    // 上次装到一半，查出两个版本。
    let mut rpm_twice = fixture(FAKE_RPM);
    rpm_twice.system.reply(RPM, EXIT_OK, "0.4.5\t1\n0.4.5\t2\n");
    rpm_twice.assert_fails(Outcome::BadSystemState);
}

#[test]
fn unreadable_package_fields_are_a_bad_package_but_a_dead_tool_is_not() {
    let mut refused = fixture(FAKE_DEB);
    refused.system.reply(DPKG_QUERY, EXIT_OK, DEB_INSTALLED_1);
    refused.system.reply(DPKG_DEB, EXIT_FAILED, "");
    refused.assert_fails(Outcome::BadPackage);

    let mut garbled = rpm_fixture(RPM_INSTALLED_1, "stabledge\t0\t0.4.5\n");
    garbled.assert_fails(Outcome::BadPackage);

    let mut dead = fixture(FAKE_DEB);
    dead.system.reply(DPKG_QUERY, EXIT_OK, DEB_INSTALLED_1);
    dead.system.reply_unavailable(DPKG_DEB);
    dead.assert_fails(Outcome::BadSystemState);
}

#[test]
fn wrong_name_arch_or_epoch_is_a_bad_package() {
    for fields in [
        "Package: stabledge-internal\nVersion: 0.4.5-2\nArchitecture: amd64\nInstalled-Size: 1\n",
        "Package: Stabledge\nVersion: 0.4.5-2\nArchitecture: amd64\nInstalled-Size: 1\n",
        "Package: stabledge\nVersion: 0.4.5-2\nArchitecture: arm64\nInstalled-Size: 1\n",
        "Package: stabledge\nVersion: 0.4.5-2\nArchitecture: all\nInstalled-Size: 1\n",
    ] {
        deb_fixture(DEB_INSTALLED_1, fields).assert_fails(Outcome::BadPackage);
    }
    for fields in [
        "other\t0\t0.4.5\t2\tx86_64\t1\n",
        "stabledge\t0\t0.4.5\t2\taarch64\t1\n",
        "stabledge\t0\t0.4.5\t2\tnoarch\t1\n",
        "stabledge\t1\t0.4.5\t2\tx86_64\t1\n",
        "stabledge\t(none)\t0.4.5\t2\tx86_64\t1\n",
        "stabledge\t\t0.4.5\t2\tx86_64\t1\n",
        "stabledge\t00\t0.4.5\t2\tx86_64\t1\n",
    ] {
        rpm_fixture(RPM_INSTALLED_1, fields).assert_fails(Outcome::BadPackage);
    }
}

#[test]
fn same_or_lower_version_is_not_newer() {
    deb_fixture("install ok installed\t0.4.5-2", DEB_FIELDS_2).assert_fails(Outcome::NotNewer);
    deb_fixture("install ok installed\t0.4.6-1", DEB_FIELDS_2).assert_fails(Outcome::NotNewer);
    // dnf 不拦降级，这里是唯一的闸。
    rpm_fixture("0.4.5\t2\n", RPM_FIELDS_2).assert_fails(Outcome::NotNewer);
    rpm_fixture("0.4.5\t3\n", RPM_FIELDS_2).assert_fails(Outcome::NotNewer);
    rpm_fixture("0.5.0\t1\n", RPM_FIELDS_2).assert_fails(Outcome::NotNewer);
}

#[test]
fn bad_version_formats_are_told_apart() {
    let no_revision =
        "Package: stabledge\nVersion: 0.4.6\nArchitecture: amd64\nInstalled-Size: 1\n";
    deb_fixture(DEB_INSTALLED_1, no_revision).assert_fails(Outcome::BadPackage);
    let with_epoch =
        "Package: stabledge\nVersion: 1:0.4.5-2\nArchitecture: amd64\nInstalled-Size: 1\n";
    deb_fixture(DEB_INSTALLED_1, with_epoch).assert_fails(Outcome::BadPackage);
    rpm_fixture(RPM_INSTALLED_1, "stabledge\t0\t0.4.5\t2.fc44\tx86_64\t1\n")
        .assert_fails(Outcome::BadPackage);
    // 已装的认不出是本机的问题。
    deb_fixture("install ok installed\t0.4.5~rc1-1", DEB_FIELDS_2)
        .assert_fails(Outcome::BadSystemState);
    rpm_fixture("0.4.5\t1.fc44\n", RPM_FIELDS_2).assert_fails(Outcome::BadSystemState);
}

#[test]
fn installed_deb_without_a_revision_counts_as_revision_zero() {
    let mut fixture = deb_fixture("install ok installed\t0.4.5", DEB_FIELDS_2);
    fixture.system.reply(DPKG, EXIT_OK, "");
    fixture.inspect().expect("没有修订号的已装版本当作修订 0");
}

#[test]
fn dpkg_must_agree_that_the_version_is_higher() {
    let mut disagrees = deb_fixture(DEB_INSTALLED_1, DEB_FIELDS_2);
    disagrees.system.reply(DPKG, EXIT_FAILED, "");
    disagrees.assert_fails(Outcome::BadPackage);

    let mut dead = deb_fixture(DEB_INSTALLED_1, DEB_FIELDS_2);
    dead.system.reply_unavailable(DPKG);
    dead.assert_fails(Outcome::BadSystemState);
}

#[test]
fn install_target_needs_room_for_the_installed_size_plus_the_margin() {
    let needed = INSTALLED_BYTES + DISK_MARGIN_BYTES;
    let mut tight = rpm_fixture(RPM_INSTALLED_1, RPM_FIELDS_2);
    tight.system.free.set(Some(needed - 1));
    tight.assert_fails(Outcome::NoSpace);

    let mut enough = rpm_fixture(RPM_INSTALLED_1, RPM_FIELDS_2);
    enough.system.free.set(Some(needed));
    enough.inspect().expect("正好够应当通过");

    let mut unknown = deb_fixture(DEB_INSTALLED_1, DEB_FIELDS_2);
    unknown.system.reply(DPKG, EXIT_OK, "");
    unknown.system.free.set(None);
    unknown.assert_fails(Outcome::BadSystemState);
}
