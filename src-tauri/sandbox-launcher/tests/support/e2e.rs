//! 端到端测试（tests/run_e2e.rs、run_e2e_isolation.rs、run_e2e_shm.rs、run_e2e_kill.rs、
//! run_e2e_net.rs、run_e2e_net_listen.rs、run_e2e_mask.rs）的公共工具：被测二进制、公共规则、进程观察、读 `probe` 报告。

use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output};
use std::thread;
use std::time::{Duration, Instant};

use super::{TempDir, NET_DENY};

/// 被测二进制路径的环境变量名。
pub const E2E_BIN_ENV: &str = "STABLEDGE_SBX_E2E_BIN";
pub const BWRAP: &str = "/usr/bin/bwrap";
pub const SLEEP: &str = "/usr/bin/sleep";

/// 被测二进制：必须是已被 AppArmor 放行创建 user namespace 的那份。
/// 不用 CARGO_BIN_EXE_*：cargo 编出的路径没有被放行，测了也只会看到 bwrap 报错。
pub fn e2e_bin() -> PathBuf {
    let Some(value) = std::env::var_os(E2E_BIN_ENV).filter(|v| !v.is_empty()) else {
        panic!(
            "端到端测试需要设置环境变量 {E2E_BIN_ENV}，值是已被 AppArmor 放行创建 user namespace \
             的 stabledge-sandbox 的绝对路径。运行方式：\
             {E2E_BIN_ENV}=<路径> cargo test --test run_e2e -- --ignored"
        );
    };
    let path = PathBuf::from(value);
    assert!(
        path.is_absolute(),
        "{E2E_BIN_ENV} 必须是绝对路径：{}",
        path.display()
    );
    assert!(
        path.is_file(),
        "{E2E_BIN_ENV} 指向的文件不存在：{}",
        path.display()
    );
    path
}

/// 运行 `<bin> probe`，取报告里一个键的值。
pub fn probe_value(bin: &Path, key: &str) -> String {
    let out = Command::new(bin)
        .arg("probe")
        .output()
        .expect("启动被测 stabledge-sandbox 失败");
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let prefix = format!("{key}=");
    text.lines()
        .find_map(|line| line.strip_prefix(prefix.as_str()))
        .unwrap_or_else(|| panic!("probe 报告里没有 {key}：\n{text}"))
        .to_string()
}

/// 版本号（如 `0.9.0`、`0.11.0-2+b1`）是否不低于 `major.minor`。测试里单独算一遍，
/// 不调用被测代码里的同类函数，这样两边算错的方式不会一样。
pub fn version_at_least(version: &str, major: u32, minor: u32) -> bool {
    let mut parts = version.split('.').map(|part| {
        let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
        digits
            .parse::<u32>()
            .unwrap_or_else(|_| panic!("看不懂版本号 {version}"))
    });
    let got = (
        parts.next().expect("版本号应有主版本"),
        parts.next().expect("版本号应有次版本"),
    );
    got >= (major, minor)
}

/// 公共规则：系统目录只读 / 可执行，/etc 只读，断网。工作目录的 --rw / --cwd
/// 由 `E2eEnv` 加。
pub fn e2e_rules() -> Vec<OsString> {
    e2e_rules_net(NET_DENY)
}

/// 同 `e2e_rules`，`--net` 的值由调用方给。
pub fn e2e_rules_net(net: &str) -> Vec<OsString> {
    let mut rules: Vec<OsString> = vec!["--rx".into(), "/usr".into()];
    for dir in ["/bin", "/lib", "/lib64"] {
        if Path::new(dir).exists() {
            rules.push("--rx".into());
            rules.push(dir.into());
        }
    }
    for item in ["--ro", "/etc", "--net", net] {
        rules.push(item.into());
    }
    rules
}

/// 一个测试用的临时目录，里面的 `work` 子目录同时作为 `--rw` 和 `--cwd`。
pub struct E2eEnv {
    tmp: TempDir,
    work: PathBuf,
}

impl E2eEnv {
    pub fn new(tag: &str) -> Self {
        let tmp = TempDir::new(tag);
        let work = tmp.subdir("work");
        E2eEnv { tmp, work }
    }

    pub fn tmp(&self) -> &TempDir {
        &self.tmp
    }

