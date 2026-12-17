//! 本次检索实际要排除的目录：固定名单减去「起点路径已经指进去的」和「用户 glob 点名要搜的」。
//!
//! - 起点路径任一段命中排除名时，这一项本次不排除：path 直接指进 `node_modules/pkg` 时照常搜，
//!   里面嵌套的 `node_modules` 也搜；terminal 日志子树起点含 `.stabledge` 与 `.cache`，同理不排除。
//! - 用户 glob 的某一段点名了排除目录（如 `node_modules/**/*.d.ts`）时，这一项也不排除。
//!   rg 先装入全部 `--glob` 再装入全部 `--iglob`（后装入的优先，见 `rg_args`），排除项若不让开，
//!   用户 glob 就搜不到那个目录。私有目录不认用户 glob，只认起点路径。

use super::constants::{
    GLOB_NEGATE, GLOB_SEPARATORS, NAMED_EXCLUDE_GROUPS, NAME_WILDCARD, PRIVATE_EXCLUDED_NAMES,
    SKIPPED_DIRS_NOTICE_HEAD, SKIPPED_DIRS_NOTICE_TAIL, SKIPPED_DIRS_SEPARATOR,
};
use std::path::{Component, Path};

/// 远端路径分隔符（SSH 成员一律 POSIX 路径）。
const REMOTE_PATH_SEPARATOR: char = '/';

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Excludes {
    /// 本次排除、提示里点名的目录名（可含末尾通配符）。
    pub(super) named: Vec<&'static str>,
    /// 本次排除、不点名的私有目录 / 标记名。
    pub(super) private: Vec<&'static str>,
}

impl Excludes {
    /// 本地检索：按解析后的起点路径各段判定。
    pub(super) fn for_local(start: &Path, user_glob: Option<&str>) -> Self {
        let segments = start
            .components()
            .filter_map(|component| match component {
                Component::Normal(name) => Some(name.to_string_lossy().into_owned()),
                _ => None,
            })
            .collect::<Vec<_>>();
        Self::build(&segments, user_glob)
    }

    /// SSH 成员检索：远端起点按 `/` 切段。
    pub(super) fn for_remote(start: &str, user_glob: Option<&str>) -> Self {
        let segments = start
            .split(REMOTE_PATH_SEPARATOR)
            .filter(|segment| !segment.is_empty())
            .map(ToString::to_string)
            .collect::<Vec<_>>();
        Self::build(&segments, user_glob)
    }

    fn build(start_segments: &[String], user_glob: Option<&str>) -> Self {
        let glob_segments = positive_glob_segments(user_glob);
        let in_start = |name: &str| start_segments.iter().any(|seg| name_matches(name, seg));
        let in_glob = |name: &str| glob_segments.iter().any(|seg| name_matches(name, seg));
        Self {
            named: NAMED_EXCLUDE_GROUPS
                .iter()
                .flat_map(|group| group.iter().copied())
                .filter(|&name| !in_start(name) && !in_glob(name))
                .collect(),
            private: PRIVATE_EXCLUDED_NAMES
                .iter()
                .copied()
                .filter(|&name| !in_start(name))
                .collect(),
        }
    }

    /// 输出末尾的跳过提示；没有点名的目录时不附。
    pub(super) fn notice(&self) -> Option<String> {
        if self.named.is_empty() {
            return None;
        }
        Some(format!(
            "{SKIPPED_DIRS_NOTICE_HEAD}{}{SKIPPED_DIRS_NOTICE_TAIL}",
            self.named.join(SKIPPED_DIRS_SEPARATOR)
        ))
    }
}

/// 在输出末尾附跳过提示。
pub(super) fn with_skip_notice(output: String, excludes: Option<&Excludes>) -> String {
    match excludes.and_then(Excludes::notice) {
        Some(notice) => format!("{output}\n{notice}"),
        None => output,
    }
}

/// 排除名与一个路径段是否匹配：大小写不敏感；末尾 `*` 表示前缀匹配。
pub(super) fn name_matches(name: &str, segment: &str) -> bool {
    match name.strip_suffix(NAME_WILDCARD) {
        Some(prefix) => segment
            .get(..prefix.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(prefix)),
        None => segment.eq_ignore_ascii_case(name),
    }
}

