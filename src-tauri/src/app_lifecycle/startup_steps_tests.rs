//! 启动步骤表的用例。单实例插件在单测里起不来，这里用两种方式守住「会话标记与 profile 迁移只在
//! 走 setup 的进程里发生」：
//! - 用临时目录跑步骤表：日志、panic hook 这类进程级步骤只记录不执行；会话标记照
//!   `begin_session` 的真实落盘逻辑、profile 预处理照真实函数，写进临时 logs / config 目录；
//! - 扫 `boot()` 与 `setup_app` 的源码，确认生产入口确实按这两张表接线。

use super::*;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tempfile::tempdir;

use crate::crash::exit_constants::{EXIT_HISTORY_FILE, SESSION_MARKER_FILE};

/// 测试执行器：落盘步骤只写进注入的临时目录，进程级步骤（日志、panic hook）只记下来。
struct TempExecutor {
    logs_dir: PathBuf,
    config_dir: PathBuf,
    ran: Vec<StartupStep>,
}

impl TempExecutor {
    fn new(root: &Path) -> Self {
        Self {
            logs_dir: root.join("logs"),
            config_dir: root.join("config"),
            ran: Vec::new(),
        }
    }

    fn run(&mut self, steps: &[StartupStep]) {
        run_steps(steps, |step| {
            self.ran.push(step);
            match step {
                StartupStep::BeginSession => crate::crash::begin_session_files_in(&self.logs_dir),
                StartupStep::PrepareBrowserProfiles => prepare_browser_profiles(&self.config_dir),
                _ => {}
            }
        });
    }
}

/// 目录下全部文件的相对路径与内容。
fn snapshot(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<PathBuf, Vec<u8>>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(root, &path, out);
            } else {
                let bytes = std::fs::read(&path).expect("read snapshot file");
                out.insert(path.strip_prefix(root).unwrap().to_path_buf(), bytes);
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, &mut out);
    out
}

#[test]
fn boot_steps_are_process_wide_only() {
    // 日志最先；panic hook 紧随其后，早于 Builder；受控 panic 只验证 hook。
    // 不含会话标记与 profile 迁移：第二实例也会把这张表跑完。
    assert_eq!(
        BOOT_STEPS,
        &[
            StartupStep::InitHostLogging,
            StartupStep::InstallPanicHook,
            StartupStep::DevPanic,
            StartupStep::AnnounceStart,
        ]
    );
}

#[test]
fn setup_prelude_begins_session_before_browser_profiles() {
    assert_eq!(
        SETUP_PRELUDE_STEPS,
        &[
            StartupStep::BeginSession,
            StartupStep::PrepareBrowserProfiles
        ]
    );
    let root = tempdir().expect("tempdir");
    let mut first = TempExecutor::new(root.path());
    first.run(SETUP_PRELUDE_STEPS);
    assert_eq!(first.ran, SETUP_PRELUDE_STEPS);
    assert!(first.logs_dir.join(SESSION_MARKER_FILE).is_file());
    assert!(first.logs_dir.join(EXIT_HISTORY_FILE).is_file());
    // 冷启动检测在注入的 config 目录里落了标记，说明 profile 预处理真的跑到了。
    assert!(!snapshot(&first.config_dir).is_empty());
}

#[test]
fn second_instance_boot_leaves_first_instance_files_untouched() {
    let root = tempdir().expect("tempdir");
    let mut first = TempExecutor::new(root.path());
    first.run(SETUP_PRELUDE_STEPS);
    let before = snapshot(root.path());
    assert!(!before.is_empty());

    // 第二实例：同一数据根，只跑得完 boot()，随后被单实例插件拒掉。
    let mut second = TempExecutor::new(root.path());
    second.run(BOOT_STEPS);
    assert_eq!(second.ran, BOOT_STEPS);
    assert!(!second.ran.contains(&StartupStep::PrepareBrowserProfiles));
    assert_eq!(snapshot(root.path()), before);

    // 对照：旧布局下第二实例在 boot 里开会话，会改写第一实例的标记和历史。
    let mut old_layout = TempExecutor::new(root.path());
    old_layout.run(&[StartupStep::BeginSession]);
    assert_ne!(snapshot(root.path()), before);
}

/// 源码里第一处出现 `needle` 的位置。
fn position(src: &str, needle: &str) -> usize {
    src.find(needle)
        .unwrap_or_else(|| panic!("source must contain `{needle}`"))
}

#[test]
fn boot_and_setup_are_wired_to_step_tables() {
    let lifecycle = include_str!("mod.rs");
    let boot_start = position(lifecycle, "pub(crate) fn boot()");
    let boot_body =
        &lifecycle[boot_start..boot_start + position(&lifecycle[boot_start..], "\n}\n")];
    assert!(boot_body.contains("startup_steps::run_boot();"));
    for forbidden in [
        "begin_session",
        "prepare_browser_profiles",
        "run_setup_prelude",
    ] {
        assert!(
            !boot_body.contains(forbidden),
            "boot() must not call `{forbidden}`"
        );
    }

    let setup = include_str!("setup.rs");
    let prelude = position(setup, "startup_steps::run_setup_prelude();");
    assert!(prelude > position(setup, "pub(crate) fn setup_app("));
    for later in [
        "plugin::window::install(",
        "resource_check::verify_critical_resources(",
        "AppState::initialize(",
    ] {
        assert!(
            prelude < position(setup, later),
            "setup prelude must precede `{later}`"
        );
    }

    let attach = position(setup, "host::gui::attach_at_startup(");
    assert!(
        prelude < attach,
        "host attach must follow the setup prelude"
    );
    assert!(
        attach < position(setup, "sandbox::register_startup_dirs_from_host("),
        "host attach must precede sandbox startup dir registration"
    );
}