    pub fn work(&self) -> &Path {
        &self.work
    }

    /// 拼 `<被测二进制> run <公共规则> --rw <work> --cwd <work> <extra> -- <program> <args>`。
    pub fn command<I, S>(&self, extra: I, program: impl AsRef<OsStr>, args: &[&str]) -> Command
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.command_net(NET_DENY, extra, program, args)
    }

    /// 同 `command`，`--net` 的值由调用方给。
    pub fn command_net<I, S>(
        &self,
        net: &str,
        extra: I,
        program: impl AsRef<OsStr>,
        args: &[&str],
    ) -> Command
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let mut cmd = Command::new(e2e_bin());
        cmd.arg("run")
            .args(e2e_rules_net(net))
            .arg("--rw")
            .arg(&self.work)
            .arg("--cwd")
            .arg(&self.work)
            .args(extra)
            .arg("--")
            .arg(program)
            .args(args);
        cmd
    }

    pub fn run<I, S>(&self, extra: I, program: impl AsRef<OsStr>, args: &[&str]) -> Output
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.command(extra, program, args)
            .output()
            .expect("启动被测 stabledge-sandbox 失败")
    }
}

/// 子进程守卫：离开作用域（包括断言失败）时结束并回收子进程。
pub struct KillOnDrop(pub Child);

impl Drop for KillOnDrop {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// 从 /proc/<pid>/stat 取 (状态, 父进程号)。comm 字段里可能有空格和括号，
/// 所以从最后一个 ')' 之后开始解析。
fn parse_stat(stat: &str) -> Option<(char, i32)> {
    let rest = &stat[stat.rfind(')')? + 1..];
    let mut fields = rest.split_whitespace();
    let state = fields.next()?.chars().next()?;
    let ppid = fields.next()?.parse().ok()?;
    Some((state, ppid))
}

/// 进程是否还在运行。不存在或已成僵尸都算结束：父进程被杀后，孤儿由谁回收、
/// 多快回收取决于宿主环境，不是被测对象的行为。
pub fn process_alive(pid: i32) -> bool {
    match fs::read_to_string(format!("/proc/{pid}/stat")) {
        Ok(stat) => parse_stat(&stat).is_some_and(|(state, _)| state != 'Z' && state != 'X'),
        Err(_) => false,
    }
}

/// 列出 `root` 的全部后代进程。扫描整个 /proc 按父进程号建树，不依赖
/// /proc/<pid>/task/<tid>/children（要求内核开 CONFIG_PROC_CHILDREN）。
pub fn descendants(root: i32) -> Vec<i32> {
    let mut parent_of = Vec::new();
    if let Ok(entries) = fs::read_dir("/proc") {
        for entry in entries.flatten() {
            let Some(pid) = entry
                .file_name()
                .to_str()
                .and_then(|s| s.parse::<i32>().ok())
            else {
                continue;
            };
            if let Ok(stat) = fs::read_to_string(format!("/proc/{pid}/stat")) {
                if let Some((_, ppid)) = parse_stat(&stat) {
                    parent_of.push((pid, ppid));
                }
            }
        }
    }
    let mut seen = vec![root];
    let mut i = 0;
    while i < seen.len() {
        let parent = seen[i];
        for &(pid, ppid) in &parent_of {
            if ppid == parent && !seen.contains(&pid) {
                seen.push(pid);
            }
        }
        i += 1;
    }
    seen.remove(0);
    seen
}

/// 进程的 argv[0]。
pub fn argv0(pid: i32) -> Option<String> {
    let raw = fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    let first = raw.split(|b| *b == 0).next()?;
    Some(String::from_utf8_lossy(first).into_owned())
}

/// 在 `timeout` 内每 50 毫秒检查一次条件，满足返回 true。
pub fn wait_until(timeout: Duration, mut cond: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if cond() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(50));
    }
}

/// 尽力 SIGKILL 一组还活着的进程（测试失败时清理残留用）。
pub fn kill_all(pids: &[i32]) {
    for &pid in pids {
        if process_alive(pid) {
            // SAFETY: kill 只发信号，不涉及内存；pid 是本测试刚观察到的进程。
            unsafe {
                libc::kill(pid, libc::SIGKILL);
            }
        }
    }
}
