//! 存储概览用的容错遍历：单个条目读不了只跳过并计数，不让整项归零（旧实现任何一个文件
//! 出错整项显示 0）。不跟随符号链接 / junction，和 `io::walk_dir_size` 同策。
//!
//! git 目录（`.git`、裸仓库 `*.git`）里的文件只计字节、不计文件数：影子仓库一次能写几万个
//! 松散对象，算进「文件数」只会让这个数字失去意义。

use std::path::{Path, PathBuf};

const GIT_DIR_NAME: &str = ".git";
const GIT_DIR_SUFFIX: &str = ".git";
const UNC_PREFIX: &str = r"\\?\";

/// 一次遍历的累计。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct Tally {
    pub bytes: u64,
    /// 不含 git 目录里的文件。
    pub files: u64,
    /// git 目录里的字节（`bytes` 的子集）。
    pub git_bytes: u64,
    /// 读不了、被跳过的条目（目录列不出、元数据读不到）。
    pub skipped: u64,
}

impl Tally {
    fn file(&mut self, len: u64, in_git: bool) {
        self.bytes += len;
        if in_git {
            self.git_bytes += len;
        } else {
            self.files += 1;
        }
    }
}

/// 比较路径用的键：去掉 `\\?\`、统一分隔符与末尾分隔符，Windows 上不分大小写。
pub(super) fn path_key(path: &Path) -> String {
    let text = path.to_string_lossy();
    let text = text.strip_prefix(UNC_PREFIX).unwrap_or(&text);
    let text = text.replace('/', "\\");
    let text = text.trim_end_matches('\\');
    if cfg!(windows) {
        text.to_lowercase()
    } else {
        text.replace('\\', "/")
    }
}

fn is_git_dir(name: &str) -> bool {
    name == GIT_DIR_NAME || name.ends_with(GIT_DIR_SUFFIX)
}

/// 统计 `root`（文件或目录）；`skip` 里的目录（[`path_key`] 形式）整棵不进入。
/// `root` 不存在时返回空结果，不算跳过。
pub(super) fn tally(root: &Path, skip: &[String]) -> Tally {
    let mut out = Tally::default();
    let meta = match std::fs::symlink_metadata(root) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return out,
        Err(_) => {
            out.skipped += 1;
            return out;
        }
    };
    if meta.file_type().is_symlink() {
        return out;
    }
    if meta.is_file() {
        out.file(meta.len(), false);
        return out;
    }
    let root_in_git = root
        .file_name()
        .is_some_and(|name| is_git_dir(&name.to_string_lossy()));
    let mut stack: Vec<(PathBuf, bool)> = vec![(root.to_path_buf(), root_in_git)];
    while let Some((dir, in_git)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            out.skipped += 1;
            continue;
        };
        for entry in entries {
            let Ok(entry) = entry else {
                out.skipped += 1;
                continue;
            };
            let Ok(kind) = entry.file_type() else {
                out.skipped += 1;
                continue;
            };
            if kind.is_dir() {
                let path = entry.path();
                if !skip.is_empty() && skip.contains(&path_key(&path)) {
                    continue;
                }
                let git = in_git || is_git_dir(&entry.file_name().to_string_lossy());
                stack.push((path, git));
            } else if kind.is_file() {
                match entry.metadata() {
                    Ok(meta) => out.file(meta.len(), in_git),
                    Err(_) => out.skipped += 1,
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, bytes: usize) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, vec![b'x'; bytes]).unwrap();
    }

    #[test]
    fn git_objects_count_bytes_but_not_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(&root.join("a.txt"), 3);
        write(&root.join("sb/key/shadow.git/objects/ab/cdef"), 10);
        write(&root.join("sb/key/0/.git"), 2);
        write(&root.join("repo/.git/objects/12/3456"), 5);
        write(&root.join("repo/src/main.rs"), 4);
        let got = tally(root, &[]);
        assert_eq!(got.bytes, 24);
        assert_eq!(got.git_bytes, 15);
        // `.git` 文件（工作树指针）不是目录，照常计数。
        assert_eq!(got.files, 3);
        assert_eq!(got.skipped, 0);
    }

    #[test]
    fn skipped_directories_are_not_entered() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(&root.join("keep/a.bin"), 7);
        write(&root.join("plugins/data/b.bin"), 100);
        let skip = vec![path_key(&root.join("plugins").join("data"))];
        assert_eq!(tally(root, &skip).bytes, 7);
    }

    #[test]
    fn missing_root_is_empty_not_skipped() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(tally(&dir.path().join("nope"), &[]), Tally::default());
    }

    #[test]
    fn single_file_root_counts_itself() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("user.db");
        write(&file, 9);
        let got = tally(&file, &[]);
        assert_eq!((got.bytes, got.files), (9, 1));
    }

    #[test]
    fn path_key_ignores_unc_prefix_separators_and_trailing_slash() {
        let a = path_key(Path::new(r"\\?\C:\Data\plugindata\"));
        let b = path_key(Path::new("C:/Data/plugindata"));
        if cfg!(windows) {
            assert_eq!(a, b);
        }
        assert!(!path_key(Path::new("/x/y/")).ends_with('/'));
    }

    /// 列不出的目录只计一次跳过，其余照常统计（只在 Unix 上能稳定造出无权限目录）。
    #[cfg(unix)]
    #[test]
    fn unreadable_directory_is_skipped_not_fatal() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(&root.join("ok.txt"), 4);
        write(&root.join("locked/secret.txt"), 50);
        std::fs::set_permissions(root.join("locked"), std::fs::Permissions::from_mode(0o000))
            .unwrap();
        let got = tally(root, &[]);
        std::fs::set_permissions(root.join("locked"), std::fs::Permissions::from_mode(0o755))
            .unwrap();
        assert_eq!(got.bytes, 4);
        assert_eq!(got.skipped, 1);
    }
}
