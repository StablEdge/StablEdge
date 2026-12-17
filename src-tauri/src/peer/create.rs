//! `conversation(action="create")`：新建一条普通对话，并把任务作为第一封来信投进去。
//!
//! 与 `send` 的区别只在"先有对话"这一步：新对话必须是**完整对话**（侧栏可见、用户能直接
//! 接手、能自带沙箱与子代理），所以这里写的是与 `thread_create` 同一套 `thread` 行，
//! 不是 `subagent-` 隐藏线程。项目归属默认沿用发起对话（全局对话则为全局），也可以指定当前账号
//! 下的任意项目或全局（解析见 [`super::target`]）。
//!
//! 首信复用 [`super::service::send`]：正文 / 限流 / 可见性校验只有一份。消息落库后由
//! 网关路由广播 `peer_inbox_changed`，负责该项目的窗口认领后新对话即自动开跑；不设嵌套
//! 深度与同时创建条数上限——那条链路的 hop / 频率限制照旧作用于消息本身。

use rusqlite::Connection;

use super::service::{self, PeerError, Sent};
use super::target::{self, Target};
use super::types::{
    codes, BODY_MAX_CHARS, MODEL_KEY_MAX_CHARS, REASONING_EFFORT_MAX_CHARS, TITLE_MAX_CHARS,
};
use crate::commands::storage::{
    create_thread_row, discard_thread_row, set_thread_model_key, set_thread_reasoning_effort,
};

/// 新对话 id 前缀；与前端 `createThread` 同前缀，便于按"普通对话"识别。
pub const THREAD_ID_PREFIX: &str = "thread-";

/// 新对话固定 Agent Lite（与前端 `entities/chat/modeTiers.ts::toModeSignature("agent")` 一致）。
/// 库里记下 canonical 签名，重启后前端按它恢复模式，不必依赖窗口内存。
pub const MODE_SIGNATURE_LITE: &str = "agent:lite";

/// 新建对话的成功回执：对话 id / 标题 / 目标项目 + 首信的回执。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Created {
    pub thread_id: String,
    pub title: String,
    pub target: Target,
    pub sent: Sent,
    /// 写进新对话 `thread.meta.model_key` 的模型；`None` 表示没记（认领窗口按自己的默认值）。
    pub model_key: Option<String>,
    /// 写进新对话 `thread.meta.reasoning_effort` 的思考强度；`None` 表示没记。
    pub reasoning_effort: Option<String>,
}

/// 一次新建请求。`workspace` 为模型传入的目标（项目名 / uuid / [`target::GLOBAL_WORKSPACE`]），
/// `None` 沿用发起对话的项目。
#[derive(Debug, Clone, Copy)]
pub struct CreateRequest<'a> {
    pub from_thread_id: &'a str,
    pub title: &'a str,
    pub body: &'a str,
    pub workspace: Option<&'a str>,
    /// 新对话的模型（sidecar 已按当前账号可用模型校验）；`None` 不记。
    pub model_key: Option<&'a str>,
    /// 新对话的思考强度（确认卡上选定，sidecar 已按所选模型校验）；`None` 不记。
    pub reasoning_effort: Option<&'a str>,
}

fn db_err(error: rusqlite::Error) -> PeerError {
    PeerError::new(codes::STORE_FAILED, error.to_string())
}

fn check_title(title: &str) -> Result<String, PeerError> {
    let trimmed = title.trim();
    let chars = trimmed.chars().count();
    if chars == 0 || chars > TITLE_MAX_CHARS {
        return Err(PeerError::new(
            codes::TITLE_INVALID,
            format!("title must be 1..={TITLE_MAX_CHARS} characters, got {chars}"),
        ));
    }
    Ok(trimmed.to_owned())
}

/// 新建对话并把 `body` 作为第一封来信投递。
///
/// 参数校验全部在建行之前完成，校验失败不会留下空对话。两步之间没有外层事务：
/// `save_messages` 自己开会话（`Transaction::new_unchecked`），再包一层会直接报
/// "cannot start a transaction within a transaction"。所以首信投递失败时手工撤掉刚建的
/// 对话：模型拿到的是错误，侧栏里不应多出一条没有任务、也没人知道的空对话。
pub fn create(
    conn: &Connection,
    request: &CreateRequest<'_>,
    now_ms: i64,
) -> Result<Created, PeerError> {
    let CreateRequest {
        from_thread_id,
        title,
        body,
        workspace,
        model_key,
        reasoning_effort,
    } = *request;
    let title = check_title(title)?;
    let chars = body.trim().chars().count();
    if chars == 0 || chars > BODY_MAX_CHARS {
        return Err(PeerError::new(
            codes::BODY_INVALID,
            format!("message must be 1..={BODY_MAX_CHARS} characters, got {chars}"),
        ));
    }
    let model_key = check_model_key(model_key)?;
    let reasoning_effort = check_short(
        reasoning_effort,
        REASONING_EFFORT_MAX_CHARS,
        codes::EFFORT_INVALID,
        "reasoning_effort",
    )?;
    // 发件对话必须存在、可见且不是隐藏线程（任务 / 子代理）；目标项目在建行前解析完。
    let target = target::resolve_for_thread(conn, from_thread_id, workspace)?;
    let thread_id = format!("{THREAD_ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
    create_thread_row(
        conn,
        &thread_id,
        &title,
        target.workspace_uuid(),
        Some(MODE_SIGNATURE_LITE),
    )
    .map_err(db_err)?;
    // 模型记在对话自己身上：哪个窗口认领、何时开跑，首信都用它（认领视图带出）。
    let remembered = match model_key.as_deref() {
        Some(key) => set_thread_model_key(conn, &thread_id, key).map_err(db_err),
        None => Ok(()),
    }
    .and_then(|()| match reasoning_effort.as_deref() {
        Some(effort) => set_thread_reasoning_effort(conn, &thread_id, effort).map_err(db_err),
        None => Ok(()),
    });
    let sent = match remembered
        .and_then(|()| service::send(conn, from_thread_id, &thread_id, body, now_ms))
    {
        Ok(sent) => sent,
        Err(error) => {
            if let Err(cleanup) = discard_thread_row(conn, &thread_id) {
                tracing::warn!(
                    thread_id = %thread_id,
                    error = %cleanup,
                    "discard conversation after failed first message"
                );
            }
            return Err(error);
        }
    };
    Ok(Created {
        thread_id,
        title,
        target,
        sent,
        model_key,
        reasoning_effort,
    })
}

/// 模型 key 只做形状校验：可用性由 sidecar 按 DAB 清单校验，宿主拿不到那份清单。
/// 空白等同于不指定。
fn check_model_key(model_key: Option<&str>) -> Result<Option<String>, PeerError> {
    check_short(
        model_key,
        MODEL_KEY_MAX_CHARS,
        codes::MODEL_KEY_INVALID,
        "model_key",
    )
}

/// 可选短字段的形状校验：空白等同于不指定，超长按 `code` 拒绝。
fn check_short(
    value: Option<&str>,
    max_chars: usize,
    code: &'static str,
    field: &str,
) -> Result<Option<String>, PeerError> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let chars = value.chars().count();
    if chars > max_chars {
        return Err(PeerError::new(
            code,
            format!("{field} must be at most {max_chars} characters, got {chars}"),
        ));
    }
    Ok(Some(value.to_owned()))
}

#[cfg(test)]
#[path = "create_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "create_target_tests.rs"]
mod target_tests;

#[cfg(test)]
#[path = "create_model_tests.rs"]
mod model_tests;
