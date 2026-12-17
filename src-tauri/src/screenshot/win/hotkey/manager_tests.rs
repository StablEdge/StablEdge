//! [`super::HotkeyManager`] 的单测：全部走假后端，不碰系统快捷键。

use std::collections::{BTreeMap, HashSet};

use super::*;
use crate::screenshot::win::hotkey::accelerator::parse;

const ACCOUNT: &str = "user-a";
const OTHER_ACCOUNT: &str = "user-b";

/// 假后端：记下当前在册的 id → 组合键与调用顺序；`taken` 里的键按被占用处理。
#[derive(Default)]
struct FakeBackend {
    registered: BTreeMap<i32, Accelerator>,
    taken: HashSet<Accelerator>,
    fail_all: bool,
    log: Vec<String>,
}

impl HotkeyBackend for FakeBackend {
    fn register(&mut self, id: i32, chord: Accelerator) -> Result<(), RegisterError> {
        self.log.push(format!(
            "register {id} {}",
            accelerator::format(Some(chord))
        ));
        if self.fail_all {
            return Err(RegisterError::Failed("boom".into()));
        }
        if self.taken.contains(&chord) || self.registered.values().any(|c| *c == chord) {
            return Err(RegisterError::Conflict);
        }
        self.registered.insert(id, chord);
        Ok(())
    }

    fn unregister(&mut self, id: i32) {
        self.log.push(format!("unregister {id}"));
        self.registered.remove(&id);
    }
}

fn chord(hotkey: &str) -> Accelerator {
    parse(hotkey).unwrap().unwrap()
}

fn manager() -> HotkeyManager<FakeBackend> {
    HotkeyManager::new(FakeBackend::default())
}

fn registered(manager: &HotkeyManager<FakeBackend>) -> Vec<Accelerator> {
    manager.backend().registered.values().copied().collect()
}

#[test]
fn apply_registers_and_repeated_apply_is_a_no_op() {
    let mut m = manager();
    assert!(m.apply(ACCOUNT, "Alt+A"));
    assert_eq!(m.state(), HotkeyState::Registered);
    assert_eq!(registered(&m), vec![chord("Alt+A")]);
    let calls = m.backend().log.len();
    assert!(!m.apply(ACCOUNT, "Alt+A"));
    assert_eq!(m.backend().log.len(), calls);
}

#[test]
fn switching_account_re_registers_with_that_accounts_key() {
    let mut m = manager();
    m.apply(ACCOUNT, "Alt+A");
    assert!(m.apply(OTHER_ACCOUNT, "Ctrl+Shift+X"));
    assert_eq!(registered(&m), vec![chord("Ctrl+Shift+X")]);
    assert_eq!(m.hotkey(), "Ctrl+Shift+X");
}

#[test]
fn conflict_and_failure_are_reported_and_retried_on_next_apply() {
    let mut m = manager();
    m.backend.taken.insert(chord("Alt+A"));
    m.apply(ACCOUNT, "Alt+A");
    assert_eq!(m.state(), HotkeyState::Conflict);
    assert!(registered(&m).is_empty());
    // 占用的程序退出后，同一账号再 apply 一次就能注册上。
    m.backend.taken.clear();
    assert!(m.apply(ACCOUNT, "Alt+A"));
    assert_eq!(m.state(), HotkeyState::Registered);

    let mut failing = manager();
    failing.backend.fail_all = true;
    failing.apply(ACCOUNT, "Alt+A");
    assert_eq!(failing.state(), HotkeyState::Failed);
}

#[test]
fn empty_and_corrupted_values() {
    let mut m = manager();
    m.apply(ACCOUNT, "");
    assert_eq!(m.state(), HotkeyState::Disabled);
    m.apply(ACCOUNT, "Shift+A");
    assert_eq!(m.state(), HotkeyState::Invalid);
    assert!(registered(&m).is_empty());
}

#[test]
fn change_registers_new_key_before_releasing_old_one() {
    let mut m = manager();
    m.apply(ACCOUNT, "Alt+A");
    m.prepare("ctrl+alt+s").unwrap();
    // 落库之前新旧两个键都在册：落库失败还能退回旧键。
    assert_eq!(registered(&m), vec![chord("Alt+A"), chord("Ctrl+Alt+S")]);
    assert_eq!(m.hotkey(), "Alt+A");
    m.commit();
    assert_eq!(registered(&m), vec![chord("Ctrl+Alt+S")]);
    assert_eq!(m.hotkey(), "Ctrl+Alt+S");
    assert_eq!(m.state(), HotkeyState::Registered);
    let log = &m.backend().log;
    let register_new = log
        .iter()
        .position(|l| l == "register 2 Ctrl+Alt+S")
        .unwrap();
    let unregister_old = log.iter().position(|l| l == "unregister 1").unwrap();
    assert!(register_new < unregister_old);
    // 再改一次换回第一个 id。
    m.prepare("Alt+B").unwrap();
    m.commit();
    assert!(m.is_live(1));
    assert!(!m.is_live(2));
}

