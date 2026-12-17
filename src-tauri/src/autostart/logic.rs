//! 开机启动项的纯逻辑：命令行拼装、StartupApproved 禁用判定、路径纠正。
//!
//! 注册表访问经 [`AutostartStore`] 抽象，单测用内存实现，**绝不触碰真实的
//! `Run\StablEdge` 值**。

use std::io;
use std::path::Path;

use super::constants::{APPROVED_DISABLED_BIT, AUTOSTART_ARG};

/// 开机启动项的存取后端（Windows 为 HKCU 注册表）。
///
/// 约定：值不存在时 `read_*` 返回 `Ok(None)`，`delete_*` 返回 `Ok(())`（幂等）。
pub trait AutostartStore {
    /// 读 `Run` 下同名值（REG_SZ）。
    fn read_run(&self) -> io::Result<Option<String>>;
    /// 写 `Run` 下同名值（REG_SZ）。
    fn write_run(&self, data: &str) -> io::Result<()>;
    /// 删 `Run` 下同名值。
    fn delete_run(&self) -> io::Result<()>;
    /// 读 `StartupApproved\Run` 下同名值（REG_BINARY）。
    fn read_approved(&self) -> io::Result<Option<Vec<u8>>>;
    /// 删 `StartupApproved\Run` 下同名值，恢复为「未标记 = 启用」。
    fn delete_approved(&self) -> io::Result<()>;
}

/// 拼装写入 `Run` 的数据：`"<exe 绝对路径>" --autostart`。
///
/// 路径一律加双引号（含空格的 `Program Files` 不加引号会被系统按空格截断）。
pub fn run_command_line(exe: &Path) -> String {
    format!("\"{}\" {AUTOSTART_ARG}", exe.display())
}

/// StartupApproved 值首字节为奇数即「用户在任务管理器里禁用了」。
/// 值不存在或为空视为未禁用。
pub fn is_disabled_by_user(approved: Option<&[u8]>) -> bool {
    approved
        .and_then(|bytes| bytes.first())
        .is_some_and(|first| first & APPROVED_DISABLED_BIT != 0)
}

/// 比较两条 Run 数据是否等价：Windows 路径大小写不敏感、分隔符可混用，
/// 两端空白不计。
pub fn same_command_line(actual: &str, expected: &str) -> bool {
    normalize(actual) == normalize(expected)
}

fn normalize(value: &str) -> String {
    value.trim().replace('/', "\\").to_lowercase()
}

/// 读取「是否开启」：
/// - `Run` 无同名值 → 关闭；
/// - StartupApproved 标记禁用 → 关闭（写了 Run 也不会生效）；
/// - 数据与当前 exe 不一致（用户移动了安装目录）→ 视为开启；`correct_stale` 为真时
///   尽力改写为当前路径。改写失败只记日志，不影响返回值：下次读取会再次尝试。
pub fn query(store: &dyn AutostartStore, exe: &Path, correct_stale: bool) -> io::Result<bool> {
    let Some(current) = store.read_run()? else {
        return Ok(false);
    };
    if is_disabled_by_user(store.read_approved()?.as_deref()) {
        return Ok(false);
    }
    let expected = run_command_line(exe);
    if correct_stale && !same_command_line(&current, &expected) {
        if let Err(error) = store.write_run(&expected) {
            tracing::warn!(%error, "autostart: failed to correct stale Run entry");
        } else {
            tracing::info!("autostart: corrected Run entry to current executable");
        }
    }
    Ok(true)
}

/// 设置开机启动：
/// - 开启：写 `Run`；若 StartupApproved 有禁用标记则删掉，否则系统仍不会拉起；
/// - 关闭：删 `Run`，同时清掉 StartupApproved 残留，避免以后安装器重新写入
///   Run 时被旧的禁用标记挡住。
pub fn apply(store: &dyn AutostartStore, exe: &Path, enabled: bool) -> io::Result<()> {
    if enabled {
        store.write_run(&run_command_line(exe))?;
        if is_disabled_by_user(store.read_approved()?.as_deref()) {
            store.delete_approved()?;
        }
        return Ok(());
    }
    store.delete_run()?;
    store.delete_approved()
}

/// 进程 argv 是否带 [`AUTOSTART_ARG`]（argv[0] 为程序路径，不参与判断）。
pub fn is_autostart_launch(argv: &[String]) -> bool {
    argv.iter().skip(1).any(|arg| arg == AUTOSTART_ARG)
}
