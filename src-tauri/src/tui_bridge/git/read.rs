//! 读侧：根、状态、基线、分支、身份；以及只读仓库、不改目录的模型起草与「让 Agent 处理」的背景。

use serde_json::{json, Value};

use super::{done, parsed, resolve, target, text};
use crate::commands::git_core;
use crate::state::AppState;
use crate::tui_bridge::protocol::git::fields;
use crate::tui_bridge::protocol::BridgeResult;

/// `git.roots`：项目允许 git 操作的工作区根（不含子仓库）。
pub(super) async fn roots(state: &AppState, params: &Value) -> BridgeResult {
    let (base, _) = resolve(state, params).await?;
    let roots: Vec<String> = base
        .iter()
        .map(|root| root.to_string_lossy().into_owned())
        .collect();
    Ok(json!({ fields::ROOTS: roots }))
}

pub(super) async fn status(state: &AppState, params: &Value) -> BridgeResult {
    let target = target(state, params).await?;
    let base = target.base;
    done(git_core::status(state, move || base, target.root).await)
}

pub(super) async fn file_baseline(state: &AppState, params: &Value) -> BridgeResult {
    let path = text(params, fields::PATH)?;
    let (_, roots) = resolve(state, params).await?;
    done(git_core::file_baseline(state, &roots, path).await)
}

pub(super) async fn branches(state: &AppState, params: &Value) -> BridgeResult {
    let target = target(state, params).await?;
    done(git_core::branches(&target.roots, target.root).await)
}

pub(super) async fn identity_get(state: &AppState, params: &Value) -> BridgeResult {
    let target = target(state, params).await?;
    done(git_core::identity_get(&target.roots, target.root).await)
}

/// `git.suggest`：同图形版，宿主收集 diff 交给 sidecar 用模型起草。
pub(super) async fn suggest(state: &AppState, params: &Value) -> BridgeResult {
    let request = parsed(params, fields::REQUEST)?;
    let target = target(state, params).await?;
    done(git_core::suggest(state, &target.roots, target.root, request).await)
}

/// `git.assist.context`：只给背景事实，客户端拼消息填进输入框，不自动发送。
pub(super) async fn assist_context(state: &AppState, params: &Value) -> BridgeResult {
    let request = parsed(params, fields::REQUEST)?;
    let target = target(state, params).await?;
    done(git_core::assist_context(&target.roots, target.root, request).await)
}