/// 用户正向 glob（不以 `!` 开头）的各段；取反 glob 只会排除更多，不影响名单。
fn positive_glob_segments(user_glob: Option<&str>) -> Vec<&str> {
    user_glob
        .map(str::trim)
        .filter(|glob| !glob.is_empty() && !glob.starts_with(GLOB_NEGATE))
        .map(|glob| {
            glob.split(GLOB_SEPARATORS)
                .filter(|seg| !seg.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::constants::LOG_DIR_COMPONENTS;
    use std::path::PathBuf;

    /// 按段拼路径（不写死分隔符，非 Windows 上也按段解析）。
    fn path(segments: &[&str]) -> PathBuf {
        segments
            .iter()
            .fold(PathBuf::from("ws"), |dir, seg| dir.join(seg))
    }

    fn all_named() -> Vec<&'static str> {
        NAMED_EXCLUDE_GROUPS
            .iter()
            .flat_map(|group| group.iter().copied())
            .collect()
    }

    #[test]
    fn plain_start_excludes_everything() {
        let ex = Excludes::for_local(&path(&["proj"]), None);
        assert_eq!(ex.named, all_named());
        assert_eq!(ex.private, PRIVATE_EXCLUDED_NAMES.to_vec());
    }

    #[test]
    fn named_list_matches_the_agreed_set() {
        let expected = [
            ".git",
            "node_modules",
            "target",
            "target-*",
            ".venv",
            "venv",
            "__pycache__",
            ".next",
            ".turbo",
            ".cache",
            "dist",
            "build",
            "wt-*",
        ];
        assert_eq!(all_named(), expected.to_vec());
        let worktree = format!(
            "{}{NAME_WILDCARD}",
            crate::fs_watch::constants::WORKTREE_DIR_PREFIX
        );
        assert!(all_named().contains(&worktree.as_str()));
        for private in [".stabledge", ".stabledge-internal", ".sd", ".sd-internal"] {
            assert!(PRIVATE_EXCLUDED_NAMES.contains(&private), "{private}");
        }
    }

    #[test]
    fn start_inside_node_modules_keeps_node_modules() {
        let ex = Excludes::for_local(&path(&["proj", "Node_Modules", "pkg"]), None);
        assert!(!ex.named.contains(&"node_modules"));
        assert!(ex.named.contains(&".git"));
    }

    #[test]
    fn wildcard_names_match_by_prefix_only() {
        assert!(name_matches("target-*", "target-codegen"));
        assert!(name_matches("target-*", "TARGET-x"));
        assert!(!name_matches("target-*", "targets"));
        assert!(!name_matches("target", "targets"));
        assert!(name_matches("wt-*", "wt-dev"));
        assert!(!name_matches("wt-*", "w"));
        let ex = Excludes::for_local(&path(&["target-codegen", "x"]), None);
        assert!(!ex.named.contains(&"target-*"));
        assert!(ex.named.contains(&"target"));
    }

    /// terminal 日志子树起点含 `.stabledge` 与 `.cache`：这两项本次都不排除。
    #[test]
    fn terminal_log_start_keeps_private_dir_and_cache() {
        let start = LOG_DIR_COMPONENTS
            .iter()
            .fold(path(&["proj"]), |dir, seg| dir.join(seg));
        let ex = Excludes::for_local(&start, None);
        assert!(!ex.named.contains(&".cache"));
        assert!(!ex.private.contains(&LOG_DIR_COMPONENTS[0]));
        assert!(ex.private.contains(&".sd"));
    }

    #[test]
    fn remote_start_splits_on_slash() {
        let ex = Excludes::for_remote("/srv/app/node_modules/pkg", None);
        assert!(!ex.named.contains(&"node_modules"));
        assert_eq!(Excludes::for_remote("/srv/app", None).named, all_named());
    }

    #[test]
    fn positive_user_glob_naming_a_dir_keeps_it_but_never_private_ones() {
        let root = path(&[]);
        let ex = Excludes::for_local(&root, Some("node_modules/**/*.d.ts"));
        assert!(!ex.named.contains(&"node_modules"));
        let negated = Excludes::for_local(&root, Some("!node_modules/**"));
        assert!(negated.named.contains(&"node_modules"));
        let private = Excludes::for_local(&root, Some(".stabledge/**"));
        assert!(private.private.contains(&".stabledge"));
        let wildcard = Excludes::for_local(&root, Some("**/*.rs"));
        assert_eq!(wildcard.named, all_named());
    }

    #[test]
    fn notice_names_only_public_dirs_and_is_skipped_when_empty() {
        let ex = Excludes::for_local(&path(&[]), None);
        let out = with_skip_notice("No matches found.".into(), Some(&ex));
        let notice = out.lines().last().unwrap();
        assert!(notice.starts_with(SKIPPED_DIRS_NOTICE_HEAD));
        assert!(notice.contains("node_modules"));
        for private in PRIVATE_EXCLUDED_NAMES {
            assert!(!notice.contains(private), "{private} must not be named");
        }
        let empty = Excludes::default();
        assert_eq!(with_skip_notice("a".into(), Some(&empty)), "a");
        assert_eq!(with_skip_notice("a".into(), None), "a");
    }
}
