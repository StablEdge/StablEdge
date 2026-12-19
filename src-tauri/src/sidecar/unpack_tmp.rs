//! Linux 上 sidecar、渠道连接器启动前给它们指定解包位置；Windows、macOS 上什么都不做。
//!
//! 这两个辅助进程是 PyInstaller 单文件包，引导程序按 `TMPDIR` 找解包位置，没设时落到 `/tmp`，会被
//! 系统定期清 `/tmp` 删掉正在用的文件。所以宿主每次启动前建一个解包目录
//! （`security/skill_script/call_temp/unpack.rs`），经 `TMPDIR` 交给子进程，子进程和它同组的进程都
//! 没了以后再删。
//!
//! `TMPDIR` 只给引导程序用，不能传下去：Agent 终端、Skill 脚本、MCP 服务这些由辅助进程再起的进程，
//! 看到的应当还是用户原来的值。所以原值（或「原来没设」）经 [`ENV_TMPDIR_RESTORE`] 带过去，Python
//! 入口第一件事恢复 `TMPDIR`、删掉这个变量（`python/connector_app/onefile_tmpdir.py`，两边的名字和取值
//! 要对上）。
//!
//! 建不成时（取不到本机应用目录、建不出来或写不了、挂载带 `noexec`）只记一条警告，不设 `TMPDIR`，
//! 子进程照旧解包到系统临时目录：无论如何不能因为这里起不来。

use std::ffi::{OsStr, OsString};
use std::path::Path;

/// 引导程序找解包位置先看的变量。
const ENV_TMPDIR: &str = "TMPDIR";
/// 宿主把 `TMPDIR` 的原值经它带给子进程。
const ENV_TMPDIR_RESTORE: &str = "STABLEDGE_TMPDIR_RESTORE";
/// 原来没设 `TMPDIR`。
const RESTORE_UNSET: &str = "unset";
/// 原来设了：前缀后面原样跟着原值（可以是空串）。
const RESTORE_SET_PREFIX: &str = "set:";
/// 启动时清残留的后台线程名。
#[cfg(target_os = "linux")]
const SWEEP_THREAD_NAME: &str = "unpack-tmp-sweep";

/// [`ENV_TMPDIR_RESTORE`] 的取值。下面两个只有 Linux 的正式路径用，别的平台只在单元测试里出现。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn restore_value(original: Option<&OsStr>) -> OsString {
    match original {
        None => OsString::from(RESTORE_UNSET),
        Some(value) => {
            let mut relayed = OsString::from(RESTORE_SET_PREFIX);
            relayed.push(value);
            relayed
        }
    }
}

/// 让子进程解包到 `run_dir`，原来的 `TMPDIR` 经 [`ENV_TMPDIR_RESTORE`] 带过去。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn apply_env(cmd: &mut tokio::process::Command, run_dir: &Path, original: Option<&OsStr>) {
    cmd.env(ENV_TMPDIR, run_dir);
    cmd.env(ENV_TMPDIR_RESTORE, restore_value(original));
}

/// 一次启动的解包目录（没建成时是空的）。丢弃时删；要等子进程和它同组的进程都没了再丢。
#[derive(Debug, Default)]
pub(crate) struct UnpackDir {
    #[cfg(target_os = "linux")]
    held: Option<crate::security::skill_script::UnpackTemp>,
}

impl UnpackDir {
    pub(crate) fn none() -> Self {
        Self::default()
    }

    /// 在阻塞线程里删掉并等它删完（一百多兆、几百个文件）。
    pub(crate) async fn release(self) {
        #[cfg(target_os = "linux")]
        if let Some(held) = self.held {
            let removed = tokio::task::spawn_blocking(move || drop(held)).await;
            if removed.is_err() {
                tracing::warn!("an unpack directory was not removed on the blocking pool");
            }
        }
    }

    /// 在阻塞线程里删掉，不等：调用方手里拿着锁，不该让别人等删目录。子进程要已经没了。
    pub(crate) fn release_in_background(self) {
        #[cfg(target_os = "linux")]
        if let Some(held) = self.held {
            drop(crate::runtime::spawn_blocking(move || drop(held)));
        }
    }
}

/// 收掉还没回收的子进程，等它和它同组的进程都没了再删解包目录；不等，调用方手里拿着锁。
///
/// Linux 上按进程组结束（`kill_adopted`）；别的平台和以前一样只是丢弃 `Child`，由 `kill_on_drop` 结束。
pub(crate) fn reclaim_in_background(child: Option<tokio::process::Child>, unpack: UnpackDir) {
    #[cfg(target_os = "linux")]
    crate::runtime::spawn_background(async move {
        if let Some(mut child) = child {
            let _ = crate::process::host_job::kill_adopted(&mut child).await;
        }
        unpack.release().await;
    });
    #[cfg(not(target_os = "linux"))]
    drop((child, unpack));
}

