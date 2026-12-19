use super::*;

/// 描述符用完（`EMFILE`）：不是文件系统的事。
#[cfg(target_os = "linux")]
const EMFILE: i32 = 24;

/// 和文件系统支不支持加锁无关的错误，取两种：资源不够一类的、读写出错一类的。
fn other_errors() -> [io::Error; 2] {
    [
        io::ErrorKind::OutOfMemory.into(),
        io::Error::other("lock failed"),
    ]
}

#[test]
fn a_lock_that_was_taken_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    let lock = DirLock::try_exclusive(dir.path());
    assert!(settle("call", lock).unwrap().is_some());
}

/// 文件系统加不了锁：照常执行，只是没有锁。
#[test]
fn an_unsupported_filesystem_runs_without_the_lock() {
    let unsupported = io::Error::from(io::ErrorKind::Unsupported);
    assert!(is_unsupported(&unsupported));
    assert!(settle("call", Err(unsupported)).unwrap().is_none());
}

/// Linux 上三个错误码都按「加不了锁」算，包括标准库没有归类的 `ENOLCK`。
#[cfg(target_os = "linux")]
#[test]
fn linux_errnos_for_a_filesystem_without_locks_are_recognised() {
    for errno in UNSUPPORTED_ERRNOS {
        let error = io::Error::from_raw_os_error(errno);
        assert!(is_unsupported(&error), "{errno}");
        assert!(settle("base", Err(error)).unwrap().is_none(), "{errno}");
    }
    let out_of_descriptors = io::Error::from_raw_os_error(EMFILE);
    assert!(!is_unsupported(&out_of_descriptors));
    assert!(settle("call", Err(out_of_descriptors)).is_err());
}

/// 其他错误一律让这次调用失败，错误原样带出去。
#[test]
fn any_other_lock_error_fails_the_call() {
    for error in other_errors() {
        let kind = error.kind();
        assert!(!is_unsupported(&error), "{kind:?}");
        assert_eq!(settle("call", Err(error)).unwrap_err().kind(), kind);
    }
}

/// 刚建的目录被别人锁着：不该发生（清理的一方要先拿基目录的独占锁），发生了就不执行。
#[test]
fn a_new_dir_locked_by_someone_else_fails_the_call() {
    let error = settle("call", Ok(None)).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
}
