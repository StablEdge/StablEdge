//! 单测共用的东西：假的系统接口、用完即删的临时目录、测试用的路径布局、验签测试文件。
//!
//! 只在测试构建里编。假的系统接口不起任何进程：每条查询命令的回应由用例事先排好，
//! 「安装」只记下被调用的参数，所以可以断言它一次都没被调用。

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use crate::constants::{APT_GET, DNF, DPKG, DPKG_DEB, DPKG_QUERY, RPM};
use crate::identity::effective_uid;
use crate::sys::{make_private_dir, Layout, QueryOutput, System};

/// 打包会话做的那组验签文件（来历见 `tests/fixtures/README.md`）。
pub const PAYLOAD: &[u8] = include_bytes!("../tests/fixtures/payload.bin");
pub const PUBKEY_A: &str = include_str!("../tests/fixtures/pubkey-a.txt");
pub const PUBKEY_B: &str = include_str!("../tests/fixtures/pubkey-b.txt");
pub const PUBKEY_C: &str = include_str!("../tests/fixtures/pubkey-c.txt");
pub const SIG_A: &str = include_str!("../tests/fixtures/payload.sig-a-prehashed.txt");
pub const SIG_C_PREHASHED: &str = include_str!("../tests/fixtures/payload.sig-c-prehashed.txt");
pub const SIG_C_LEGACY: &str = include_str!("../tests/fixtures/payload.sig-c-legacy.txt");

/// 主流程用的两份假包（来历见 `tests/fixtures/flow/README.md`）：只有文件头是真的。
pub const FAKE_DEB: &[u8] = include_bytes!("../tests/fixtures/flow/fake-deb.bin");
pub const FAKE_DEB_PUBKEY: &str = include_str!("../tests/fixtures/flow/pubkey-deb.txt");
pub const FAKE_DEB_SIG: &str = include_str!("../tests/fixtures/flow/fake-deb.sig.txt");
pub const FAKE_RPM: &[u8] = include_bytes!("../tests/fixtures/flow/fake-rpm.bin");
pub const FAKE_RPM_PUBKEY: &str = include_str!("../tests/fixtures/flow/pubkey-rpm.txt");
pub const FAKE_RPM_SIG: &str = include_str!("../tests/fixtures/flow/fake-rpm.sig.txt");

/// 假系统默认报的空闲空间：足够大。
pub const PLENTY_OF_SPACE: u64 = 1 << 40;

/// 起真子进程的用例和「放开锁以后马上再取」的用例共用这一把，互相排开。
/// flock 记在打开的那份文件上：别的测试线程 fork 到 exec 之间，子进程手里也有这份描述符，
/// 锁要等它 exec 才真放开，这时再取会得到 Busy（11-27 staging 全量撞上过一次）。
/// 正式运行时辅助程序是单线程，取锁时不会同时起子进程，只有并行跑的单测会这样。
static CHILD_SPAWN_SERIAL: Mutex<()> = Mutex::new(());

/// 拿着返回值期间，别的拿这把的用例等着。前一个用例断言失败不连累后面的。
pub fn serial_with_child_spawns() -> MutexGuard<'static, ()> {
    CHILD_SPAWN_SERIAL
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// 用完即删的临时目录（700）。
#[derive(Debug)]
pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new() -> Self {
        let dir = make_private_dir(&std::env::temp_dir()).expect("建不了测试用的临时目录");
        Self(dir)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// 全部落在 `root` 下面的路径布局，「管理员」就是跑测试的用户。
pub fn layout_under(root: &Path) -> Layout {
    let admin_cache_dir = root.join("cache");
    Layout {
        admin_update_dir: admin_cache_dir.join("update"),
        admin_cache_dir,
        lock_file: root.join("helper.lock"),
        install_root_dir: root.to_path_buf(),
        admin_uid: effective_uid(),
    }
}

/// 记下来的一次安装调用。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallCall {
    pub program: String,
    pub args: Vec<OsString>,
    pub extra_env: Vec<(String, String)>,
}

