//! 从 `/proc/self/mountinfo` 的内容里查一个路径落在哪种文件系统上、所在挂载带不带 `noexec`
//! （纯解析，不读文件）。
//!
//! 宿主没有直接依赖 libc，不调 `statfs`；启动器对 `--shm-dir` 会再用 `statfs` 查一遍
//! （`sandbox-launcher/src/shm_dir.rs`），这里读不到或认不出时由它兜底。
//!
//! 已知认不出的情形（和启动器一样）：上层目录放在 tmpfs 里的 overlayfs（Live 系统常见），
//! 文件系统类型报的是 `overlay`。另外这里按「最长挂载点前缀」找，被后来挂在上级目录的
//! 文件系统盖住的旧挂载点会被误当成当前的；这种布局下启动器的 `statfs` 才是准的。

use std::path::{Path, PathBuf};

/// 内容记在内存上的文件系统；名单与启动器 `shm_dir.rs` 认的三种一致。
const MEMORY_FS_TYPES: [&str; 3] = ["tmpfs", "ramfs", "hugetlbfs"];
/// 一行里挂载点所在的字段（从 0 数），见 proc(5) 的 mountinfo 一节。紧跟着的下一个字段是这个
/// 挂载自己的选项（`noexec` 记在这里，不在文件系统那一段的超级块选项里）。
const MOUNT_POINT_FIELD: usize = 4;
/// 挂载选项之间用逗号隔开。
const OPTION_SEPARATOR: char = ',';
/// 挂载上的文件不许执行、不许按可执行映射：解包出来的动态库在这种挂载上加载不了。
const NOEXEC_OPTION: &str = "noexec";
/// 可选字段到此为止，下一个字段是文件系统类型。
const OPTIONAL_FIELDS_END: &str = "-";
/// 从分隔符数起（0 是分隔符自己），文件系统类型是第几个字段。
const FS_TYPE_AFTER_END: usize = 1;
/// 挂载点里的空格、制表符、换行、反斜杠写成反斜杠加三位八进制。
const ESCAPE_MARK: u8 = b'\\';
const ESCAPE_DIGITS: usize = 3;
const OCTAL_RADIX: u32 = 8;

pub(super) fn is_memory_fs(fs_type: &str) -> bool {
    MEMORY_FS_TYPES.contains(&fs_type)
}

/// `path`（应当是已解析掉符号链接的绝对路径）所在挂载的文件系统类型；找不到时 `None`。
/// 挂载点相同的多行取最后一行：后挂上的盖住先挂上的。
pub(super) fn fs_type_of<'a>(mountinfo: &'a str, path: &Path) -> Option<&'a str> {
    mount_of(mountinfo, path).map(|mount| mount.fs_type)
}

/// `path`（同样应当已解析掉符号链接）所在的挂载带不带 `noexec`；找不到挂载时按「不带」算，
/// 由调用方的后续步骤（真去加载）暴露问题。只有 Linux 的解包目录用它，别的平台只在单元测试里出现。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) fn is_noexec(mountinfo: &str, path: &Path) -> bool {
    mount_of(mountinfo, path).is_some_and(|mount| {
        let mut options = mount.options.split(OPTION_SEPARATOR);
        options.any(|option| option == NOEXEC_OPTION)
    })
}

/// 一行 mountinfo 里这里用得到的两样。
#[derive(Debug, Clone, Copy)]
struct Mount<'a> {
    options: &'a str,
    fs_type: &'a str,
}

fn mount_of<'a>(mountinfo: &'a str, path: &Path) -> Option<Mount<'a>> {
    let mut best: Option<(usize, Mount<'a>)> = None;
    for line in mountinfo.lines() {
        let Some((mount_point, mount)) = parse_line(line) else {
            continue;
        };
        if !path.starts_with(&mount_point) {
            continue;
        }
        let depth = mount_point.components().count();
        if best.is_none_or(|(best_depth, _)| depth >= best_depth) {
            best = Some((depth, mount));
        }
    }
    best.map(|(_, mount)| mount)
}

fn parse_line(line: &str) -> Option<(PathBuf, Mount<'_>)> {
    let mut fields = line.split(' ');
    let mount_point = fields.nth(MOUNT_POINT_FIELD)?;
    let options = fields.next()?;
    let fs_type = fields
        .skip_while(|field| *field != OPTIONAL_FIELDS_END)
        .nth(FS_TYPE_AFTER_END)?;
    Some((unescape(mount_point), Mount { options, fs_type }))
}

fn unescape(raw: &str) -> PathBuf {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let escaped = raw
            .get(index + 1..index + 1 + ESCAPE_DIGITS)
            .filter(|_| bytes[index] == ESCAPE_MARK)
            // 先验全是八进制数字：`from_str_radix` 还认开头的加号。
            .filter(|digits| digits.chars().all(|digit| digit.is_digit(OCTAL_RADIX)))
            .and_then(|digits| u8::from_str_radix(digits, OCTAL_RADIX).ok());
        match escaped {
            Some(byte) => {
                out.push(byte);
                index += 1 + ESCAPE_DIGITS;
            }
            None => {
                out.push(bytes[index]);
                index += 1;
            }
        }
    }
    path_from_bytes(out)
}

