//! 目录体积递归统计：不跟随 symlink / junction，可按目录名整棵排除。
//!
//! 从 `io.rs` 拆出：统计与排除规则是一组独立策略，与路径规整、拷贝无关。

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// 递归统计目录的 `(total_bytes, file_count)`。
///
/// **安全纪律（评审轮修复 7）**：用 [`std::fs::DirEntry::file_type`]
/// 判定条目类型——不跟随 symlink。symlink 无论指向文件、目录还是根，
/// 一律跳过，既规避"指向祖先导致无限递归"的栈溢出攻击面，也避免把
/// symlink 目标内容计入桌面应用"本地占用"的语义里（用户看到的该是真实
/// 落盘数据大小）。
///
/// 跳过的 symlink 整次统计只汇总成一行 debug 日志：Windows 上 junction
/// 也按 symlink 处理，而多工作树的项目根下每个 worktree 的 `node_modules`
/// 都是 junction，逐条 warn 会让项目面板状态条每次统计刷出几十行日志。
///
/// 顶层 `dir` 本身是 symlink 的情况：进入前 `file_type()` 只对
/// `DirEntry` 可用，顶层改用 [`std::fs::symlink_metadata`]——发现是
/// symlink 直接返回 `(0, 0)` + warn，不跟随。
pub(in crate::commands::storage) fn walk_dir_size(
    dir: &PathBuf,
) -> Result<(u64, u64), std::io::Error> {
    let totals = walk_totals(dir, &DirExclusions::NONE, None)?;
    Ok((totals.total_bytes, totals.file_count))
}

/// 项目根统计最多访问的条目数（文件 + 目录）。排除名单漏掉的大目录（用户自建的数据集、
/// 第三方缓存）仍可能有几十万文件，到这里就停，状态条显示下限即可。
pub(in crate::commands::storage) const PROJECT_SIZE_MAX_ENTRIES: u64 = 200_000;
/// 项目根统计的时长上限：宿主遍历开始后前端取消不了，必须由宿主自己收手。
pub(in crate::commands::storage) const PROJECT_SIZE_MAX_DURATION: Duration = Duration::from_secs(3);
/// 每访问这么多条目才读一次时钟：`Instant::now()` 相对单个条目的开销不可忽略。
const DEADLINE_CHECK_INTERVAL: u64 = 256;

/// 单次遍历的预算；任一项用完立即停止，结果标记为截断。
pub(in crate::commands::storage) struct WalkBudget {
    pub max_entries: u64,
    pub deadline: Instant,
}

impl WalkBudget {
    /// `storage_directory_size` 的预算，计时从调用时刻开始。
    pub fn project_root() -> Self {
        Self {
            max_entries: PROJECT_SIZE_MAX_ENTRIES,
            deadline: Instant::now() + PROJECT_SIZE_MAX_DURATION,
        }
    }
}

/// 带预算统计的结果；`truncated` 为真时两个数字是下限。
#[derive(Debug)]
pub(in crate::commands::storage) struct SizeTotals {
    pub total_bytes: u64,
    pub file_count: u64,
    pub truncated: bool,
}

/// 统计时整棵不进入的目录：名字精确命中 `names`、名字以 `prefixes` 之一开头，或（开启
/// `skip_linked_worktrees` 时）根以下自带 `.git` **文件**的目录——git 链接工作树 / 子模块，
/// 内容是另一个仓库的检出副本，不是这个项目自己的文件。
pub(in crate::commands::storage) struct DirExclusions {
    pub names: &'static [&'static str],
    pub prefixes: &'static [&'static str],
    pub skip_linked_worktrees: bool,
}

impl DirExclusions {
    pub const NONE: Self = Self {
        names: &[],
        prefixes: &[],
        skip_linked_worktrees: false,
    };

    fn excludes_name(&self, name: &std::ffi::OsStr) -> bool {
        let name = name.to_string_lossy();
        self.names.iter().any(|ex| name == *ex) || self.prefixes.iter().any(|p| name.starts_with(p))
    }
}

