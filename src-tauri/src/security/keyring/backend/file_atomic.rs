//! 凭据文件的原子写：同目录下先写临时文件（经权限层新建，建时即私有）并落盘，再改名替换，
//! 进程中途退出不会留下半个文件。与平台无关，权限都交给 `file_perms`。

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::file_perms;

/// 临时文件名：`.<文件名>.<pid>.<序号>.tmp`，以点开头，列条目时跳过。
const TEMP_PREFIX: &str = ".";
const TEMP_SUFFIX: &str = "tmp";

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// 临时文件路径：与目标同目录，名字以点开头、带进程号和本进程内序号。
pub(crate) fn temp_path_for(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    path.with_file_name(format!(
        "{TEMP_PREFIX}{name}.{pid}.{sequence}.{TEMP_SUFFIX}"
    ))
}

/// 写临时文件、落盘、改名替换；任何一步失败都删掉临时文件。
pub(crate) fn write_atomically(path: &Path, body: &[u8]) -> std::io::Result<()> {
    let temp = temp_path_for(path);
    let written = file_perms::create_private_file(&temp).and_then(|mut file| {
        file.write_all(body)?;
        file.sync_all()
    });
    if let Err(error) = written.and_then(|()| fs::rename(&temp, path)) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    if let Some(parent) = path.parent() {
        file_perms::sync_dir(parent);
    }
    Ok(())
}

/// 删掉 `dir` 里 `name` 的临时文件（`.<name>.<pid>.<序号>.tmp`）。进程死在写临时文件和改名之间
/// 会留下它，里面是凭据；只认本模块起的名字，目录读不了就算了。调用方持有凭据目录的锁。
pub(crate) fn remove_stale_temps(dir: &Path, name: &str) {
    let prefix = format!("{TEMP_PREFIX}{name}.");
    let suffix = format!(".{TEMP_SUFFIX}");
    let Ok(items) = fs::read_dir(dir) else {
        return;
    };
    for item in items.flatten() {
        let file_name = item.file_name();
        let file_name = file_name.to_string_lossy();
        if file_name.starts_with(&prefix) && file_name.ends_with(&suffix) {
            let _ = fs::remove_file(item.path());
        }
    }
}
