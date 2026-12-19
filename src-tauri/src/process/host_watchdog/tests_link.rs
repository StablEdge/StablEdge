//! 登记写不进去时怎么算：只有看门进程那一端确实关了，才算连接断了。

use std::io::{self, ErrorKind, Write};

use super::client::{write_once, SendOutcome};

/// 内存紧张时写套接字会报的两个错误号（Linux）。
const ENOMEM: i32 = 12;
const ENOBUFS: i32 = 105;
const MESSAGE: &[u8] = b"4242 987654\n";
const PARTIAL_WRITE: usize = 3;

/// 每次写入按排好的结果依次返回。
struct ScriptedWriter(Vec<io::Result<usize>>);

impl Write for ScriptedWriter {
    fn write(&mut self, _: &[u8]) -> io::Result<usize> {
        self.0.remove(0)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn outcome_of(result: io::Result<usize>) -> SendOutcome {
    let mut torn = false;
    write_once(&mut ScriptedWriter(vec![result]), MESSAGE, &mut torn)
}

#[test]
fn closed_peer_breaks_the_link() {
    for kind in [
        ErrorKind::BrokenPipe,
        ErrorKind::ConnectionReset,
        ErrorKind::NotConnected,
    ] {
        let outcome = outcome_of(Err(kind.into()));
        assert!(matches!(outcome, SendOutcome::Broken(_)), "{kind:?}");
    }
}

/// 宿主和看门进程都还在，只是这一次没写进去：连接要留着。连接一丢，看门进程会当成宿主
/// 没了，把登记过的进程全部结束。
#[test]
fn memory_pressure_does_not_break_the_link() {
    for errno in [ENOMEM, ENOBUFS] {
        let outcome = outcome_of(Err(io::Error::from_raw_os_error(errno)));
        assert!(matches!(outcome, SendOutcome::Skipped(_)), "errno {errno}");
    }
}

#[test]
fn other_write_errors_do_not_break_the_link() {
    for kind in [
        ErrorKind::WouldBlock,
        ErrorKind::PermissionDenied,
        ErrorKind::TimedOut,
        ErrorKind::Other,
    ] {
        let outcome = outcome_of(Err(kind.into()));
        assert!(matches!(outcome, SendOutcome::Skipped(_)), "{kind:?}");
    }
}

#[test]
fn interrupted_write_is_tried_again() {
    let mut torn = false;
    let script = vec![Err(ErrorKind::Interrupted.into()), Ok(MESSAGE.len())];
    let mut writer = ScriptedWriter(script);
    let outcome = write_once(&mut writer, MESSAGE, &mut torn);
    assert!(matches!(outcome, SendOutcome::Sent));
    assert!(writer.0.is_empty(), "两次写入都应当用掉");
    assert!(!torn);
}

/// 只写进去一半：这一条算没送到，并记下「残行」，下一条要先补换行。
#[test]
fn partial_write_is_skipped_and_marks_the_line_torn() {
    let mut torn = false;
    let mut writer = ScriptedWriter(vec![Ok(PARTIAL_WRITE)]);
    let outcome = write_once(&mut writer, MESSAGE, &mut torn);
    assert!(matches!(outcome, SendOutcome::Skipped(_)));
    assert!(torn);
}
