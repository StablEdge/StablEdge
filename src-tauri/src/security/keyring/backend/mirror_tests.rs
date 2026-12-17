//! 钥匙串和凭据文件互相接：两边都换成内存里的条目，只测接法。

use std::any::Any;
use std::sync::{Arc, Mutex};

use keyring::credential::{Credential, CredentialApi};
use keyring::Error;

use super::{merge_deletes, Mirrored, Primary};

/// 内存里的一个条目；`broken` 时读写删都报平台错误（模拟目录权限不对）。
#[derive(Clone, Default)]
struct Slot {
    value: Arc<Mutex<Option<Vec<u8>>>>,
    broken: bool,
}

impl Slot {
    fn with(secret: &[u8]) -> Self {
        let slot = Self::default();
        *slot.value.lock().unwrap() = Some(secret.to_vec());
        slot
    }

    fn broken() -> Self {
        Self {
            broken: true,
            ..Self::default()
        }
    }

    fn get(&self) -> Option<Vec<u8>> {
        self.value.lock().unwrap().clone()
    }

    fn fail(&self) -> keyring::Result<()> {
        if self.broken {
            Err(Error::PlatformFailure("broken".into()))
        } else {
            Ok(())
        }
    }
}

impl CredentialApi for Slot {
    fn set_secret(&self, secret: &[u8]) -> keyring::Result<()> {
        self.fail()?;
        *self.value.lock().unwrap() = Some(secret.to_vec());
        Ok(())
    }

    fn get_secret(&self) -> keyring::Result<Vec<u8>> {
        self.fail()?;
        self.get().ok_or(Error::NoEntry)
    }

    fn delete_credential(&self) -> keyring::Result<()> {
        self.fail()?;
        self.value
            .lock()
            .unwrap()
            .take()
            .map(|_| ())
            .ok_or(Error::NoEntry)
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}

fn usable() -> bool {
    true
}

fn unusable() -> bool {
    false
}

fn pair(primary: Primary, file: &Slot, system: &Slot, keyring: fn() -> bool) -> Mirrored {
    let file: Box<Credential> = Box::new(file.clone());
    let system: Box<Credential> = Box::new(system.clone());
    Mirrored::new(primary, file, system, keyring)
}

#[test]
fn keyring_side_takes_over_a_session_saved_to_file_without_a_new_login() {
    let (file, system) = (Slot::with(b"from-ssh"), Slot::default());
    let entry = pair(Primary::System, &file, &system, unusable);
    assert_eq!(entry.get_secret().unwrap(), b"from-ssh");
    assert_eq!(
        system.get().as_deref(),
        Some(&b"from-ssh"[..]),
        "copied into the keyring"
    );
    assert_eq!(
        file.get().as_deref(),
        Some(&b"from-ssh"[..]),
        "file copy kept for the next SSH"
    );
}

#[test]
fn keyring_side_prefers_the_newer_file_copy_after_a_token_rotation() {
    let (file, system) = (Slot::with(b"rotated"), Slot::with(b"stale"));
    let entry = pair(Primary::System, &file, &system, unusable);
    assert_eq!(entry.get_secret().unwrap(), b"rotated");
    assert_eq!(system.get().as_deref(), Some(&b"rotated"[..]));
}

#[test]
fn keyring_side_without_a_file_copy_reads_and_writes_only_the_keyring() {
    let (file, system) = (Slot::default(), Slot::with(b"k"));
    let entry = pair(Primary::System, &file, &system, unusable);
    assert_eq!(entry.get_secret().unwrap(), b"k");
    entry.set_secret(b"k2").unwrap();
    assert_eq!(system.get().as_deref(), Some(&b"k2"[..]));
    assert_eq!(file.get(), None, "no plaintext copy is created");
}

#[test]
fn keyring_side_keeps_an_existing_file_copy_in_step() {
    let (file, system) = (Slot::with(b"old"), Slot::with(b"old"));
    let entry = pair(Primary::System, &file, &system, unusable);
    entry.set_secret(b"new").unwrap();
    assert_eq!(system.get().as_deref(), Some(&b"new"[..]));
    assert_eq!(file.get().as_deref(), Some(&b"new"[..]));
}

#[test]
fn keyring_side_ignores_an_unreadable_credentials_dir() {
    let (file, system) = (Slot::broken(), Slot::with(b"k"));
    let entry = pair(Primary::System, &file, &system, unusable);
    assert_eq!(entry.get_secret().unwrap(), b"k");
    entry.set_secret(b"k2").unwrap();
    assert_eq!(system.get().as_deref(), Some(&b"k2"[..]));
}

#[test]
fn file_side_takes_over_a_keyring_session_when_the_keyring_is_open() {
    let (file, system) = (Slot::default(), Slot::with(b"from-desktop"));
    let entry = pair(Primary::File, &file, &system, usable);
    assert_eq!(entry.get_secret().unwrap(), b"from-desktop");
    assert_eq!(file.get().as_deref(), Some(&b"from-desktop"[..]));
}

#[test]
fn file_side_does_not_touch_a_keyring_that_cannot_be_used() {
    let (file, system) = (Slot::default(), Slot::with(b"locked-away"));
    let entry = pair(Primary::File, &file, &system, unusable);
    assert!(matches!(entry.get_secret(), Err(Error::NoEntry)));
    entry.set_secret(b"f").unwrap();
    assert_eq!(file.get().as_deref(), Some(&b"f"[..]));
    assert_eq!(
        system.get().as_deref(),
        Some(&b"locked-away"[..]),
        "writes stay in the file"
    );
}

#[test]
fn file_side_reads_its_own_copy_first() {
    let (file, system) = (Slot::with(b"f"), Slot::with(b"k"));
    let entry = pair(Primary::File, &file, &system, usable);
    assert_eq!(entry.get_secret().unwrap(), b"f");
}

#[test]
fn logout_removes_both_copies_so_nothing_comes_back() {
    for primary in [Primary::System, Primary::File] {
        let (file, system) = (Slot::with(b"f"), Slot::with(b"k"));
        let entry = pair(primary, &file, &system, usable);
        entry.delete_credential().unwrap();
        assert_eq!((file.get(), system.get()), (None, None), "{primary:?}");
        assert!(matches!(entry.delete_credential(), Err(Error::NoEntry)));
    }
}

#[test]
fn logout_on_the_keyring_side_reports_a_file_copy_it_could_not_remove() {
    let (file, system) = (Slot::broken(), Slot::with(b"k"));
    let entry = pair(Primary::System, &file, &system, unusable);
    assert!(matches!(
        entry.delete_credential(),
        Err(Error::PlatformFailure(_))
    ));
}

#[test]
fn delete_results_merge_by_the_worst_outcome() {
    let gone = || Some(Err(Error::NoEntry));
    let failed = || Some(Err(Error::PlatformFailure("x".into())));
    assert!(merge_deletes([Some(Ok(())), gone()]).is_ok());
    assert!(merge_deletes([gone(), Some(Ok(()))]).is_ok());
    assert!(merge_deletes([Some(Ok(())), None]).is_ok());
    assert!(matches!(merge_deletes([gone(), None]), Err(Error::NoEntry)));
    assert!(matches!(
        merge_deletes([gone(), gone()]),
        Err(Error::NoEntry)
    ));
    assert!(matches!(
        merge_deletes([Some(Ok(())), failed()]),
        Err(Error::PlatformFailure(_))
    ));
}
