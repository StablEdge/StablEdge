//! 整条流程，前半：第 0～5 步。第 6 步以后和四种结局在 flow_outcome_tests.rs，共用这里的
//! [`World`]。
//!
//! 每一个会失败的步骤各有一条用例，并且都断言「安装一次都没被调用、没有留下临时目录」。
//!
//! 不需要管理员身份：`euid` 是用例传进去的（冒充 root），「管理员」和「发起人」都是跑测试的
//! 用户，路径都在临时目录里，包管理器是假的。两份假包只有文件头是真的。

use std::path::PathBuf;

use super::*;
use crate::constants::{
    DPKG, DPKG_DEB, DPKG_QUERY, MAX_PACKAGE_BYTES, OPT_PACKAGE, OPT_SIGNATURE, ROOT_UID,
    SUBCOMMAND_INSTALL,
};
use crate::identity::effective_uid;
use crate::test_support::{
    layout_under, FakeSystem, TempDir, FAKE_DEB, FAKE_DEB_PUBKEY, FAKE_DEB_SIG, FAKE_RPM,
    FAKE_RPM_SIG,
};

pub(super) const EXIT_OK: i32 = 0;
const NOT_ROOT: u32 = 1000;
pub(super) const DEB_V1: &str = "install ok installed\t0.4.5-1";
pub(super) const DEB_V2: &str = "install ok installed\t0.4.5-2";
pub(super) const DEB_FIELDS_V2: &str =
    "Package: stabledge\nVersion: 0.4.5-2\nArchitecture: amd64\nInstalled-Size: 1024\n";
/// 被改的那个字节的位置（文件头之后）和改法。
const TAMPERED_INDEX: usize = 100;
const TAMPER_MASK: u8 = 0x01;
/// 第 4 步打开安装包时换两回文件访问的身份（换成发起人、换回管理员）：这是它们的序号。
const FILE_IDENTITY_SWITCHES: [usize; 2] = [0, 1];

/// 一次调用的全部环境。`root` 放在最后，最后丢。
pub(super) struct World {
    pub(super) layout: Layout,
    pub(super) system: FakeSystem,
    pub(super) package: PathBuf,
    root: TempDir,
}

impl World {
    pub(super) fn new(content: &[u8]) -> Self {
        let root = TempDir::new();
        let package = root.path().join("StablEdge-update.bin");
        std::fs::write(&package, content).expect("建不了文件");
        Self {
            layout: layout_under(root.path()),
            system: FakeSystem::new(),
            package,
            root,
        }
    }

    pub(super) fn request(&self, signature: &str, pubkey: &'static str) -> Request<'static> {
        Request {
            euid: ROOT_UID,
            pkexec_uid: Some(OsString::from(effective_uid().to_string())),
            raw_args: vec![
                OsString::from(SUBCOMMAND_INSTALL),
                OsString::from(OPT_PACKAGE),
                self.package.clone().into_os_string(),
                OsString::from(OPT_SIGNATURE),
                OsString::from(signature),
            ],
            pubkey: Some(pubkey),
            max_package_bytes: MAX_PACKAGE_BYTES,
        }
    }

    pub(super) fn deb_request(&self) -> Request<'static> {
        self.request(FAKE_DEB_SIG, FAKE_DEB_PUBKEY)
    }

    /// 排好「核对 deb」那三次查询的回应：已装 0.4.5-1，包是 0.4.5-2，dpkg 同意更高。
    pub(super) fn script_deb_checks(&self) {
        self.system.reply(DPKG_QUERY, EXIT_OK, DEB_V1);
        self.system.reply(DPKG_DEB, EXIT_OK, DEB_FIELDS_V2);
        self.system.reply(DPKG, EXIT_OK, "");
    }

    pub(super) fn run(&self, request: Request<'_>) -> Report {
        run(request, &self.layout, &self.system)
    }

    /// 跑一次并断言：结果是 `expected`，安装零调用，没有留下临时目录。
    pub(super) fn assert_refused(&self, request: Request<'_>, expected: Outcome) {
        let report = self.run(request);
        assert_eq!(report.outcome, expected, "{:?}", report.reason);
        assert!(report.detail.is_empty());
        assert!(self.system.installs.borrow().is_empty(), "不该调用安装");
        self.assert_no_leftovers();
    }

    pub(super) fn assert_no_leftovers(&self) {
        if let Ok(entries) = std::fs::read_dir(&self.layout.admin_update_dir) {
            assert_eq!(entries.count(), 0, "临时目录没清掉");
        }
    }

    /// 第 0 步就被拒的：环境没清、锁文件和管理员目录都没建、没有任何查询。
    fn assert_untouched(&self) {
        assert_eq!(self.system.scrubs.get(), 0);
        assert!(!self.layout.lock_file.exists());
        assert!(!self.layout.admin_cache_dir.exists());
        assert!(self.system.queries.borrow().is_empty());
    }
}

// ---- 第 0 步 ----

#[test]
fn step0_not_root_is_refused_before_anything_is_touched() {
    let world = World::new(FAKE_DEB);
    let mut request = world.deb_request();
    request.euid = NOT_ROOT;
    world.assert_refused(request, Outcome::BadRequest);
    world.assert_untouched();
}

