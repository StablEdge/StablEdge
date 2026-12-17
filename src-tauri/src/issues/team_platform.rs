//! 登记点（me-strip [registry]，Q-604 乙）：任务双向同步（`issues::sync`）与外部任务平台的接入面
//! （`issues::platform` 里的接入、比对、回写、审批、审计、调度）只属于团队版，StablEdge Me 档不编。
//! 两种形态都编的宿主启动、接单与命令核心经这里接团队版那一侧；Me 档这里是空实现：不起同步轮询与
//! 来源调度，接受待接入时不接同步，外部审批没有审计积压。

use std::path::Path;

use rusqlite::Connection;

use crate::issues::codes::IssueResult;
use crate::issues::intake::types::{IntakeAcceptInput, IntakeSource};
use crate::issues::sync_shared::route::IssueSyncRoute;

/// 起后台循环：任务双向同步（41-4，运行时轮询、启动补拉）与 CLI 来源调度（0.4.7 P5，全量比对 +
/// 回写）。没有启用的平台或绑定时每轮只读一次绑定表。必须在 `AppState` 注册之后调用。
pub fn spawn() {
    #[cfg(not(feature = "me"))]
    {
        crate::issues::sync::runner::spawn();
        crate::issues::platform::scheduler::spawn();
    }
}

/// 接受一条待接入时团队版要接上的同步（与建任务同一事务）。Me 档 [`on_accept`] 不读这些字段。
#[cfg_attr(feature = "me", allow(dead_code))]
pub struct AcceptSync<'a> {
    pub issue_id: &'a str,
    pub intake_id: &'a str,
    pub source: IntakeSource,
    /// 待接入的来源链接（网页 / API 地址）。
    pub link: &'a str,
    pub reply_to: Option<&'a str>,
    pub now: i64,
}

/// 本人接受（`intake::decide::accept`）：Q307 外部接单默认路由（唯一调用点）→ Q302 收养（先路由、
/// 后收养）→ 0.4.7 外部平台条目接上同步。
pub fn on_accept(
    conn: &Connection,
    ctx: &AcceptSync<'_>,
    input: &IntakeAcceptInput,
) -> IssueResult<()> {
    #[cfg(not(feature = "me"))]
    {
        use crate::issues::sync::route_defaults::{for_intake_accept, IntakeRouteCtx};
        let route_ctx = IntakeRouteCtx {
            issue_id: ctx.issue_id,
            source: ctx.source,
            link: ctx.link,
            reply_to: ctx.reply_to,
        };
        for_intake_accept(conn, &route_ctx, input, ctx.now)?;
        adopt_and_bind(conn, ctx, input.sync_routes.as_deref())?;
    }
    #[cfg(feature = "me")]
    let _ = (conn, ctx, input);
    Ok(())
}

/// 交给 Agent（`intake::external_accept::accept`）：只认本人接入前明确选的同步平台，不套默认值；
/// 没选路由就不收养（不会出现有映射、没路由而冻住）。
pub fn on_handoff(
    conn: &Connection,
    ctx: &AcceptSync<'_>,
    chosen: Option<&[IssueSyncRoute]>,
) -> IssueResult<()> {
    #[cfg(not(feature = "me"))]
    {
        if let Some(chosen) = chosen {
            crate::issues::sync::routes::validate_and_replace(conn, ctx.issue_id, chosen, ctx.now)?;
        }
        adopt_and_bind(conn, ctx, chosen)?;
    }
    #[cfg(feature = "me")]
    let _ = (conn, ctx, chosen);
    Ok(())
}

/// Agent 新建待接入时的同步路由建议（Q307，`intake::agent_route`）：传了 `sync_to` 按传的（不合法报
/// `ISSUE_SYNC_ROUTE_INVALID`），没传跟随父任务。Me 档没有同步平台，恒为空。
pub fn agent_create_routes(
    conn: &Connection,
    sync_to: Option<&str>,
    origin_thread: &str,
) -> IssueResult<Vec<IssueSyncRoute>> {
    #[cfg(not(feature = "me"))]
    {
        Ok(crate::issues::sync::route_defaults::for_agent_create(
            conn,
            sync_to,
            origin_thread,
        )?)
    }
    #[cfg(feature = "me")]
    {
        let _ = (conn, sync_to, origin_thread);
        Ok(Vec::new())
    }
}

/// 本人接入 Agent 建的待接入（`intake::agent_accept`）：本人改过的路由优先，否则用新建时的建议，
/// 写进 `issue_sync_route`。Me 档不写。
pub fn on_agent_accept(
    conn: &Connection,
    issue_id: &str,
    chosen: Option<&[IssueSyncRoute]>,
    suggested: &[IssueSyncRoute],
    now: i64,
) -> IssueResult<()> {
    #[cfg(not(feature = "me"))]
    crate::issues::sync::route_defaults::for_agent_accept(conn, issue_id, chosen, suggested, now)?;
    #[cfg(feature = "me")]
    let _ = (conn, issue_id, chosen, suggested, now);
    Ok(())
}

#[cfg(not(feature = "me"))]
fn adopt_and_bind(
    conn: &Connection,
    ctx: &AcceptSync<'_>,
    chosen: Option<&[IssueSyncRoute]>,
) -> IssueResult<()> {
    crate::issues::sync::adopt::adopt_on_accept(
        conn,
        ctx.issue_id,
        ctx.source,
        ctx.link,
        ctx.reply_to,
        ctx.now,
    )?;
    crate::issues::platform::ext_accept::bind_on_accept(
        conn,
        ctx.issue_id,
        ctx.intake_id,
        ctx.source,
        chosen,
        ctx.now,
    )?;
    Ok(())
}

/// 外部审批的审计行与上下文包积压（0.4.7 P11，只读，不动队列）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AuditBacklog {
    /// 还没发完的审计行（含 4501 挂起、账号 / 企业对不上暂不发的）。
    pub audit: i64,
    /// 还留在本机等上传的上下文包。
    pub context: i64,
    /// 这些包在本机占的字节数（gzip 后）。
    pub context_bytes: i64,
    /// 因 4501（未实名）挂起的审计行 + 上下文包的条数。
    pub blocked_real_name: i64,
}

/// 读积压。没有任务库（新账号）时全 0；Me 档没有外部审批，恒为全 0。
pub fn audit_backlog(user_root: &Path) -> IssueResult<AuditBacklog> {
    #[cfg(not(feature = "me"))]
    {
        use crate::issues::platform::ext_context_prepare::open_store;
        use crate::issues::platform::{ext_audit_queue as queue, ext_context_store as context};
        if !user_root
            .join(crate::issues::constants::ISSUES_DB_FILE)
            .exists()
        {
            return Ok(AuditBacklog::default());
        }
        let conn = open_store(user_root)?;
        let audit = queue::counts(&conn)?;
        let contexts = context::counts(&conn)?;
        Ok(AuditBacklog {
            audit: audit.pending,
            context: contexts.pending,
            context_bytes: contexts.bytes,
            blocked_real_name: audit.blocked_real_name + contexts.blocked_real_name,
        })
    }
    #[cfg(feature = "me")]
    {
        let _ = user_root;
        Ok(AuditBacklog::default())
    }
}
