//! 非 git 项目的影子仓库（方案 §2.4.4、§9「5a–5c 开工前确认」）。
//!
//! 裸仓库放在 `<user_root>/worktrees/sandboxes/<项目根哈希>/shadow.git`，和沙箱槽位同一目录；
//! 用户项目目录只被读取，不出现任何 git 文件。快照以 `GIT_DIR` + `GIT_WORK_TREE` 把项目目录当工作树，
//! 用影子仓库自己的索引记录变化（第一次之后只重新读变了的文件），提交串在 [`SNAPSHOT_REF`] 上。
//! 槽位是这个裸仓库的工作树，分配、合并、集成与 git 项目走同一套代码；建分支与应用见 `shadow_flow.rs`，
//! 排除规则见 `shadow_rules.rs`。

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;
use specta::Type;

use crate::git_status::exec::{stderr_preview, GitOutput};
use crate::security::path_norm::{external_string, norm};

use super::super::long_paths::{LONG_PATHS_KEY, LONG_PATHS_VALUE};
use super::super::{ops, WorktreeError, ERROR_GIT_FAILED};
use super::shadow_chain as chain;
use super::shadow_rules as rules;
use super::{repo_key, sandboxes_root};

pub(super) const SHADOW_DIR: &str = "shadow.git";
pub(super) const SNAPSHOT_REF: &str = "refs/stabledge/snapshot";
/// 一次快照新发现的文件超过这么多：多半是排除规则漏了大目录，直接拒绝，提示用户补规则。
pub(super) const MAX_NEW_FILES: usize = 100_000;
pub const ERROR_SHADOW_TOO_LARGE: &str = "shadow_too_large";
/// 第一次快照可能要读整个项目，远超普通 git 命令的超时（sidecar 等建分支 / 应用最多 600 秒）。
const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(300);
const SNAPSHOT_MESSAGE: &str = "stabledge: 项目快照";
const PATHSPEC_FILE: &str = "stabledge-pathspec";
const PROJECT_ROOT_KEY: &str = "stabledge.projectRoot";
const SHADOW_CONFIG: &[(&str, &str)] = &[
    ("core.autocrlf", "false"),
    (LONG_PATHS_KEY, LONG_PATHS_VALUE),
];
const AGENT_IDENTITY: [&str; 4] = [
    "-c",
    "user.name=StablEdge Agent",
    "-c",
    "user.email=agent@stabledge.local",
];
/// `git add --ignore-errors` 跳过了读不了的文件（被占用等）时退出码是 1，快照照常生成。
const ADD_PARTIAL_EXIT: i32 = 1;

/// 一个非 git 项目的影子仓库。
#[derive(Debug, Clone)]
pub(super) struct Shadow {
    pub git_dir: PathBuf,
    pub project: PathBuf,
    pub key: String,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct ShadowSnapshot {
    pub commit: String,
    /// 这次是影子仓库的第一次快照。
    pub first: bool,
    /// 快照里的文件数。
    pub files: u32,
    /// 超过大小上限、没进快照的文件。
    pub skipped_large: Vec<String>,
    pub elapsed_ms: u64,
}

/// 执行根目录不在 git 仓库里时返回它的影子仓库（不创建）；在 git 仓库里返回 `None`。
pub(super) async fn locate(
    user_root: &Path,
    origin_root: &Path,
) -> Result<Option<Shadow>, WorktreeError> {
    if ops::toplevel(origin_root).await?.is_some() {
        return Ok(None);
    }
    if !origin_root.is_dir() {
        return Err(WorktreeError::unavailable(format!(
            "项目目录不存在: {}",
            origin_root.display()
        )));
    }
    let project = norm(origin_root);
    let key = repo_key(&project);
    Ok(Some(Shadow {
        git_dir: sandboxes_root(user_root).join(&key).join(SHADOW_DIR),
        project,
        key,
    }))
}

/// 分支记录里的 `repo_root` 指向影子仓库时，按记录还原它。
pub(super) fn from_record(repo_root: &Path, base_root: &Path, key: &str) -> Option<Shadow> {
    is_shadow(repo_root).then(|| Shadow {
        git_dir: repo_root.to_path_buf(),
        project: norm(base_root),
        key: key.to_string(),
    })
}

pub(super) fn is_shadow(repo_root: &Path) -> bool {
    repo_root.file_name().is_some_and(|name| name == SHADOW_DIR)
}

/// 影子仓库记下的项目目录（`gc` 判断项目是否还在）。
pub(super) async fn project_of(git_dir: &Path) -> Option<PathBuf> {
    let out = ops::run_raw(&["config", "--get", PROJECT_ROOT_KEY], git_dir)
        .await
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.exit_code == Some(0) && !text.is_empty()).then(|| PathBuf::from(text))
}

