//! `linux_mask_tests.rs` 和 `linux_mask_link_tests.rs` 共用的支撑：一台假的系统和几个常用路径。

use std::path::{Path, PathBuf};

use super::super::{plan, LinkAt, OnDisk, Refusal};

type Plan = Result<Vec<PathBuf>, Refusal>;

pub(in super::super) const HOME: &str = "/home/u";
pub(in super::super) const APP_CONFIG: &str = "/home/u/.config/app";
pub(super) const APP_DATA: &str = "/home/u/.local/share/app";
const WEBVIEW: &str = "/home/u/.local/share/app/webview";
pub(super) const CACHE: &str = "/home/u/.cache/app";
/// 应用数据目录里面、单独交进沙箱的两处：本次调用的临时目录和 Skill 快照。
pub(in super::super) const CALL_TEMP: &str = "/home/u/.local/share/app/sandbox-tmp/call-1";
pub(super) const SKILL: &str = "/home/u/.local/share/app/skills/demo";
/// 主目录外面的工作区。
pub(in super::super) const WORKSPACE: &str = "/srv/project";
pub(super) const PROTECTED: [&str; 4] = [CACHE, WEBVIEW, APP_DATA, APP_CONFIG];
const MAX_LINK_HOPS: usize = 8;

/// 一台假的系统。列出来的目录、文件、链接的各级上级都算目录；没提到的路径都算不存在。
#[derive(Default)]
pub(in super::super) struct FakeDisk {
    pub dirs: Vec<&'static str>,
    pub files: Vec<&'static str>,
    /// 符号链接：路径、它指到的目录。
    pub links: Vec<(&'static str, &'static str)>,
    /// 这些路径和它们下面的都查不了。
    pub unreadable: Vec<&'static str>,
}

impl FakeDisk {
    pub(in super::super) fn look(&self) -> impl Fn(&Path) -> OnDisk + '_ {
        move |path| self.at(path)
    }

    /// 不跟最后一级：路径自己是列出来的链接就报链接，里面写的文字就是它指到的目录。
    pub(in super::super) fn link_at(&self) -> impl Fn(&Path) -> LinkAt + '_ {
        move |path| {
            let listed = self.links.iter().find(|(link, _)| path == Path::new(link));
            match (listed, self.at(path)) {
                (Some((_, target)), _) => LinkAt::Link(PathBuf::from(target)),
                (None, OnDisk::Found { .. }) => LinkAt::NotLink,
                (None, OnDisk::Missing) => LinkAt::Missing,
                (None, OnDisk::Unreadable) => LinkAt::Unreadable,
            }
        }
    }

    /// 把路径上经过的链接换成它指到的目录。
    fn real_path(&self, path: &Path) -> PathBuf {
        let mut real = path.to_path_buf();
        for _ in 0..MAX_LINK_HOPS {
            let through = self.links.iter().find(|(link, _)| real.starts_with(link));
            let Some((link, target)) = through else {
                break;
            };
            let rest = real.strip_prefix(link).expect("前缀").to_path_buf();
            real = Path::new(target).join(rest);
        }
        real
    }

    fn at(&self, path: &Path) -> OnDisk {
        let real = self.real_path(path);
        let below = |entry: &&str| real.starts_with(entry);
        let is_file = self.files.iter().any(|file| real == Path::new(file));
        let below_a_file = self.files.iter().any(below) && !is_file;
        if self.unreadable.iter().any(below) || below_a_file {
            return OnDisk::Unreadable;
        }
        if is_file {
            return OnDisk::Found {
                real,
                is_dir: false,
            };
        }
        let holds = |entry: &&str| Path::new(entry).starts_with(&real);
        let links = self.links.iter().map(|(link, _)| link);
        if self.dirs.iter().chain(&self.files).chain(links).any(holds) {
            return OnDisk::Found { real, is_dir: true };
        }
        OnDisk::Missing
    }
}

/// 一台普通的机器：应用的几处目录都在主目录里，工作区在外面；`/lib64` 是指到 `/usr` 下的链接。
pub(in super::super) fn machine() -> FakeDisk {
    FakeDisk {
        dirs: vec![
            APP_CONFIG,
            WEBVIEW,
            CACHE,
            CALL_TEMP,
            SKILL,
            WORKSPACE,
            "/usr/lib64",
            "/etc",
        ],
        links: vec![("/lib64", "/usr/lib64")],
        ..FakeDisk::default()
    }
}

pub(in super::super) fn paths(list: &[&str]) -> Vec<PathBuf> {
    list.iter().map(PathBuf::from).collect()
}

pub(in super::super) fn planned(disk: &FakeDisk, protected: &[&str], roots: &[&str]) -> Plan {
    let (look, link_at) = (disk.look(), disk.link_at());
    plan(&paths(protected), &paths(roots), look, link_at)
}
