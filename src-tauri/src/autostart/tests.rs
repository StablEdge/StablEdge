//! 开机启动纯逻辑单测：全部走内存 [`MemoryStore`]，不读写真实注册表。

use std::cell::RefCell;
use std::io;
use std::path::Path;

use super::constants::{AUTOSTART_ARG, RUN_VALUE_NAME};
use super::logic::{
    apply, is_autostart_launch, is_disabled_by_user, query, run_command_line, same_command_line,
    AutostartStore,
};

const EXE: &str = r"C:\Program Files\StablEdge\StablEdge.exe";
const OLD_EXE: &str = r"D:\Apps\StablEdge\StablEdge.exe";
const DISABLED: [u8; 12] = [
    0x03, 0, 0, 0, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x01,
];
const ENABLED: [u8; 12] = [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

#[derive(Default)]
struct MemoryStore {
    run: RefCell<Option<String>>,
    approved: RefCell<Option<Vec<u8>>>,
    fail_write: bool,
    writes: RefCell<usize>,
}

impl MemoryStore {
    fn with(run: Option<&str>, approved: Option<&[u8]>) -> Self {
        Self {
            run: RefCell::new(run.map(str::to_owned)),
            approved: RefCell::new(approved.map(<[u8]>::to_vec)),
            ..Self::default()
        }
    }
}

impl AutostartStore for MemoryStore {
    fn read_run(&self) -> io::Result<Option<String>> {
        Ok(self.run.borrow().clone())
    }
    fn write_run(&self, data: &str) -> io::Result<()> {
        if self.fail_write {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "denied"));
        }
        *self.writes.borrow_mut() += 1;
        *self.run.borrow_mut() = Some(data.to_owned());
        Ok(())
    }
    fn delete_run(&self) -> io::Result<()> {
        *self.run.borrow_mut() = None;
        Ok(())
    }
    fn read_approved(&self) -> io::Result<Option<Vec<u8>>> {
        Ok(self.approved.borrow().clone())
    }
    fn delete_approved(&self) -> io::Result<()> {
        *self.approved.borrow_mut() = None;
        Ok(())
    }
}

fn exe() -> &'static Path {
    Path::new(EXE)
}

#[test]
fn contract_constants_match_installer() {
    #[cfg(not(feature = "me"))]
    assert_eq!(RUN_VALUE_NAME, "StablEdge");
    // 个人版的值名等于 `tauri.me.conf.json` 的 productName，NSIS 卸载模板按 ${PRODUCTNAME} 删。
    #[cfg(feature = "me")]
    assert_eq!(RUN_VALUE_NAME, "StablEdge Me");
    assert_eq!(AUTOSTART_ARG, "--autostart");
}

#[test]
fn command_line_quotes_path_and_appends_flag() {
    assert_eq!(
        run_command_line(exe()),
        "\"C:\\Program Files\\StablEdge\\StablEdge.exe\" --autostart"
    );
}

#[test]
fn startup_approved_odd_first_byte_means_disabled() {
    assert!(is_disabled_by_user(Some(&DISABLED)));
    assert!(is_disabled_by_user(Some(&[0x01])));
    assert!(!is_disabled_by_user(Some(&ENABLED)));
    assert!(!is_disabled_by_user(Some(&[0x06])));
    assert!(!is_disabled_by_user(Some(&[])));
    assert!(!is_disabled_by_user(None));
}

#[test]
fn command_line_comparison_ignores_case_and_separators() {
    let expected = run_command_line(exe());
    assert!(same_command_line(
        "\"c:/program files/stabledge/STABLEDGE.exe\" --autostart ",
        &expected
    ));
    assert!(!same_command_line(
        &run_command_line(Path::new(OLD_EXE)),
        &expected
    ));
}

#[test]
fn query_off_when_run_value_missing() {
    let store = MemoryStore::with(None, None);
    assert!(!query(&store, exe(), true).unwrap());
    assert_eq!(*store.writes.borrow(), 0);
}

#[test]
fn query_on_when_run_matches() {
    let store = MemoryStore::with(Some(&run_command_line(exe())), Some(&ENABLED));
    assert!(query(&store, exe(), true).unwrap());
    assert_eq!(*store.writes.borrow(), 0);
}

#[test]
fn query_off_when_disabled_in_task_manager() {
    let store = MemoryStore::with(Some(&run_command_line(exe())), Some(&DISABLED));
    assert!(!query(&store, exe(), true).unwrap());
}

#[test]
fn query_corrects_stale_path_and_reports_on() {
    let store = MemoryStore::with(Some(&run_command_line(Path::new(OLD_EXE))), None);
    assert!(query(&store, exe(), true).unwrap());
    assert_eq!(
        store.run.borrow().as_deref(),
        Some(run_command_line(exe()).as_str())
    );
}

#[test]
fn query_skips_correction_when_disabled_by_caller() {
    let stale = run_command_line(Path::new(OLD_EXE));
    let store = MemoryStore::with(Some(&stale), None);
    assert!(query(&store, exe(), false).unwrap());
    assert_eq!(store.run.borrow().as_deref(), Some(stale.as_str()));
}

#[test]
fn query_still_on_when_correction_fails() {
    let store = MemoryStore {
        fail_write: true,
        ..MemoryStore::with(Some(&run_command_line(Path::new(OLD_EXE))), None)
    };
    assert!(query(&store, exe(), true).unwrap());
}

#[test]
fn enable_writes_run_and_clears_disabled_marker() {
    let store = MemoryStore::with(None, Some(&DISABLED));
    apply(&store, exe(), true).unwrap();
    assert_eq!(
        store.run.borrow().as_deref(),
        Some(run_command_line(exe()).as_str())
    );
    assert!(store.approved.borrow().is_none());
    assert!(query(&store, exe(), true).unwrap());
}

#[test]
fn enable_keeps_enabled_marker() {
    let store = MemoryStore::with(None, Some(&ENABLED));
    apply(&store, exe(), true).unwrap();
    assert_eq!(store.approved.borrow().as_deref(), Some(&ENABLED[..]));
}

#[test]
fn enable_propagates_write_failure() {
    let store = MemoryStore {
        fail_write: true,
        ..MemoryStore::default()
    };
    assert!(apply(&store, exe(), true).is_err());
}

#[test]
fn disable_removes_run_and_marker() {
    let store = MemoryStore::with(Some(&run_command_line(exe())), Some(&DISABLED));
    apply(&store, exe(), false).unwrap();
    assert!(store.run.borrow().is_none());
    assert!(store.approved.borrow().is_none());
    assert!(!query(&store, exe(), true).unwrap());
}

#[test]
fn autostart_flag_detected_only_after_program_path() {
    let args = |items: &[&str]| items.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert!(is_autostart_launch(&args(&[EXE, "--autostart"])));
    assert!(!is_autostart_launch(&args(&[EXE])));
    assert!(!is_autostart_launch(&args(&["--autostart"])));
    assert!(!is_autostart_launch(&args(&[EXE, "--autostart=1"])));
}