/// 项目根统计（`storage_directory_size`）的排除规则：依赖、构建、虚拟环境、版本库目录和
/// 链接工作树。多工作树的项目根下它们占了绝大多数文件（数百万），整树枚举一次要几分钟、
/// 占满一个核且停不下来（11-28 Internal CPU 阵发），却不是用户关心的「项目文件」。
pub(in crate::commands::storage) const PROJECT_ROOT_EXCLUSIONS: DirExclusions = DirExclusions {
    names: &[
        "node_modules",
        "target",
        ".git",
        "__pycache__",
        ".venv",
        "build_venv",
        "dist",
    ],
    prefixes: &["target-", "dist-"],
    skip_linked_worktrees: true,
};

/// git 链接工作树 / 子模块在根目录放的是名为 `.git` 的文件（内容是 `gitdir: …`）。
const GIT_LINK_FILE_NAME: &str = ".git";

/// 同 [`walk_dir_size`]，但按 `exclusions` 跳过整棵目录（任何层级），并受 `budget` 约束：
/// 超出预算时返回已累计的部分结果（`Ok` + `truncated`），不当作错误。
pub(in crate::commands::storage) fn walk_dir_size_budgeted(
    dir: &PathBuf,
    exclusions: &'static DirExclusions,
    budget: WalkBudget,
) -> Result<SizeTotals, std::io::Error> {
    walk_totals(dir, exclusions, Some(budget))
}

fn walk_totals(
    dir: &PathBuf,
    exclusions: &'static DirExclusions,
    budget: Option<WalkBudget>,
) -> Result<SizeTotals, std::io::Error> {
    let top_meta = std::fs::symlink_metadata(dir)?;
    let top_ft = top_meta.file_type();
    if top_ft.is_symlink() {
        tracing::warn!("walk_dir_size: 顶层路径是 symlink，跳过统计: {:?}", dir);
        return Ok(SizeTotals {
            total_bytes: 0,
            file_count: 0,
            truncated: false,
        });
    }
    if top_ft.is_file() {
        return Ok(SizeTotals {
            total_bytes: top_meta.len(),
            file_count: 1,
            truncated: false,
        });
    }

    let mut walk = SizeWalk::new(exclusions, budget);
    walk.visit(dir, true)?;
    if let Some(first) = &walk.first_skipped_link {
        tracing::debug!(
            "walk_dir_size: 跳过 symlink（不跟随）{} 个: root={:?} first={:?}",
            walk.skipped_links,
            dir,
            first
        );
    }
    if walk.truncated {
        tracing::debug!(
            "walk_dir_size: 超出预算提前停止: root={:?} visited={}",
            dir,
            walk.visited_entries
        );
    }
    Ok(SizeTotals {
        total_bytes: walk.total_bytes,
        file_count: walk.file_count,
        truncated: walk.truncated,
    })
}

/// [`walk_dir_size`] 单次遍历的累加器。
struct SizeWalk {
    total_bytes: u64,
    file_count: u64,
    skipped_links: u64,
    first_skipped_link: Option<PathBuf>,
    exclusions: &'static DirExclusions,
    budget: Option<WalkBudget>,
    visited_entries: u64,
    truncated: bool,
}

impl SizeWalk {
    fn new(exclusions: &'static DirExclusions, budget: Option<WalkBudget>) -> Self {
        Self {
            total_bytes: 0,
            file_count: 0,
            skipped_links: 0,
            first_skipped_link: None,
            exclusions,
            budget,
            visited_entries: 0,
            truncated: false,
        }
    }

    /// 记一个条目并判断预算是否已用完。一旦截断就保持截断：时钟只按
    /// [`DEADLINE_CHECK_INTERVAL`] 间隔读，不能靠下一次检查再次命中来让外层递归也停下。
    fn exhausted(&mut self) -> bool {
        let Some(budget) = &self.budget else {
            return false;
        };
        if !self.truncated {
            let deadline_due = self.visited_entries.is_multiple_of(DEADLINE_CHECK_INTERVAL);
            self.truncated = self.visited_entries >= budget.max_entries
                || (deadline_due && Instant::now() >= budget.deadline);
        }
        if !self.truncated {
            self.visited_entries += 1;
        }
        self.truncated
    }