#[cfg(unix)]
fn path_from_bytes(bytes: Vec<u8>) -> PathBuf {
    use std::os::unix::ffi::OsStringExt;
    PathBuf::from(std::ffi::OsString::from_vec(bytes))
}

// 非 Unix 上只有单元测试会走到（mountinfo 是 Linux 的东西），按 UTF-8 宽松解码即可。
#[cfg(not(unix))]
fn path_from_bytes(bytes: Vec<u8>) -> PathBuf {
    PathBuf::from(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "\
22 1 259:2 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw
23 22 0:21 / /proc rw,nosuid shared:12 - proc proc rw
24 22 0:25 / /tmp rw,nosuid,nodev shared:30 - tmpfs tmpfs rw,size=8G
25 22 0:40 /home /home rw,relatime shared:40 master:2 - btrfs /dev/sda3 rw,subvol=/home
26 25 0:41 / /home/u/My\\040Data rw - ramfs none rw
27 22 0:50 / /mnt rw - ext4 /dev/sdb1 rw
28 22 0:51 / /mnt rw - tmpfs tmpfs rw
29 22 0:52 / /bare rw - hugetlbfs none rw";

    #[test]
    fn longest_mount_point_wins() {
        assert_eq!(
            fs_type_of(SAMPLE, Path::new("/home/u/.local/share")),
            Some("btrfs")
        );
        assert_eq!(fs_type_of(SAMPLE, Path::new("/tmp/x")), Some("tmpfs"));
        assert_eq!(fs_type_of(SAMPLE, Path::new("/var/tmp/x")), Some("ext4"));
        assert_eq!(fs_type_of(SAMPLE, Path::new("/bare")), Some("hugetlbfs"));
    }

    /// 前缀按路径分量比，`/tmpfiles` 不算在 `/tmp` 下。
    #[test]
    fn prefix_is_matched_by_component() {
        assert_eq!(fs_type_of(SAMPLE, Path::new("/tmpfiles/x")), Some("ext4"));
    }

    #[test]
    fn later_mount_on_the_same_point_wins() {
        assert_eq!(fs_type_of(SAMPLE, Path::new("/mnt/data")), Some("tmpfs"));
    }

    #[test]
    fn escaped_mount_point_is_decoded() {
        let inside = Path::new("/home/u/My Data/app");
        assert_eq!(fs_type_of(SAMPLE, inside), Some("ramfs"));
        assert_eq!(unescape("/a\\134b\\011c"), PathBuf::from("/a\\b\tc"));
        // 不成形的转义原样保留，不丢字符。
        assert_eq!(unescape("/a\\9zz\\04"), PathBuf::from("/a\\9zz\\04"));
        assert_eq!(unescape("/a\\+12\\777"), PathBuf::from("/a\\+12\\777"));
    }

    #[test]
    fn malformed_lines_are_skipped() {
        assert_eq!(fs_type_of("", Path::new("/x")), None);
        assert_eq!(fs_type_of("1 2 3:4 / /x rw", Path::new("/x")), None);
        assert_eq!(fs_type_of("1 2 3:4 / /x rw -", Path::new("/x")), None);
        assert_eq!(fs_type_of("garbage\n\n", Path::new("/x")), None);
    }

    /// 只看挂载自己的选项、按整项比；最长挂载点那一行说了算；找不到挂载时不算 `noexec`。
    #[test]
    fn noexec_is_read_from_the_mount_options() {
        let mounts = "\
22 1 259:2 / / rw,relatime - ext4 /dev/sda2 rw
30 22 0:60 / /home rw,nosuid,nodev,noexec,relatime - ext4 /dev/sda3 rw
31 30 0:61 / /home/u/exec rw,relatime - ext4 /dev/sda4 rw
32 22 0:62 / /opt rw,noexecx - ext4 /dev/sda5 rw
33 22 0:63 / /srv rw - ext4 /dev/sda6 rw,noexec";
        assert!(is_noexec(mounts, Path::new("/home/u/.local/share")));
        assert!(!is_noexec(mounts, Path::new("/home/u/exec/app")));
        assert!(!is_noexec(mounts, Path::new("/var/lib")));
        assert!(!is_noexec(mounts, Path::new("/opt/app")), "不是整项");
        assert!(!is_noexec(mounts, Path::new("/srv/app")), "超级块选项不算");
        assert!(!is_noexec("", Path::new("/x")));
        assert!(!is_noexec("1 2 3:4 / /x noexec", Path::new("/x")));
        // 加了选项这一段以后，文件系统类型照旧。
        assert_eq!(fs_type_of(mounts, Path::new("/home/u")), Some("ext4"));
    }

    #[test]
    fn only_the_three_memory_filesystems_count() {
        for fs_type in MEMORY_FS_TYPES {
            assert!(is_memory_fs(fs_type));
        }
        for fs_type in ["ext4", "btrfs", "overlay", "xfs", ""] {
            assert!(!is_memory_fs(fs_type), "{fs_type}");
        }
    }
}
