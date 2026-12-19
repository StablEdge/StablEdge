use std::path::{Path, PathBuf};

use super::{crosses_link, LinkAt};

const WORKSPACE: &str = "/home/u/ws";

/// 一台假的系统：只列链接（路径、里面写的文字）和不存在、查不了的路径，别的都当「在，不是链接」。
#[derive(Default)]
struct FakeLinks {
    links: Vec<(&'static str, &'static str)>,
    missing: Vec<&'static str>,
    unreadable: Vec<&'static str>,
}

impl FakeLinks {
    fn with(links: &[(&'static str, &'static str)]) -> Self {
        Self {
            links: links.to_vec(),
            ..Self::default()
        }
    }

    fn at(&self, path: &Path) -> LinkAt {
        let listed = |list: &[&str]| list.iter().any(|entry| path == Path::new(entry));
        if listed(&self.unreadable) {
            return LinkAt::Unreadable;
        }
        if listed(&self.missing) {
            return LinkAt::Missing;
        }
        let link = self.links.iter().find(|(link, _)| path == Path::new(link));
        match link {
            Some((_, text)) => LinkAt::Link(PathBuf::from(text)),
            None => LinkAt::NotLink,
        }
    }

    /// 工作区是 [`WORKSPACE`] 时的结果。
    fn crosses(&self, dir: &str) -> Option<bool> {
        let in_workspace = |link: &Path| link.starts_with(WORKSPACE);
        crosses_link(Path::new(dir), in_workspace, |path| self.at(path))
    }
}

#[test]
fn plain_paths_cross_nothing() {
    let disk = FakeLinks::default();
    assert_eq!(disk.crosses("/home/u/ws/.config/app"), Some(false));
    assert_eq!(disk.crosses("/"), Some(false));
}

#[test]
fn link_inside_the_workspace_counts_wherever_it_points() {
    let disk = FakeLinks::with(&[("/home/u/ws/.config", "/data/config")]);
    assert_eq!(disk.crosses("/home/u/ws/.config/app"), Some(true));
    // 最后一级自己是链接也算。
    let disk = FakeLinks::with(&[("/home/u/ws/app", "elsewhere")]);
    assert_eq!(disk.crosses("/home/u/ws/app"), Some(true));
}

#[test]
fn link_outside_the_workspace_does_not_count() {
    let disk = FakeLinks::with(&[("/cfg", "/home/u/ws/.config")]);
    assert_eq!(disk.crosses("/cfg/app"), Some(false));
}

#[test]
fn link_on_the_way_to_a_links_target_counts() {
    // `/opt/x` 在工作区外面，指到工作区里的 `a/b`；`a` 自己是工作区里的链接。
    let absolute = ("/opt/x", "/home/u/ws/a/b");
    let disk = FakeLinks::with(&[absolute, ("/home/u/ws/a", "c")]);
    assert_eq!(disk.crosses("/opt/x/app"), Some(true));
    // 中途那个不在工作区里就不算。
    let disk = FakeLinks::with(&[("/opt/x", "/srv/a/b"), ("/srv/a", "/home/u/ws/c")]);
    assert_eq!(disk.crosses("/opt/x/app"), Some(false));
}

#[test]
fn relative_text_is_walked_from_where_the_link_sits() {
    // `/srv/x/link` 写着 `../../home/u/ws/a`：退两级到 `/`，再走进工作区，`a` 是工作区里的链接。
    let disk = FakeLinks::with(&[
        ("/srv/x/link", "../../home/u/ws/a"),
        ("/home/u/ws/a", "/data/a"),
    ]);
    assert_eq!(disk.crosses("/srv/x/link/app"), Some(true));
    // 退过了 `/` 还是 `/`。
    let disk = FakeLinks::with(&[
        ("/srv/link", "../../../home/u/ws/a"),
        ("/home/u/ws/a", "/data/a"),
    ]);
    assert_eq!(disk.crosses("/srv/link/app"), Some(true));
    // 相对文字接在链接所在的目录后面，不是接在链接自己后面。
    let disk = FakeLinks::with(&[("/home/u/link", "ws"), ("/home/u/ws/a", "/data/a")]);
    assert_eq!(disk.crosses("/home/u/link/a/app"), Some(true));
}

#[test]
fn what_does_not_exist_ends_the_walk() {
    let disk = FakeLinks {
        links: vec![("/home/u/ws/later", "/data")],
        missing: vec!["/home/u/ws/none"],
        ..FakeLinks::default()
    };
    // 不存在的那一级往下不会有链接。
    assert_eq!(disk.crosses("/home/u/ws/none/later/app"), Some(false));
}

#[test]
fn what_cannot_be_looked_up_gives_no_answer() {
    let disk = FakeLinks {
        unreadable: vec!["/home/u/ws/locked"],
        ..FakeLinks::default()
    };
    assert_eq!(disk.crosses("/home/u/ws/locked/app"), None);
    // 链接成环：工作区外面的环走不出来。
    let disk = FakeLinks::with(&[("/srv/a", "b"), ("/srv/b", "a")]);
    assert_eq!(disk.crosses("/srv/a/app"), None);
    // 环里有一个在工作区里：先认出来的是它。
    let disk = FakeLinks::with(&[("/home/u/ws/a", "b"), ("/home/u/ws/b", "a")]);
    assert_eq!(disk.crosses("/home/u/ws/a/app"), Some(true));
}