    fn visit(&mut self, dir: &Path, is_root: bool) -> Result<(), std::io::Error> {
        let entries = std::fs::read_dir(dir)?.collect::<Result<Vec<_>, _>>()?;
        if !is_root && self.exclusions.skip_linked_worktrees && has_git_link_file(&entries) {
            return Ok(());
        }
        for entry in entries {
            if self.exhausted() {
                return Ok(());
            }
            let ft = match entry.file_type() {
                Ok(ft) => ft,
                Err(e) => {
                    tracing::warn!(
                        "walk_dir_size: 读取 file_type 失败，跳过: path={:?} err={}",
                        entry.path(),
                        e
                    );
                    continue;
                }
            };
            if ft.is_symlink() {
                self.skipped_links += 1;
                if self.first_skipped_link.is_none() {
                    self.first_skipped_link = Some(entry.path());
                }
            } else if ft.is_dir() {
                if self.exclusions.excludes_name(&entry.file_name()) {
                    continue;
                }
                self.visit(&entry.path(), false)?;
            } else if ft.is_file() {
                self.total_bytes += entry.metadata()?.len();
                self.file_count += 1;
            }
        }
        Ok(())
    }
}

fn has_git_link_file(entries: &[std::fs::DirEntry]) -> bool {
    entries.iter().any(|entry| {
        entry.file_name() == GIT_LINK_FILE_NAME && entry.file_type().is_ok_and(|ft| ft.is_file())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walk_dir_size_counts_nested_files() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path().join("root");
        std::fs::create_dir_all(root.join("a/b")).unwrap();
        std::fs::write(root.join("top.txt"), b"12345").unwrap();
        std::fs::write(root.join("a/b/deep.txt"), b"123").unwrap();

        assert_eq!(walk_dir_size(&root).unwrap(), (8, 2));
    }

    #[test]
    fn walk_dir_size_excluding_skips_named_dirs_at_any_depth() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().to_path_buf();
        std::fs::write(root.join("a.txt"), b"1234").unwrap();
        let nested = root.join("pkg").join("node_modules");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("big.js"), b"0123456789").unwrap();
        std::fs::create_dir_all(root.join("target")).unwrap();
        std::fs::write(root.join("target").join("x.bin"), b"0123456789").unwrap();
        std::fs::write(root.join("pkg").join("index.js"), b"12").unwrap();
        assert_eq!(walk_dir_size(&root).unwrap(), (26, 4));
        static NAMES_ONLY: DirExclusions = DirExclusions {
            names: &["node_modules", "target"],
            prefixes: &[],
            skip_linked_worktrees: false,
        };
        assert_eq!(unbounded(&root, &NAMES_ONLY), (6, 2));
    }

    /// 项目根规则：前缀命中的构建目录、虚拟环境和带 `.git` 文件的链接工作树都不进入；
    /// 根自己带 `.git` 文件（项目本身就是工作树）时照常统计。
    #[test]
    fn project_root_exclusions_skip_build_dirs_and_linked_worktrees() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().to_path_buf();
        std::fs::write(root.join(".git"), b"gitdir: elsewhere").unwrap();
        std::fs::write(root.join("main.rs"), b"1234").unwrap();
        for skipped in ["target-codegen", ".venv", "__pycache__", "dist"] {
            std::fs::create_dir_all(root.join(skipped)).unwrap();
            std::fs::write(root.join(skipped).join("x.bin"), b"0123456789").unwrap();
        }
        let worktree = root.join("wt-a");
        std::fs::create_dir_all(worktree.join("src")).unwrap();
        std::fs::write(worktree.join(".git"), b"gitdir: elsewhere").unwrap();
        std::fs::write(worktree.join("src").join("a.rs"), b"0123456789").unwrap();
        let plain = root.join("docs");
        std::fs::create_dir_all(&plain).unwrap();
        std::fs::write(plain.join("a.md"), b"12").unwrap();

        let root_git = b"gitdir: elsewhere".len() as u64;
        assert_eq!(
            unbounded(&root, &PROJECT_ROOT_EXCLUSIONS),
            (root_git + 6, 3)
        );
    }

    fn unbounded(root: &PathBuf, exclusions: &'static DirExclusions) -> (u64, u64) {
        let totals = walk_totals(root, exclusions, None).unwrap();
        assert!(!totals.truncated);
        (totals.total_bytes, totals.file_count)
    }

    fn flat_dir_with_files(count: usize) -> tempfile::TempDir {
        let tmp = tempfile::tempdir().expect("tempdir");
        for i in 0..count {
            std::fs::write(tmp.path().join(format!("f{i}.txt")), b"ab").unwrap();
        }
        tmp
    }

    fn far_deadline() -> Instant {
        Instant::now() + Duration::from_secs(3600)
    }

    fn budgeted(root: &Path, max_entries: u64, deadline: Instant) -> SizeTotals {
        let budget = WalkBudget {
            max_entries,
            deadline,
        };
        walk_dir_size_budgeted(&root.to_path_buf(), &DirExclusions::NONE, budget).unwrap()
    }

    #[test]
    fn budget_stops_after_max_entries() {
        let tmp = flat_dir_with_files(10);
        let totals = budgeted(tmp.path(), 3, far_deadline());
        assert!(totals.truncated);
        assert!(totals.file_count <= 3, "file_count={}", totals.file_count);
        assert_eq!(totals.total_bytes, totals.file_count * 2);
    }

    /// 截断发生在子目录里时，外层也要停，不能接着数后面的兄弟条目。
    #[test]
    fn budget_stops_outer_levels_once_truncated() {
        let tmp = flat_dir_with_files(10);
        let nested = tmp.path().join("a").join("b");
        std::fs::create_dir_all(&nested).unwrap();
        for i in 0..10 {
            std::fs::write(nested.join(format!("n{i}.txt")), b"ab").unwrap();
        }
        let totals = budgeted(tmp.path(), 5, far_deadline());
        assert!(totals.truncated);
        assert!(totals.file_count <= 5, "file_count={}", totals.file_count);
    }

    #[test]
    fn ample_budget_matches_unbounded_walk() {
        let tmp = flat_dir_with_files(10);
        std::fs::create_dir_all(tmp.path().join("sub")).unwrap();
        std::fs::write(tmp.path().join("sub").join("x.bin"), b"12345").unwrap();
        let totals = budgeted(tmp.path(), PROJECT_SIZE_MAX_ENTRIES, far_deadline());
        assert!(!totals.truncated);
        assert_eq!((totals.total_bytes, totals.file_count), (25, 11));
        assert_eq!(walk_dir_size(&tmp.path().to_path_buf()).unwrap(), (25, 11));
    }

    #[test]
    fn expired_deadline_truncates_immediately() {
        let tmp = flat_dir_with_files(10);
        let totals = budgeted(tmp.path(), PROJECT_SIZE_MAX_ENTRIES, Instant::now());
        assert!(totals.truncated);
        assert_eq!((totals.total_bytes, totals.file_count), (0, 0));
    }

    /// 多工作树项目里 `node_modules` 是 junction：统计不跟进去，只计数。
    #[cfg(windows)]
    #[test]
    fn walk_dir_size_skips_junctions_and_counts_them_once() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let shared = tmp.path().join("shared-node-modules");
        std::fs::create_dir_all(&shared).unwrap();
        std::fs::write(shared.join("big.bin"), vec![0u8; 1024]).unwrap();
        let root = tmp.path().join("root");
        for wt in ["wt-a", "wt-b"] {
            std::fs::create_dir_all(root.join(wt)).unwrap();
            std::fs::write(root.join(wt).join("f.txt"), b"xy").unwrap();
            if !super::super::tests::make_junction(&root.join(wt).join("node_modules"), &shared) {
                return;
            }
        }

        assert_eq!(walk_dir_size(&root).unwrap(), (4, 2));
        let mut walk = SizeWalk::new(&DirExclusions::NONE, None);
        walk.visit(&root, true).unwrap();
        assert_eq!(walk.skipped_links, 2);
        assert!(walk.first_skipped_link.is_some());
    }
}