fn git_error(args: &[&str], out: &GitOutput) -> WorktreeError {
    WorktreeError::new(
        ERROR_GIT_FAILED,
        format!(
            "影子仓库 git {} 失败: {}",
            args.join(" "),
            stderr_preview(&out.stderr)
        ),
    )
}

fn nul_separated(bytes: &[u8]) -> Vec<String> {
    bytes
        .split(|b| *b == 0)
        .filter(|part| !part.is_empty())
        .map(|part| String::from_utf8_lossy(part).into_owned())
        .collect()
}

impl Shadow {
    async fn raw(
        &self,
        args: &[&str],
        extra_env: &[(&str, &str)],
    ) -> Result<GitOutput, WorktreeError> {
        let git_dir = external_string(&self.git_dir);
        let work_tree = external_string(&self.project);
        let mut envs = vec![
            ("GIT_DIR", git_dir.as_str()),
            ("GIT_WORK_TREE", work_tree.as_str()),
        ];
        envs.extend_from_slice(extra_env);
        ops::run_with_env(args, &self.project, &envs, SNAPSHOT_TIMEOUT).await
    }

    async fn bytes(&self, args: &[&str]) -> Result<Vec<u8>, WorktreeError> {
        let out = self.raw(args, &[]).await?;
        if out.exit_code != Some(0) {
            return Err(git_error(args, &out));
        }
        Ok(out.stdout)
    }

    async fn text(&self, args: &[&str]) -> Result<String, WorktreeError> {
        Ok(String::from_utf8_lossy(&self.bytes(args).await?)
            .trim()
            .to_string())
    }

    async fn paths(&self, args: &[&str]) -> Result<Vec<String>, WorktreeError> {
        Ok(nul_separated(&self.bytes(args).await?))
    }

    /// 最近一次快照；还没拍过为 `None`。
    pub(super) async fn latest(&self) -> Result<Option<String>, WorktreeError> {
        if !self.git_dir.join("HEAD").is_file() {
            return Ok(None);
        }
        let spec = format!("{SNAPSHOT_REF}^{{commit}}");
        let out = self
            .raw(&["rev-parse", "--verify", "--quiet", &spec], &[])
            .await?;
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Ok((out.exit_code == Some(0) && !text.is_empty()).then_some(text))
    }

    /// 项目当前文件里与 `rev` 不同的被跟踪路径（读的是项目目录，经过 clean 过滤器）。
    pub(super) async fn changed_since(&self, rev: &str) -> Result<Vec<String>, WorktreeError> {
        self.paths(&["diff", "--name-only", "--no-renames", "-z", rev, "--"])
            .await
    }

    /// `rev:path` 按项目的 `.gitattributes` 还原成工作区形态的内容。
    pub(super) async fn blob(&self, rev: &str, path: &str) -> Result<Vec<u8>, WorktreeError> {
        let spec = format!("{rev}:{path}");
        self.bytes(&["cat-file", "--filters", &spec]).await
    }
}

async fn ensure(shadow: &Shadow) -> Result<bool, WorktreeError> {
    if shadow.git_dir.join("HEAD").is_file() {
        return Ok(false);
    }
    std::fs::create_dir_all(&shadow.git_dir).map_err(|e| rules::io_error("创建影子仓库目录", e))?;
    ops::run_ok(&["init", "--bare", "--quiet", "."], &shadow.git_dir).await?;
    let project = external_string(&shadow.project);
    let mut settings: Vec<(&str, &str)> = SHADOW_CONFIG.to_vec();
    settings.push((PROJECT_ROOT_KEY, project.as_str()));
    for (key, value) in settings {
        ops::run_ok(&["config", key, value], &shadow.git_dir).await?;
    }
    Ok(true)
}

/// 从快照索引里移除这些路径（新排除的、变大了的），不动项目里的文件。
async fn untrack(shadow: &Shadow, paths: &[String]) -> Result<(), WorktreeError> {
    let list = shadow.git_dir.join(PATHSPEC_FILE);
    std::fs::write(&list, paths.join("\0")).map_err(|e| rules::io_error("写路径清单", e))?;
    let spec = format!("--pathspec-from-file={}", external_string(&list));
    let args = [
        "rm",
        "--cached",
        "-q",
        "--ignore-unmatch",
        "--pathspec-file-nul",
        &spec,
    ];
    let out = shadow.raw(&args, &[("GIT_LITERAL_PATHSPECS", "1")]).await;
    let _ = std::fs::remove_file(&list);
    let out = out?;
    if out.exit_code != Some(0) {
        return Err(git_error(&args, &out));
    }
    Ok(())
}

