//! AI 起草提交信息 / 合并请求描述（§4.3、§4.10.3、§7.3）：宿主收集并截断 diff、过滤敏感
//! 文件，交给 sidecar `/api/v1/git/commit-message`，由它按下发的模型生成。
//!
//! - 只发勾选文件的 diff；单文件、总量都有上限，超出后其余文件只发文件名；
//! - 敏感文件、二进制文件只发文件名；不发远端地址和任何 git 配置；
//! - 风格参考：仓库提交规范 → 最近提交主题，由 sidecar 按优先级使用。

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::git_status::error::GitStatusError;
use crate::git_status::exec::DEFAULT_TIMEOUT;

use super::auth_env::RepoCtx;
use super::commit_constants as cc;
use super::commit_paths::{parse_entries, relative_path, StatusEntry};
use super::suggest_constants as gc;
use super::suggest_style::{
    conventions, is_sensitive, log_subjects, read_head, truncate_chars, ConventionExcerpt,
};
use super::sync_constants as sc;
use super::{codes, push_urls, switch};

/// 起草内容。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum GitSuggestKind {
    /// 提交信息：内容是勾选文件的 diff。
    Commit,
    /// 合并请求描述：内容是当前分支相对目标分支的提交列表与改动摘要。
    MergeRequest,
}

/// `git_commit_message_suggest` 请求。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitSuggestRequest {
    pub kind: GitSuggestKind,
    /// 勾选的文件（绝对路径）；仅 `commit`。
    pub paths: Vec<String>,
    /// 目标分支（如 `main`）；仅 `merge_request`。
    pub target: Option<String>,
    /// 当前聚焦对话的模型（无聚焦时为默认模型），按该模型正常计费。
    pub model_key: String,
    /// 仓库没有历史时用界面语言。
    pub ui_locale: String,
}

/// `git_commit_message_suggest` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitSuggestResponse {
    pub message: String,
    /// 是否有内容因上限被截断或只发了文件名。
    pub truncated: bool,
    /// 只发了文件名的文件（敏感 / 二进制 / 超出上限）。
    pub names_only: Vec<String>,
}

/// 发给 sidecar 的材料（snake_case，与 `git_routes.py` 的请求模型一致）。
#[derive(Debug, Clone, Serialize)]
pub(super) struct SuggestMaterial {
    pub kind: &'static str,
    pub model_key: String,
    pub ui_locale: String,
    pub diff: String,
    pub names_only: Vec<String>,
    pub commits: Vec<String>,
    pub recent_subjects: Vec<String>,
    pub conventions: Vec<ConventionExcerpt>,
    pub truncated: bool,
}

fn fail(message: impl Into<String>) -> GitStatusError {
    GitStatusError::new(codes::SUGGEST_FAILED, message.into())
}

fn bounded(value: &str, max: usize, field: &str) -> Result<String, GitStatusError> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > max {
        return Err(fail(format!("{field} 为空或过长")));
    }
    Ok(value.to_string())
}

async fn has_head(ctx: &RepoCtx) -> bool {
    let args = [
        sc::ARG_REV_PARSE,
        sc::ARG_VERIFY,
        sc::ARG_QUIET,
        sc::ARG_HEAD,
    ];
    matches!(
        ctx.run(&args, DEFAULT_TIMEOUT, codes::SUGGEST_FAILED, sc::ARG_REV_PARSE).await,
        Ok(out) if out.exit_code == Some(0)
    )
}

