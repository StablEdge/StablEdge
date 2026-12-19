//! 桥文件 `<数据根>/tui-bridge.json`：端口、口令、宿主 PID。只有宿主写（先新建临时文件写完再改名，
//! 客户端不会读到半个文件），客户端只读。
//!
//! 里面有口令：Unix 上临时文件创建时就是 [`BRIDGE_FILE_MODE`]（只有本人能读写），改名后桥文件
//! 沿用这个权限，不会先按 umask 落成 664 再改。数据根目录的权限不在这里动。
//!
//! 宿主正常退出时删掉自己写的那份（[`remove_own`]），开着的客户端重连时直接看到「没有宿主」，
//! 不再拿着旧端口去连。被强杀时留下的旧文件由客户端按「连不上」处理，和以前一样。

use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
// 桥文件名与终端客户端、宿主锁同一份（放在数据根下，e2e 覆盖数据根时随之换位置）。
use stabledge_storage_locator::BRIDGE_FILE;

use super::BRIDGE_FILE_VERSION;

/// 写桥文件时先写这个临时名再改名，客户端不会读到半个文件。
const BRIDGE_FILE_TMP: &str = "tui-bridge.json.tmp";
/// Unix 上桥文件的权限：只有本人能读写（文件里有口令）。
#[cfg(unix)]
const BRIDGE_FILE_MODE: u32 = 0o600;

#[derive(Serialize)]
struct BridgeFile<'a> {
    version: u32,
    port: u16,
    token: &'a str,
    pid: u32,
    app_version: &'a str,
}

/// 宿主实际写桥文件的位置（自检模式也用）。宿主锁放在它的同目录（`host::lock`）。
pub(crate) fn path() -> PathBuf {
    path_in(&crate::storage::data_root::config_dir())
}

/// 数据根 `config_dir` 下的桥文件位置（[`path`] 与 [`write`] 同一推导）。
pub(crate) fn path_in(config_dir: &Path) -> PathBuf {
    config_dir.join(BRIDGE_FILE)
}

/// 起桥后写一次（端口、口令、本进程 PID）。
pub(super) fn write(port: u16, token: &str) -> std::io::Result<()> {
    let body = serde_json::to_vec_pretty(&BridgeFile {
        version: BRIDGE_FILE_VERSION,
        port,
        token,
        pid: std::process::id(),
        app_version: env!("CARGO_PKG_VERSION"),
    })
    .map_err(std::io::Error::other)?;
    write_in(&crate::storage::data_root::config_dir(), &body)
}

/// 宿主正常退出时调：桥文件还是本进程写的那份才删（别的宿主写的不动）。失败不报错。
pub(super) fn remove_own() {
    remove_if_written_by(&path(), std::process::id());
}

fn remove_if_written_by(path: &Path, pid: u32) {
    let Ok(body) = std::fs::read(path) else {
        return;
    };
    if written_by(&body, pid) {
        let _ = std::fs::remove_file(path);
    }
}

/// 桥文件里的 `pid` 是不是 `pid`（读不懂算不是）。
fn written_by(body: &[u8], pid: u32) -> bool {
    #[derive(Deserialize)]
    struct Owner {
        pid: u32,
    }
    serde_json::from_slice::<Owner>(body).is_ok_and(|owner| owner.pid == pid)
}

/// 在 `dir` 里写桥文件：临时文件新建（Unix 上带 [`BRIDGE_FILE_MODE`]）→ 写完 → 改名。
fn write_in(dir: &Path, body: &[u8]) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(BRIDGE_FILE_TMP);
    // 上次没改名成功留下的临时文件删掉重建，不沿用它的内容和属性（`mode` 只在新建时生效）。
    let _ = std::fs::remove_file(&tmp);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(BRIDGE_FILE_MODE);
    }
    let mut file = options.open(&tmp)?;
    file.write_all(body)?;
    drop(file);
    std::fs::rename(&tmp, path_in(dir))
}

#[cfg(test)]
#[path = "bridge_file_tests.rs"]
mod tests;
