use super::*;
use std::cell::RefCell;

/// 记下被要求做了什么的假桌面。
struct FakeDesktop {
    current: Backup,
    calls: RefCell<Vec<String>>,
    restore_fails: bool,
}

impl FakeDesktop {
    fn new() -> Self {
        Self {
            current: Backup {
                wallpaper: r"C:\Users\me\Pictures\sea.jpg".to_owned(),
                background: 0x00_33_22_11,
            },
            calls: RefCell::new(Vec::new()),
            restore_fails: false,
        }
    }
}

impl Desktop for FakeDesktop {
    fn current(&self) -> Result<Backup, String> {
        self.calls.borrow_mut().push("current".to_owned());
        Ok(self.current.clone())
    }

    fn apply_solid(&self, rgb: [u8; 3]) -> Result<(), String> {
        self.calls.borrow_mut().push(format!("solid {rgb:?}"));
        Ok(())
    }

    fn restore(&self, backup: &Backup) -> Result<(), String> {
        self.calls
            .borrow_mut()
            .push(format!("restore {}", backup.wallpaper));
        if self.restore_fails {
            Err("busy".to_owned())
        } else {
            Ok(())
        }
    }
}

#[test]
fn solidify_backs_up_first_and_restore_puts_it_back() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(BACKUP_FILE);
    let desktop = FakeDesktop::new();
    solidify(&desktop, &path).unwrap();
    assert!(path.exists(), "换之前必须先落备份");
    restore(&desktop, &path);
    assert!(!path.exists(), "换回后备份要删掉");
    assert_eq!(
        *desktop.calls.borrow(),
        [
            "current".to_owned(),
            format!("solid {SOLID_RGB:?}"),
            r"restore C:\Users\me\Pictures\sea.jpg".to_owned(),
        ]
    );
}

#[test]
fn a_leftover_backup_is_never_overwritten_by_the_solid_desktop() {
    // 上次崩溃没换回：此刻桌面已是纯色，再备份一次就把原壁纸永远弄丢了。
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(BACKUP_FILE);
    let original = Backup {
        wallpaper: r"C:\old.jpg".to_owned(),
        background: 1,
    };
    std::fs::write(&path, serde_json::to_vec(&original).unwrap()).unwrap();
    let desktop = FakeDesktop::new();
    solidify(&desktop, &path).unwrap();
    assert!(!desktop.calls.borrow().contains(&"current".to_owned()));
    let kept: Backup = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(kept, original);
}

#[test]
fn a_failed_restore_keeps_the_backup_for_the_next_start() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(BACKUP_FILE);
    let mut desktop = FakeDesktop::new();
    solidify(&desktop, &path).unwrap();
    desktop.restore_fails = true;
    restore(&desktop, &path);
    assert!(path.exists());
}

#[test]
fn restore_without_a_backup_does_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let desktop = FakeDesktop::new();
    restore(&desktop, &dir.path().join(BACKUP_FILE));
    assert!(desktop.calls.borrow().is_empty());
}

/// 真机：换成纯色再换回，桌面要和原来一模一样。会让桌面闪一下，默认不跑。
#[test]
#[ignore]
fn real_desktop_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(BACKUP_FILE);
    let before = SystemDesktop.current().unwrap();
    solidify(&SystemDesktop, &path).unwrap();
    let solid = SystemDesktop.current().unwrap();
    assert_eq!(solid.wallpaper, "");
    assert_eq!(solid.background, 0x00_20_20_20);
    restore(&SystemDesktop, &path);
    assert_eq!(SystemDesktop.current().unwrap(), before);
    assert!(!path.exists());
}

#[test]
fn an_unreadable_backup_is_dropped() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(BACKUP_FILE);
    std::fs::write(&path, b"not json").unwrap();
    let desktop = FakeDesktop::new();
    restore(&desktop, &path);
    assert!(!path.exists());
    assert!(desktop.calls.borrow().is_empty());
}