async fn tracked_diff(ctx: &RepoCtx, paths: &[&str]) -> Option<String> {
    let mut args = vec![
        sc::ARG_DIFF,
        gc::ARG_NO_COLOR,
        gc::ARG_NO_EXT_DIFF,
        gc::ARG_NO_TEXTCONV,
        sc::ARG_HEAD,
        cc::ARG_END_OF_OPTIONS,
    ];
    args.extend(paths);
    let out = ctx
        .run(&args, DEFAULT_TIMEOUT, codes::SUGGEST_FAILED, sc::ARG_DIFF)
        .await
        .ok()?;
    (out.exit_code == Some(0)).then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// 新文件（未跟踪 / 仓库还没有提交）的内容块；二进制返回 `None`。
fn new_file_block(ctx: &RepoCtx, rel: &str) -> Option<String> {
    let bytes = read_head(&ctx.root.join(rel), gc::NEW_FILE_READ_MAX_BYTES)?;
    if bytes.contains(&0) {
        return None;
    }
    let text = String::from_utf8_lossy(&bytes);
    let mut block = format!("{}{rel}\n", gc::NEW_FILE_HEADER);
    for line in text.lines() {
        block.push(gc::NEW_FILE_LINE_PREFIX);
        block.push_str(line);
        block.push('\n');
    }
    Some(block)
}

/// 勾选文件的 diff 材料：`(diff, names_only, truncated)`。
async fn commit_diff(
    ctx: &RepoCtx,
    selected: &[String],
    entries: &[StatusEntry],
) -> (String, Vec<String>, bool) {
    let head = has_head(ctx).await;
    let mut diff = String::new();
    let mut names = Vec::new();
    let mut truncated = selected.len() > gc::MAX_FILES;
    for rel in selected.iter().take(gc::MAX_FILES) {
        if is_sensitive(rel) {
            names.push(rel.clone());
            continue;
        }
        if diff.chars().count() >= gc::TOTAL_DIFF_MAX_CHARS {
            names.push(rel.clone());
            truncated = true;
            continue;
        }
        let entry = entries.iter().find(|e| &e.path == rel);
        let untracked = entry.is_some_and(|e| e.x == sc::PORCELAIN_UNTRACKED);
        let block = if untracked || !head {
            new_file_block(ctx, rel)
        } else {
            let mut paths = vec![rel.as_str()];
            if let Some(origin) = entry.and_then(|e| e.origin.as_deref()) {
                paths.push(origin);
            }
            tracked_diff(ctx, &paths)
                .await
                .filter(|d| !d.contains(gc::MARK_BINARY_DIFF))
        };
        match block {
            Some(text) if !text.trim().is_empty() => {
                let (text, cut) = truncate_chars(&text, gc::FILE_DIFF_MAX_CHARS);
                truncated |= cut;
                diff.push_str(&text);
            }
            // 删除的文件、二进制文件或读不到内容：只发文件名。
            _ => names.push(rel.clone()),
        }
    }
    let (diff, cut) = truncate_chars(&diff, gc::TOTAL_DIFF_MAX_CHARS);
    (diff, names, truncated || cut)
}

/// 目标分支解析为引用：优先各远端上的同名分支，其次本地分支。
async fn resolve_target(ctx: &RepoCtx, target: &str) -> Result<String, GitStatusError> {
    let target = target.trim();
    if target.is_empty() || target.starts_with('-') {
        return Err(fail("目标分支无效"));
    }
    let mut candidates: Vec<String> = push_urls::remote_names(ctx)
        .await
        .into_iter()
        .map(|remote| format!("{}{remote}/{target}", sc::REFS_REMOTES_PREFIX))
        .collect();
    candidates.push(format!("{}{target}", sc::REFS_REMOTES_PREFIX));
    candidates.push(format!("{}{target}", sc::REFS_HEADS_PREFIX));
    for candidate in candidates {
        if switch::verify_ref(ctx, &candidate, target).await.is_ok() {
            return Ok(candidate);
        }
    }
    Err(fail(format!("找不到目标分支 {target}")))
}

async fn merge_request_material(
    ctx: &RepoCtx,
    target: &str,
) -> Result<(String, Vec<String>, bool), GitStatusError> {
    let target_ref = resolve_target(ctx, target).await?;
    let range = format!("{target_ref}{}{}", gc::RANGE_TWO_DOT, sc::ARG_HEAD);
    let commits = log_subjects(ctx, gc::MR_COMMITS, Some(&range)).await;
    let stat_range = format!("{target_ref}{}{}", gc::RANGE_SYMMETRIC, sc::ARG_HEAD);
    let args = [
        sc::ARG_DIFF,
        gc::ARG_NO_COLOR,
        gc::ARG_STAT,
        stat_range.as_str(),
    ];
    let stat = ctx
        .run_ok(&args, DEFAULT_TIMEOUT, codes::SUGGEST_FAILED, sc::ARG_DIFF)
        .await?;
    let (diff, cut) = truncate_chars(
        &String::from_utf8_lossy(&stat.stdout),
        gc::TOTAL_DIFF_MAX_CHARS,
    );
    Ok((diff, commits, cut))
}

/// 收集起草材料。调用方已校验边界。
pub(super) async fn collect(
    ctx: &RepoCtx,
    request: &GitSuggestRequest,
) -> Result<SuggestMaterial, GitStatusError> {
    let model_key = bounded(&request.model_key, gc::MODEL_KEY_MAX_CHARS, "模型")?;
    let ui_locale = bounded(&request.ui_locale, gc::LOCALE_MAX_CHARS, "界面语言")?;
    let (kind, diff, names_only, commits, truncated) = match request.kind {
        GitSuggestKind::Commit => {
            if request.paths.is_empty() {
                return Err(GitStatusError::new(
                    codes::NOTHING_TO_COMMIT,
                    "没有勾选要提交的文件".to_string(),
                ));
            }
            let selected = request
                .paths
                .iter()
                .map(|p| relative_path(&ctx.root, p))
                .collect::<Result<Vec<_>, _>>()?;
            let args = [
                sc::ARG_STATUS,
                sc::ARG_PORCELAIN_V1,
                sc::ARG_UNTRACKED_ALL,
                sc::ARG_NUL,
            ];
            let status = ctx
                .run_ok(
                    &args,
                    DEFAULT_TIMEOUT,
                    codes::SUGGEST_FAILED,
                    sc::ARG_STATUS,
                )
                .await?;
            let entries = parse_entries(&status.stdout);
            let (diff, names, cut) = commit_diff(ctx, &selected, &entries).await;
            (gc::KIND_COMMIT, diff, names, Vec::new(), cut)
        }
        GitSuggestKind::MergeRequest => {
            let target = request.target.as_deref().unwrap_or_default();
            let (diff, commits, cut) = merge_request_material(ctx, target).await?;
            (gc::KIND_MERGE_REQUEST, diff, Vec::new(), commits, cut)
        }
    };
    Ok(SuggestMaterial {
        kind,
        model_key,
        ui_locale,
        diff,
        names_only,
        commits,
        recent_subjects: log_subjects(ctx, gc::RECENT_SUBJECTS, None).await,
        conventions: conventions(&ctx.root),
        truncated,
    })
}

/// sidecar 返回的信封。
#[derive(Debug, Deserialize)]
struct Envelope {
    success: bool,
    data: Option<EnvelopeData>,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct EnvelopeData {
    message: String,
}

/// 把材料交给 sidecar 生成；`generation` 为当前 sidecar 代际。
pub(super) async fn request_suggestion(
    generation: u64,
    material: SuggestMaterial,
) -> Result<GitSuggestResponse, GitStatusError> {
    let client = crate::sidecar::SidecarHttp::with_timeout(gc::SIDECAR_TIMEOUT).pinned(generation);
    let resp = client
        .post(gc::SIDECAR_PATH)
        .json(&material)
        .send()
        .await
        .map_err(|e| fail(format!("起草请求失败: {e}")))?;
    let envelope: Envelope = resp
        .json()
        .await
        .map_err(|e| fail(format!("起草响应无法解析: {e}")))?;
    match (envelope.success, envelope.data) {
        (true, Some(data)) if !data.message.trim().is_empty() => Ok(GitSuggestResponse {
            message: data.message.trim().to_string(),
            truncated: material.truncated,
            names_only: material.names_only,
        }),
        _ => Err(fail(
            envelope
                .error
                .unwrap_or_else(|| "模型没有返回提交信息".to_string()),
        )),
    }
}

#[cfg(test)]
#[path = "suggest_tests.rs"]
mod tests;