#[test]
fn step0_missing_pkexec_uid_is_refused() {
    let world = World::new(FAKE_DEB);
    let mut request = world.deb_request();
    request.pkexec_uid = None;
    world.assert_refused(request, Outcome::BadRequest);
    world.assert_untouched();
}

#[test]
fn step0_bad_arguments_are_refused() {
    let world = World::new(FAKE_DEB);
    let mut request = world.deb_request();
    request.raw_args.push(OsString::from("--allow-downgrades"));
    world.assert_refused(request, Outcome::BadRequest);
    world.assert_untouched();
}

#[test]
fn step0_build_without_a_public_key_refuses_everything() {
    let world = World::new(FAKE_DEB);
    let mut request = world.deb_request();
    request.pubkey = None;
    world.assert_refused(request, Outcome::BadSystemState);
    world.assert_untouched();
}

// ---- 第 2、3 步 ----

#[test]
fn step2_second_instance_is_refused_while_the_first_holds_the_lock() {
    let world = World::new(FAKE_DEB);
    let first = take_run_lock(&world.layout.lock_file).expect("应当取得到");
    world.assert_refused(world.deb_request(), Outcome::AlreadyRunning);
    assert_eq!(world.system.scrubs.get(), 1);
    assert!(!world.layout.admin_cache_dir.exists());
    drop(first);
}

#[test]
fn step2_unusable_lock_file_is_a_system_problem() {
    let mut world = World::new(FAKE_DEB);
    world.layout.lock_file = world.root.path().join("missing").join("helper.lock");
    world.assert_refused(world.deb_request(), Outcome::BadSystemState);
    assert!(!world.layout.admin_cache_dir.exists());
}

#[test]
fn step3_admin_dir_owned_by_someone_else_is_refused() {
    let mut world = World::new(FAKE_DEB);
    world.layout.admin_uid = effective_uid().wrapping_add(1);
    world.assert_refused(world.deb_request(), Outcome::BadSystemState);
}

// ---- 第 4 步 ----

#[test]
fn step4_missing_or_foreign_or_oversized_file_is_refused() {
    let missing = World::new(FAKE_DEB);
    std::fs::remove_file(&missing.package).expect("删不了文件");
    missing.assert_refused(missing.deb_request(), Outcome::BadRequest);

    let foreign = World::new(FAKE_DEB);
    let mut request = foreign.deb_request();
    request.pkexec_uid = Some(OsString::from(effective_uid().wrapping_add(1).to_string()));
    foreign.assert_refused(request, Outcome::BadRequest);

    let oversized = World::new(FAKE_DEB);
    let mut request = oversized.deb_request();
    request.max_package_bytes = FAKE_DEB.len() as u64 - 1;
    oversized.assert_refused(request, Outcome::BadRequest);
}

#[test]
fn step4_symlink_to_a_good_file_is_refused() {
    let world = World::new(FAKE_DEB);
    let link = world.root.path().join("link.bin");
    std::os::unix::fs::symlink(&world.package, &link).expect("建不了符号链接");
    let mut request = world.deb_request();
    if let Some(path) = request.raw_args.get_mut(2) {
        *path = link.into_os_string();
    }
    world.assert_refused(request, Outcome::BadRequest);
}

#[test]
fn step4_failing_to_switch_file_identity_is_a_system_problem() {
    for failing_switch in FILE_IDENTITY_SWITCHES {
        let world = World::new(FAKE_DEB);
        world
            .system
            .file_identity_fails_at
            .set(Some(failing_switch));
        world.assert_refused(world.deb_request(), Outcome::BadSystemState);
        assert!(world.system.queries.borrow().is_empty());
    }
}

#[test]
fn step4_switches_file_identity_twice_and_no_later_step_touches_it() {
    // 签名用的是另一把密钥：第 4 步过了，第 5 步被拒。
    let world = World::new(FAKE_RPM);
    let request = world.request(FAKE_RPM_SIG, FAKE_DEB_PUBKEY);
    world.assert_refused(request, Outcome::UnknownKey);
    // 这里发起人和「管理员」是同一个用户；先后次序在 staging_tests.rs 里用两个不同的 uid 测。
    assert_eq!(
        *world.system.file_identities.borrow(),
        vec![effective_uid(), world.layout.admin_uid]
    );
}

#[test]
fn step4_no_room_for_the_copy_is_no_space() {
    let world = World::new(FAKE_DEB);
    world.system.free.set(Some(0));
    world.assert_refused(world.deb_request(), Outcome::NoSpace);
}

// ---- 第 5 步：验签不过时，没有任何外部程序碰过这份文件 ----

#[test]
fn step5_tampered_file_is_a_bad_signature_and_nothing_was_queried() {
    let mut tampered = FAKE_DEB.to_vec();
    let byte = tampered.get_mut(TAMPERED_INDEX).expect("假包应当够长");
    *byte ^= TAMPER_MASK;
    let world = World::new(&tampered);
    world.assert_refused(world.deb_request(), Outcome::BadSignature);
    assert!(world.system.queries.borrow().is_empty());
}

#[test]
fn step5_signature_from_another_key_is_unknown_key_and_nothing_was_queried() {
    let world = World::new(FAKE_RPM);
    let request = world.request(FAKE_RPM_SIG, FAKE_DEB_PUBKEY);
    world.assert_refused(request, Outcome::UnknownKey);
    assert!(world.system.queries.borrow().is_empty());
}