/// 启动 `kind`（只进日志）之前调，子进程继承宿主的环境（sidecar）。调用方把返回值声明在子进程
/// 前面：提前返回时后声明的先丢，先杀进程再删目录。
pub(crate) async fn prepare_inherited(
    cmd: &mut tokio::process::Command,
    kind: &'static str,
) -> UnpackDir {
    prepare(cmd, std::env::var_os(ENV_TMPDIR), kind).await
}

/// 同 [`prepare_inherited`]，用于清空了环境、只放行几个变量的子进程（渠道连接器）：它本来就看不到
/// `TMPDIR`，原值算「没设」。
pub(crate) async fn prepare_cleared(
    cmd: &mut tokio::process::Command,
    kind: &'static str,
) -> UnpackDir {
    prepare(cmd, None, kind).await
}

/// Linux 上建解包目录并设好 `cmd` 的环境变量。`original` 是子进程本来会看到的 `TMPDIR`。
#[cfg(target_os = "linux")]
async fn prepare(
    cmd: &mut tokio::process::Command,
    original: Option<OsString>,
    kind: &'static str,
) -> UnpackDir {
    use crate::security::skill_script::UnpackTemp;
    match tokio::task::spawn_blocking(UnpackTemp::create).await {
        Ok(Ok(temp)) => {
            apply_env(cmd, temp.path(), original.as_deref());
            return UnpackDir { held: Some(temp) };
        }
        Ok(Err(unavailable)) => tracing::warn!(
            kind,
            reason = unavailable.reason,
            "no unpack directory; the helper unpacks to the system temp directory"
        ),
        Err(_) => tracing::warn!(
            kind,
            "the unpack directory task failed; the helper unpacks to the system temp directory"
        ),
    }
    // 宿主自己的环境里万一有这个变量，不能让子进程照它改 `TMPDIR`。
    cmd.env_remove(ENV_TMPDIR_RESTORE);
    UnpackDir::none()
}

#[cfg(not(target_os = "linux"))]
async fn prepare(
    _cmd: &mut tokio::process::Command,
    _original: Option<OsString>,
    _kind: &'static str,
) -> UnpackDir {
    UnpackDir::none()
}

/// 宿主启动时在后台线程里清以前留下的解包目录，不拖慢开窗口（只在 Linux 上）。
pub(crate) fn sweep_on_startup() {
    #[cfg(target_os = "linux")]
    {
        let spawned = std::thread::Builder::new()
            .name(SWEEP_THREAD_NAME.into())
            .spawn(crate::security::skill_script::sweep_unpack_leftovers);
        if let Err(error) = spawned {
            tracing::warn!(kind = ?error.kind(), "stale unpack directory sweep not started");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RUN_DIR: &str = "/home/u/.local/share/StablEdge/unpack-tmp/run-0123456789ab";
    const ORIGINAL: &str = "/var/tmp/me";

    fn env_of(cmd: &tokio::process::Command, name: &str) -> Option<Option<OsString>> {
        let mut envs = cmd.as_std().get_envs();
        let found = envs.find(|(key, _)| *key == OsStr::new(name));
        found.map(|(_, value)| value.map(OsStr::to_os_string))
    }

    /// 名字和取值与 Python 一侧（`connector_app/onefile_tmpdir.py`）对上。
    #[test]
    fn relay_keeps_its_published_names() {
        assert_eq!(ENV_TMPDIR, "TMPDIR");
        assert_eq!(ENV_TMPDIR_RESTORE, "STABLEDGE_TMPDIR_RESTORE");
        assert_eq!(RESTORE_UNSET, "unset");
        assert_eq!(RESTORE_SET_PREFIX, "set:");
    }

    /// 原来设了 `TMPDIR`：子进程拿到解包目录，原值原样带过去（空串也是「设了」）。
    #[test]
    fn original_tmpdir_is_relayed() {
        let mut cmd = tokio::process::Command::new("helper");
        apply_env(&mut cmd, Path::new(RUN_DIR), Some(OsStr::new(ORIGINAL)));
        assert_eq!(env_of(&cmd, ENV_TMPDIR), Some(Some(RUN_DIR.into())));
        let relayed = env_of(&cmd, ENV_TMPDIR_RESTORE);
        assert_eq!(relayed, Some(Some("set:/var/tmp/me".into())));

        assert_eq!(restore_value(Some(OsStr::new(""))), OsString::from("set:"));
    }

    /// 原来没设：子进程拿到解包目录，带过去的是「没设」。
    #[test]
    fn unset_tmpdir_is_relayed_as_unset() {
        let mut cmd = tokio::process::Command::new("helper");
        apply_env(&mut cmd, Path::new(RUN_DIR), None);
        assert_eq!(env_of(&cmd, ENV_TMPDIR), Some(Some(RUN_DIR.into())));
        let relayed = env_of(&cmd, ENV_TMPDIR_RESTORE);
        assert_eq!(relayed, Some(Some(RESTORE_UNSET.into())));
    }

    /// 没建成的那种（以及 Windows、macOS 上）：什么都不删，丢弃和释放都不出错。
    #[tokio::test]
    async fn an_empty_unpack_dir_releases_quietly() {
        UnpackDir::none().release().await;
        UnpackDir::none().release_in_background();
    }
}
