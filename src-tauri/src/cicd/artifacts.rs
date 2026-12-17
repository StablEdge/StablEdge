//! 产物落盘：`<下载目录>/StablEdge/cicd/<仓库>/<运行号>/<产物>/`。
//!
//! 平台给的是 zip：下载后解压（拒绝路径穿越、限制总大小），解压成功删掉 zip；
//! 每个仓库只保留最近 [`c::ARTIFACT_KEEP_RUNS`] 次运行的目录。不执行任何下载的文件。

use std::io::Read;
use std::path::{Path, PathBuf};

use super::codes;
use super::constants as c;
use crate::forge::types::{ForgeError, ForgeResult};

const ZIP_EXTENSION: &str = "zip";
const NAME_FALLBACK: &str = "artifact";
const NAME_MAX_CHARS: usize = 80;

fn failed(message: &str) -> ForgeError {
    ForgeError::new(codes::DOWNLOAD_FAILED, message.into())
}

/// 文件 / 目录名：只保留安全字符，其余替换为 `_`。
pub fn safe_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|ch| {
            if ch.is_alphanumeric() || "._- ".contains(ch) {
                ch
            } else {
                '_'
            }
        })
        .take(NAME_MAX_CHARS)
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() {
        NAME_FALLBACK.to_string()
    } else {
        trimmed
    }
}

/// 下载根目录（系统下载目录不可用时退回用户主目录）。
pub fn download_root() -> ForgeResult<PathBuf> {
    let base = dirs::download_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| failed("找不到下载目录"))?;
    Ok(base.join(c::DOWNLOAD_APP_DIR).join(c::DOWNLOAD_CICD_DIR))
}

pub fn repo_dir(root: &Path, repo_path: &str) -> PathBuf {
    root.join(safe_name(&repo_path.replace('/', "_")))
}

pub fn run_dir(root: &Path, repo_path: &str, run_label: &str) -> PathBuf {
    repo_dir(root, repo_path).join(safe_name(run_label))
}

/// 保留最近的运行目录（按修改时间），删掉更早的。`keep_dir` 永不删除。
pub fn prune(repo_dir: &Path, keep_dir: &Path) {
    let Ok(entries) = std::fs::read_dir(repo_dir) else {
        return;
    };
    let mut dirs: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, dir) in dirs.into_iter().skip(c::ARTIFACT_KEEP_RUNS) {
        if dir != keep_dir {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

/// zip 路径（下载目标）。
pub fn zip_path(run_dir: &Path, artifact_name: &str) -> PathBuf {
    run_dir.join(format!("{}.{ZIP_EXTENSION}", safe_name(artifact_name)))
}

/// 解压到 `dest`；拒绝绝对路径与 `..`，总解压量受 [`c::ARTIFACT_MAX_BYTES`] 限制。
pub fn extract(zip_file: &Path, dest: &Path) -> ForgeResult<()> {
    let file = std::fs::File::open(zip_file).map_err(|_| failed("无法打开产物压缩包"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|_| failed("产物压缩包已损坏"))?;
    let mut total: u64 = 0;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|_| failed("产物压缩包已损坏"))?;
        let Some(rel) = entry.enclosed_name() else {
            return Err(failed("产物压缩包包含不安全的路径"));
        };
        let target = dest.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&target).map_err(|_| failed("无法写入产物"))?;
            continue;
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|_| failed("无法写入产物"))?;
        }
        let mut out = std::fs::File::create(&target).map_err(|_| failed("无法写入产物"))?;
        let mut limited = (&mut entry).take(c::ARTIFACT_MAX_BYTES.saturating_sub(total) + 1);
        let written = std::io::copy(&mut limited, &mut out).map_err(|_| failed("无法写入产物"))?;
        total += written;
        if total > c::ARTIFACT_MAX_BYTES {
            return Err(failed("产物解压后超过体积上限"));
        }
    }
    Ok(())
}

/// 下载完成后：解压到同名目录并删除 zip；不是合法 zip 时保留原文件。返回最终路径。
pub fn finalize(zip_file: &Path) -> PathBuf {
    let dest = zip_file.with_extension("");
    match extract(zip_file, &dest) {
        Ok(()) => {
            let _ = std::fs::remove_file(zip_file);
            dest
        }
        Err(_) => {
            let _ = std::fs::remove_dir_all(&dest);
            zip_file.to_path_buf()
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    fn make_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = std::fs::File::create(path).expect("create");
        let mut zip = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        for (name, data) in entries {
            zip.start_file(*name, options).expect("start");
            zip.write_all(data).expect("write");
        }
        zip.finish().expect("finish");
    }

    #[test]
    fn safe_name_strips_separators() {
        assert_eq!(safe_name("team/app"), "team_app");
        assert_eq!(safe_name("..\\..\\x"), "_.._x");
        assert_eq!(safe_name("  "), "artifact");
        assert_eq!(safe_name("app-mac 1.0"), "app-mac 1.0");
    }

    #[test]
    fn finalize_extracts_and_removes_zip() {
        let dir = tempfile::tempdir().expect("tempdir");
        let zip = dir.path().join("app.zip");
        make_zip(&zip, &[("bin/app.dmg", b"dmg")]);
        let out = finalize(&zip);
        assert_eq!(out, dir.path().join("app"));
        assert!(!zip.exists());
        assert_eq!(
            std::fs::read(out.join("bin/app.dmg")).expect("read"),
            b"dmg"
        );
    }

    #[test]
    fn traversal_is_rejected_and_zip_kept() {
        let dir = tempfile::tempdir().expect("tempdir");
        let zip = dir.path().join("evil.zip");
        make_zip(&zip, &[("../escape.txt", b"x")]);
        let out = finalize(&zip);
        assert_eq!(out, zip);
        assert!(!dir.path().join("escape.txt").exists());
        assert!(zip.exists());
    }

    #[test]
    fn prune_keeps_recent_runs() {
        let dir = tempfile::tempdir().expect("tempdir");
        for i in 0..(c::ARTIFACT_KEEP_RUNS + 2) {
            std::fs::create_dir_all(dir.path().join(format!("run{i}"))).expect("mkdir");
        }
        let keep = dir.path().join("run0");
        prune(dir.path(), &keep);
        let left = std::fs::read_dir(dir.path()).expect("read").count();
        assert!(left <= c::ARTIFACT_KEEP_RUNS + 1);
        assert!(keep.exists());
    }
}
