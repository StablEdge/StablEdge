//! 两项互斥的纯逻辑单测：内存实现，不读写真实注册表。

use std::cell::RefCell;
use std::io;
use std::path::Path;

use super::*;
use crate::autostart::logic::run_command_line;

const EXE: &str = r"C:\StablEdge\stabledge-host.exe";
const DISABLED: [u8; 1] = [0x03];

#[derive(Default)]
struct MemoryStore {
    run: RefCell<Option<String>>,
    approved: RefCell<Option<Vec<u8>>>,
    fail_write: bool,
}

impl MemoryStore {
    fn on() -> Self {
        Self {
            run: RefCell::new(Some(run_command_line(Path::new(EXE)))),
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
fn host_value_name_derives_from_product_name() {
    assert_eq!(TERMINAL_HOST_RUN_VALUE_SUFFIX, "TerminalHost");
    assert_eq!(
        terminal_host_run_value_name(),
        format!("{}TerminalHost", stabledge_storage_locator::DATA_DIR_NAME)
    );
    assert_eq!(Side::Gui.value_name(), RUN_VALUE_NAME);
    assert_ne!(Side::Gui.value_name(), Side::TerminalHost.value_name());
}

#[test]
fn sides_pair_up_and_name_their_scope() {
    assert_eq!(Side::Gui.other(), Side::TerminalHost);
    assert_eq!(Side::TerminalHost.other(), Side::Gui);
    assert_eq!(Side::Gui.scope(), "gui");
    assert_eq!(Side::TerminalHost.scope(), "host");
}

#[test]
fn enabling_turns_the_other_side_off_and_reports_it() {
    let own = MemoryStore::default();
    let other = MemoryStore::on();
    assert!(apply_exclusive(&own, &other, exe(), true).unwrap());
    assert!(is_enabled(&own).unwrap());
    assert!(other.run.borrow().is_none());
}

#[test]
fn enabling_when_other_is_off_reports_nothing() {
    let own = MemoryStore::default();
    let other = MemoryStore::default();
    assert!(!apply_exclusive(&own, &other, exe(), true).unwrap());
    assert!(is_enabled(&own).unwrap());
}

#[test]
fn other_disabled_in_task_manager_is_cleaned_up_silently() {
    let own = MemoryStore::default();
    let other = MemoryStore::on();
    *other.approved.borrow_mut() = Some(DISABLED.to_vec());
    assert!(!is_enabled(&other).unwrap());
    assert!(!apply_exclusive(&own, &other, exe(), true).unwrap());
    assert!(other.run.borrow().is_none());
    assert!(other.approved.borrow().is_none());
}

#[test]
fn disabling_only_touches_own_side() {
    let own = MemoryStore::on();
    let other = MemoryStore::on();
    assert!(!apply_exclusive(&own, &other, exe(), false).unwrap());
    assert!(!is_enabled(&own).unwrap());
    assert!(is_enabled(&other).unwrap());
}

#[test]
fn own_write_failure_leaves_the_other_side_alone() {
    let own = MemoryStore {
        fail_write: true,
        ..MemoryStore::default()
    };
    let other = MemoryStore::on();
    assert!(apply_exclusive(&own, &other, exe(), true).is_err());
    assert!(is_enabled(&other).unwrap());
}

#[test]
fn remove_is_idempotent() {
    let store = MemoryStore::on();
    remove(&store).unwrap();
    remove(&store).unwrap();
    assert!(!is_enabled(&store).unwrap());
}