#[test]
fn conflicting_change_keeps_the_old_key() {
    let mut m = manager();
    m.apply(ACCOUNT, "Alt+A");
    m.backend.taken.insert(chord("Alt+Q"));
    assert_eq!(m.prepare("Alt+Q"), Err(RegisterError::Conflict));
    m.commit();
    assert_eq!(registered(&m), vec![chord("Alt+A")]);
    assert_eq!(m.hotkey(), "Alt+A");
    assert_eq!(m.state(), HotkeyState::Registered);
    assert_eq!(m.prepare("Shift+Q"), Err(RegisterError::Invalid));
}

#[test]
fn rollback_after_failed_persist_releases_only_the_new_key() {
    let mut m = manager();
    m.apply(ACCOUNT, "Alt+A");
    m.prepare("Alt+W").unwrap();
    m.rollback();
    assert_eq!(registered(&m), vec![chord("Alt+A")]);
    assert_eq!(m.hotkey(), "Alt+A");
    // rollback 之后 commit 不再生效。
    m.commit();
    assert_eq!(m.hotkey(), "Alt+A");
}

#[test]
fn same_key_and_disable_need_no_new_registration() {
    let mut m = manager();
    m.apply(ACCOUNT, "Alt+A");
    let calls = m.backend().log.len();
    m.prepare("alt+a").unwrap();
    m.commit();
    assert_eq!(m.backend().log.len(), calls);
    assert_eq!(m.state(), HotkeyState::Registered);
    m.prepare("").unwrap();
    m.commit();
    assert!(registered(&m).is_empty());
    assert_eq!(m.state(), HotkeyState::Disabled);
    assert_eq!(m.hotkey(), "");
}

#[test]
fn suspend_releases_and_resume_re_registers() {
    let mut m = manager();
    m.apply(ACCOUNT, "Alt+A");
    let generation = m.suspend();
    assert!(registered(&m).is_empty());
    assert_eq!(m.state(), HotkeyState::Suspended);
    // 暂停期间同一账号再 apply 不会把键注册回去。
    assert!(!m.apply(ACCOUNT, "Alt+A"));
    assert!(registered(&m).is_empty());
    assert!(m.resume(Some(generation)));
    assert_eq!(registered(&m), vec![chord("Alt+A")]);
    assert_eq!(m.state(), HotkeyState::Registered);
    assert!(!m.resume(None));
}

#[test]
fn stale_auto_resume_is_ignored() {
    let mut m = manager();
    m.apply(ACCOUNT, "Alt+A");
    let first = m.suspend();
    let second = m.suspend();
    assert_ne!(first, second);
    assert!(!m.resume(Some(first)));
    assert_eq!(m.state(), HotkeyState::Suspended);
    assert!(m.resume(Some(second)));
    assert_eq!(m.state(), HotkeyState::Registered);
}

#[test]
fn change_while_suspended_only_probes_then_registers_on_resume() {
    let mut m = manager();
    m.apply(ACCOUNT, "Alt+A");
    m.suspend();
    m.backend.taken.insert(chord("Alt+Z"));
    assert_eq!(m.prepare("Alt+Z"), Err(RegisterError::Conflict));
    m.prepare("Ctrl+F2").unwrap();
    assert!(registered(&m).is_empty());
    m.commit();
    assert_eq!(m.hotkey(), "Ctrl+F2");
    assert_eq!(m.state(), HotkeyState::Suspended);
    assert!(m.resume(None));
    assert_eq!(registered(&m), vec![chord("Ctrl+F2")]);
}

#[test]
fn clear_on_sign_out() {
    let mut m = manager();
    m.apply(ACCOUNT, "Alt+A");
    assert!(m.clear());
    assert!(registered(&m).is_empty());
    assert_eq!(m.state(), HotkeyState::Disabled);
    assert!(!m.clear());
    // 重新登录同一账号会再注册。
    assert!(m.apply(ACCOUNT, "Alt+A"));
    assert_eq!(m.state(), HotkeyState::Registered);
}
