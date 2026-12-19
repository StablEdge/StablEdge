//! 「不隔离网络时不给监听」两个测试文件（inner_net_listen.rs、run_e2e_net_listen.rs）共用的脚本。
//! 脚本经命令行参数传给 python，注释只用 ASCII：不依赖测试机的区域设置。

/// Landlock 从这一代起管得住 TCP 的 bind 和 connect（内核 6.7）。
pub const LANDLOCK_ABI_WITH_NET: u32 = 4;

/// 不 bind 直接 listen（内核会自动分一个临时端口），和先 bind 再 listen 的抽象 Unix socket：
/// 都必须正好是 EPERM。参数：抽象 socket 的名字。
pub const LISTEN_MUST_BE_EPERM: &str = r#"
import errno, socket, sys
def refused(sock, what):
    try:
        sock.listen(1)
    except OSError as e:
        if e.errno != errno.EPERM:
            sys.exit('%s: listen failed with %r, want EPERM' % (what, e))
        return
    sys.exit('%s: listen should be denied, got %r' % (what, sock.getsockname()))
refused(socket.socket(socket.AF_INET, socket.SOCK_STREAM), 'unbound tcp')
u = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
u.bind('\0' + sys.argv[1])
refused(u, 'unix')
"#;

/// TCP bind 回环上由内核挑的端口，结果必须正好是参数给的那个（`OK` 或 errno 的名字）；UDP 的
/// bind 不归 Landlock 管，哪种情况下都应成功。
pub const TCP_BIND: &str = "\
import errno, socket, sys
want = sys.argv[1]
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
try:
    s.bind(('127.0.0.1', 0))
    got = 'OK'
except OSError as e:
    got = errno.errorcode.get(e.errno, str(e.errno))
if got != want:
    sys.exit('tcp bind: want %s, got %s' % (want, got))
u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
u.bind(('127.0.0.1', 0))
";

/// 抽象 Unix socket 上 bind 再 listen。参数：抽象 socket 的名字。
pub const UNIX_LISTEN: &str = r#"
import socket, sys
u = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
u.bind('\0' + sys.argv[1])
u.listen(1)
"#;

/// 抽象 socket 的名字：带进程号和用途，避免和同机其他测试冲突。
pub fn abstract_name(tag: &str) -> String {
    format!("stabledge-sbx-listen-{tag}-{}", std::process::id())
}

/// 这一代 Landlock 下 `--net host` 的 TCP bind 应得到什么。第 4 代之前的内核管不了：照实钉住，
/// 那时只剩 seccomp 拒 listen 这一道。
pub fn tcp_bind_outcome(landlock_abi: &str) -> &'static str {
    let abi: u32 = landlock_abi.parse().expect("landlock_abi 应是数字");
    if abi >= LANDLOCK_ABI_WITH_NET {
        "EACCES"
    } else {
        eprintln!("Landlock 第 {abi} 代管不了 TCP bind，只剩 seccomp 拒 listen 这一道");
        "OK"
    }
}