/// 假的系统接口。
#[derive(Debug)]
pub struct FakeSystem {
    /// 每个程序排好的回应，按调用顺序取；`None` 表示起不来或超时。
    replies: RefCell<HashMap<&'static str, VecDeque<Option<QueryOutput>>>>,
    /// 被调用过的查询（程序，参数），按顺序。
    pub queries: RefCell<Vec<(String, Vec<OsString>)>>,
    /// 被调用过的安装。
    pub installs: RefCell<Vec<InstallCall>>,
    /// 「安装」返回什么。
    pub install_exit_ok: Cell<bool>,
    /// 「安装」往日志里写什么。
    pub install_output: RefCell<Vec<u8>>,
    /// 空闲空间。
    pub free: Cell<Option<u64>>,
    /// 不存在的程序。
    pub missing_programs: RefCell<Vec<&'static str>>,
    /// 前多少次看锁时报「被占着」。
    pub lock_held_for_checks: Cell<u64>,
    pub lock_checks: Cell<u64>,
    pub sleeps: Cell<u64>,
    pub scrubs: Cell<u64>,
    /// 文件访问的身份被换成过谁，按顺序（假的：只记下来，不真换）。
    pub file_identities: RefCell<Vec<u32>>,
    /// 第几次换身份（从 0 数）报「没换成」；`None` 是每次都成。
    pub file_identity_fails_at: Cell<Option<usize>>,
}

impl FakeSystem {
    pub fn new() -> Self {
        Self {
            replies: RefCell::new(HashMap::new()),
            queries: RefCell::new(Vec::new()),
            installs: RefCell::new(Vec::new()),
            install_exit_ok: Cell::new(true),
            install_output: RefCell::new(Vec::new()),
            free: Cell::new(Some(PLENTY_OF_SPACE)),
            missing_programs: RefCell::new(Vec::new()),
            lock_held_for_checks: Cell::new(0),
            lock_checks: Cell::new(0),
            sleeps: Cell::new(0),
            scrubs: Cell::new(0),
            file_identities: RefCell::new(Vec::new()),
            file_identity_fails_at: Cell::new(None),
        }
    }

    /// 给 `program` 的下一次查询排一个回应。
    pub fn reply(&self, program: &'static str, exit: i32, stdout: &str) {
        self.push(
            program,
            Some(QueryOutput {
                exit: Some(exit),
                stdout: stdout.as_bytes().to_vec(),
            }),
        );
    }

    /// `program` 的下一次查询起不来或超时。
    pub fn reply_unavailable(&self, program: &'static str) {
        self.push(program, None);
    }

    fn push(&self, program: &'static str, reply: Option<QueryOutput>) {
        self.replies
            .borrow_mut()
            .entry(program)
            .or_default()
            .push_back(reply);
    }

    /// 被调用过的查询里，有没有哪一条跑的是这个程序。
    pub fn queried(&self, program: &str) -> bool {
        self.queries
            .borrow()
            .iter()
            .any(|(name, _)| name == program)
    }
}

/// 确认用例里用到的程序名都是小程序真会调的那几个（写错名字时早点发现）。
fn known_program(program: &str) -> bool {
    [APT_GET, DNF, DPKG, DPKG_DEB, DPKG_QUERY, RPM].contains(&program)
}

impl System for FakeSystem {
    fn scrub_environment(&self) {
        self.scrubs.set(self.scrubs.get() + 1);
    }

    fn query(&self, program: &str, args: &[OsString], _scratch: &Path) -> Option<QueryOutput> {
        assert!(known_program(program), "不认识的程序：{program}");
        self.queries
            .borrow_mut()
            .push((program.to_owned(), args.to_vec()));
        self.replies
            .borrow_mut()
            .get_mut(program)
            .and_then(VecDeque::pop_front)
            .unwrap_or_else(|| panic!("用例没有给 {program} 的这一次查询排回应"))
    }

    fn install(
        &self,
        program: &str,
        args: &[OsString],
        extra_env: &[(&str, &str)],
        log: &Path,
    ) -> bool {
        self.installs.borrow_mut().push(InstallCall {
            program: program.to_owned(),
            args: args.to_vec(),
            extra_env: extra_env
                .iter()
                .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
                .collect(),
        });
        std::fs::write(log, self.install_output.borrow().as_slice()).expect("写不了假的安装日志");
        self.install_exit_ok.get()
    }

    fn free_bytes(&self, _dir: &Path) -> Option<u64> {
        self.free.get()
    }

    fn lock_is_held(&self, _lock: &Path) -> bool {
        let seen = self.lock_checks.get();
        self.lock_checks.set(seen + 1);
        seen < self.lock_held_for_checks.get()
    }

    fn program_exists(&self, program: &str) -> bool {
        assert!(known_program(program), "不认识的程序：{program}");
        !self.missing_programs.borrow().contains(&program)
    }

    fn set_file_identity(&self, uid: u32) -> bool {
        let mut seen = self.file_identities.borrow_mut();
        let succeeded = self.file_identity_fails_at.get() != Some(seen.len());
        seen.push(uid);
        succeeded
    }

    fn sleep(&self, _duration: Duration) {
        self.sleeps.set(self.sleeps.get() + 1);
    }
}