/// 按当前规则把项目文件读进影子仓库的索引，返回超过大小上限被跳过的文件。
async fn stage(shadow: &Shadow) -> Result<Vec<String>, WorktreeError> {
    let user_rules = rules::load(&shadow.git_dir);
    rules::write_exclude(&shadow.git_dir, &user_rules, &[])?;
    let mut candidates = shadow
        .paths(&["ls-files", "-z", "-o", "--exclude-standard"])
        .await?;
    // 排除规则已经写进 info/exclude（`--exclude-standard` 生效），嵌套仓库只占一项、会被自动排除：不计数。
    rules::check_size(&candidates)?;
    candidates.extend(shadow.paths(&["ls-files", "-z", "-m"]).await?);
    let project = shadow.project.clone();
    // 字节数上限在 `git add` 之前查：超限时对象库里什么都还没写（`shadow_size.rs`）。
    let (auto, large) = tokio::task::spawn_blocking(move || {
        super::shadow_size::check_bytes(&project, &candidates)?;
        Ok::<_, WorktreeError>(rules::auto_excludes(&project, candidates))
    })
    .await
    .unwrap_or_else(|_| Ok(Default::default()))?;
    rules::write_exclude(&shadow.git_dir, &user_rules, &auto)?;
    let ignored = shadow
        .paths(&["ls-files", "-z", "-c", "-i", "--exclude-standard"])
        .await?;
    if !ignored.is_empty() {
        untrack(shadow, &ignored).await?;
    }
    let add = ["add", "-A", "--ignore-errors"];
    let out = shadow.raw(&add, &[]).await?;
    if !matches!(out.exit_code, Some(0) | Some(ADD_PARTIAL_EXIT)) {
        return Err(git_error(&add, &out));
    }
    Ok(large)
}

/// 拍一次快照：`user_rules` 为 `Some` 时先替换设置里的规则（`branch_create` 带上）。
/// 内容没变时沿用上一次的提交；接不接在上一次后面见 `shadow_chain.rs`。持有快照链锁与对象库锁。
/// 失败时回收这次写进对象库的对象（见 `shadow_reclaim.rs`），再把原错误交回去。
pub(super) async fn snapshot(
    shadow: &Shadow,
    user_rules: Option<&[String]>,
) -> Result<ShadowSnapshot, WorktreeError> {
    let _chain = chain::lock(&shadow.key).lock_owned().await;
    snapshot_in_chain(shadow, user_rules).await
}

/// 同 [`snapshot`]，调用方已持有这个仓库的 [`chain::lock`]（建分支要把落 ref 也放进同一段临界区）。
pub(super) async fn snapshot_in_chain(
    shadow: &Shadow,
    user_rules: Option<&[String]>,
) -> Result<ShadowSnapshot, WorktreeError> {
    let started = Instant::now();
    let _guard = ops::object_write_lock().lock().await;
    let result = snapshot_locked(shadow, user_rules, started).await;
    if result.is_err() {
        super::shadow_reclaim::after_failed_snapshot(shadow).await;
    }
    result
}

async fn snapshot_locked(
    shadow: &Shadow,
    user_rules: Option<&[String]>,
    started: Instant,
) -> Result<ShadowSnapshot, WorktreeError> {
    let first = ensure(shadow).await?;
    if let Some(user_rules) = user_rules {
        rules::save(&shadow.git_dir, user_rules)?;
    }
    let skipped_large = stage(shadow).await?;
    let tree = shadow.text(&["write-tree"]).await?;
    let previous = shadow.latest().await?;
    let link = chain::link(&shadow.git_dir, previous.as_deref()).await;
    let unchanged = match &previous {
        Some(prev) if link.may_reuse => {
            shadow
                .text(&["rev-parse", &format!("{prev}^{{tree}}")])
                .await?
                == tree
        }
        _ => false,
    };
    let commit = match previous {
        Some(prev) if unchanged => prev,
        _ => {
            let mut args: Vec<&str> = AGENT_IDENTITY.to_vec();
            args.extend(["commit-tree", &tree, "-m", SNAPSHOT_MESSAGE]);
            if let Some(parent) = &link.parent {
                args.extend(["-p", parent.as_str()]);
            }
            let commit = shadow.text(&args).await?;
            shadow.text(&["update-ref", SNAPSHOT_REF, &commit]).await?;
            commit
        }
    };
    let files = shadow.paths(&["ls-files", "-z"]).await?.len() as u32;
    Ok(ShadowSnapshot {
        commit,
        first,
        files,
        skipped_large,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// 已有快照就用它，否则拍第一次（槽位分配、合并时用；刷新只在 `branch_create` 与应用前）。
pub(super) async fn base(shadow: &Shadow) -> Result<String, WorktreeError> {
    match shadow.latest().await? {
        Some(commit) => Ok(commit),
        None => snapshot(shadow, None).await.map(|s| s.commit),
    }
}
