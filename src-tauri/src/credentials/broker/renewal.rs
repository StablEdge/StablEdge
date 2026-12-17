//! 租约签发与续期：single-flight 轮转、CAS 提交与失败分类。

use super::*;

impl CredentialBroker {
    /// 签发一份满足 `minimum_ttl_secs` 的租约，必要时同步完成凭据轮转。
    ///
    /// 这是所有 DAB 访问的唯一凭据入口。
    pub async fn ensure_lease(&self, request: LeaseRequest) -> Result<CredentialLease, LeaseError> {
        let ttl = request.ttl();

        // 快路径：绝大多数请求走到这里就返回，不加续期锁、不做 IO。
        if let Some(lease) = self.try_existing_lease(&request, ttl).await? {
            return Ok(lease);
        }

        // 慢路径：串行化续期，使并发 N 个请求最多触发一次 refresh。
        let _renew = self.renew_lock.lock().await;

        // 二次确认：排在锁上等待期间，先到的那个请求很可能已经续好了。
        if let Some(lease) = self.try_existing_lease(&request, ttl).await? {
            return Ok(lease);
        }

        let stale = {
            let guard = self.session.read().await;
            let session = guard.as_ref().ok_or(LeaseError::NotAuthenticated)?;
            check_context(session, &request)?;
            session.clone()
        };

        self.renew(stale, ttl, request.scope).await
    }

    pub(super) async fn try_existing_lease(
        &self,
        request: &LeaseRequest,
        ttl: i64,
    ) -> Result<Option<CredentialLease>, LeaseError> {
        let now = jwt::now_secs();
        let guard = self.session.read().await;
        let session = guard.as_ref().ok_or(LeaseError::NotAuthenticated)?;
        check_context(session, request)?;
        self.ensure_not_invalidated(&session.auth_context_id)?;
        super::password_gate::check_password_gate(session, request.scope)?;
        // 用租约自己的 `satisfies` 判定，而不是在这里再写一遍 TTL 比较：两处独立
        // 实现一旦漂移，就会出现"broker 认为够新、消费方认为已过期"的分歧。
        let lease = session.to_lease(now, request.scope);
        if lease.satisfies(now, ttl) {
            return Ok(Some(lease));
        }
        Ok(None)
    }

    /// 在不持有状态锁的前提下完成轮转，再原子提交。
    pub(super) async fn renew(
        &self,
        stale: BrokerSession,
        ttl: i64,
        scope: TokenScope,
    ) -> Result<CredentialLease, LeaseError> {
        let ctx = stale.op_context();
        let now = jwt::now_secs();
        let mut working = stale.clone();
        // 提交 CAS 的基线。每次成功提交后必须前推，否则第二阶段会拿第一阶段之前
        // 的 refresh token 去比对，把自己刚写下的状态误判成"被别人改过"。
        let mut baseline = stale;

        // 步骤 1：必要时换用户 token。`switch_company` 要求一份**有效**的
        // user-first token，所以它必须先于步骤 2 完成。
        // 直接读 token 的 `exp`：空串与不可解析的 token 都会得到 0，从而触发刷新。
        let needs_user_refresh =
            jwt::remaining_secs(&working.user_access, now) < ttl.max(USER_TOKEN_RENEW_MARGIN_SECS);
        if needs_user_refresh {
            if working.refresh_token.is_empty() {
                return Err(LeaseError::SessionInvalid(
                    "no refresh token available".to_string(),
                ));
            }
            let refreshed = self
                .rotator
                .refresh(&working.refresh_token, &ctx)
                .await
                .map_err(classify_op_error)?;
            let flipped = working.apply_refresh(refreshed);

            // RT 已在服务端轮转，旧的立刻失效。必须先把新 RT 提交并落盘，再去做
            // 步骤 2——否则 `switch_company` 失败就会丢掉唯一有效的 RT，会话直接死
            // 掉且无法自愈。
            self.commit(&baseline, &mut working, ObserveOnly::RefreshOnly)
                .await?;
            baseline = working.clone();
            super::password_gate::announce_refresh_flip(flipped, working.must_change_password);
            // refresh 响应刚把标志置真：本次 `Effective` 申请到此为止（RT 已安全落盘）。
            super::password_gate::check_password_gate(&working, scope)?;
        }

        // 步骤 2：企业上下文需要用用户 token 换企业 token。
        //
        // 只要 user-first token 的调用方（列企业、切企业）跳过这一步：让它们因为
        // `switch_company` 失败（例如已被移出该企业）而拿不到 user token，会把用户
        // 锁死在一个连"换一家企业"都做不了的状态里。
        if working.is_company_scoped() && scope == TokenScope::Effective {
            if working.company_user_uuid.is_empty() {
                return Err(LeaseError::SessionInvalid(
                    "enterprise context is missing company_user_uuid".to_string(),
                ));
            }
            let switched = self
                .rotator
                .switch_company(
                    &working.user_access,
                    &working.company_user_uuid,
                    &working.company_uuid,
                    &ctx,
                )
                .await
                .map_err(classify_op_error)?;
            working.enterprise_access = switched.access_token;
            working.enterprise_expires_at = jwt::expires_at(&working.enterprise_access);
            working.company_uuid = switched.company_uuid;
        }

        // 轮转后仍不满足 TTL：说明服务端签发的 token 寿命短于调用方要求，或者本机
        // 时钟明显偏移。此时返回临时失败也比返回一份注定会在流中过期的租约好。
        //
        // 必须按**调用方要求的作用域**来量：企业上下文下 user token 仍然够新，并不
        // 说明企业 token 也够新，反之亦然。
        let now = jwt::now_secs();
        let remaining = working.to_lease(now, scope).remaining_secs(now);
        if remaining < ttl {
            return Err(LeaseError::Transient(format!(
                "renewed credential lives {remaining}s, below required {ttl}s"
            )));
        }

        let lease = self
            .commit(&baseline, &mut working, ObserveOnly::Full(scope))
            .await?;
        Ok(lease.expect("full commit always yields a lease"))
    }

    /// 把轮转结果原子写回。
    ///
    /// 提交前对 `(auth_context_id, refresh_token)` 做 CAS：我们在做网络 IO 期间没
    /// 有持有状态锁，会话可能已被登出 / 切账号替换。此时必须**丢弃**轮转结果，
    /// 而不是覆盖——否则刚登出的宿主会重新持有一份可用凭据。
    pub(super) async fn commit(
        &self,
        expected: &BrokerSession,
        working: &mut BrokerSession,
        scope: ObserveOnly,
    ) -> Result<Option<CredentialLease>, LeaseError> {
        let mut guard = self.session.write().await;
        let current = guard.as_ref().ok_or(LeaseError::NotAuthenticated)?;
        if current.auth_context_id != expected.auth_context_id {
            return Err(LeaseError::ContextChanged {
                requested: short(&expected.auth_context_id),
                active: short(&current.auth_context_id),
            });
        }
        if current.refresh_token != expected.refresh_token {
            return Err(LeaseError::Transient(
                "credential session changed during renewal".to_string(),
            ));
        }

        working.generation = self.next_generation();
        let persisted = working.persisted();
        // 先落盘再切内存：落盘失败时宿主仍持有旧会话，调用方收到明确失败并可重试。
        // 反过来做的话，新 RT 只存在于内存，进程一退出会话就无法恢复。
        self.sink
            .persist(&persisted)
            .map_err(|error| LeaseError::Transient(format!("persist credentials: {error}")))?;

        let now = jwt::now_secs();
        let lease = match scope {
            ObserveOnly::RefreshOnly => None,
            ObserveOnly::Full(token_scope) => Some(working.to_lease(now, token_scope)),
        };
        tracing::info!(
            "credential lease committed ctx={} gen={} company={} token_fp={} ttl={}s",
            short(&working.auth_context_id),
            working.generation,
            short(&working.company_uuid),
            jwt::fingerprint(working.effective_token()),
            working.effective_expires_at().saturating_sub(now),
        );
        *guard = Some(working.clone());
        Ok(lease)
    }
}

/// 一次提交是"仅落地刷新中间态"还是"完成并签发租约"。
#[derive(Debug, Clone, Copy)]
pub(super) enum ObserveOnly {
    RefreshOnly,
    /// 完成轮转并按给定作用域签发租约。
    Full(TokenScope),
}

pub(super) fn check_context(
    session: &BrokerSession,
    request: &LeaseRequest,
) -> Result<(), LeaseError> {
    if let Some(requested) = request.auth_context_id.as_deref() {
        if !requested.is_empty() && requested != session.auth_context_id {
            return Err(LeaseError::ContextChanged {
                requested: short(requested),
                active: short(&session.auth_context_id),
            });
        }
    }
    if let Some(requested) = request.company_uuid.as_deref() {
        if requested != session.company_uuid {
            return Err(LeaseError::ContextChanged {
                requested: short(requested),
                active: short(&session.company_uuid),
            });
        }
    }
    Ok(())
}

/// 把 userbackend 的失败翻译成租约错误分类。
///
/// 这一步决定调用方"该重试还是该回登录页"，因此不能笼统合并：
/// - 网络层失败 → 临时，重试可能成功；
/// - 403 + 4223（强制改密门禁，Q-91）→ 会话仍有效，只是改密前不放行，**先于** 4xx 判定；
/// - RT 被拒 / 重放 → 会话已死，重试永远失败，必须重新登录；
/// - 其它 4xx → 服务端明确拒绝了这份凭据，同样按会话失效处理；
/// - 5xx / 未知 → 临时。
pub(super) fn classify_op_error(error: OpError) -> LeaseError {
    if error.is_network() {
        return LeaseError::Transient(error.message);
    }
    if error.is_password_change_required() {
        return LeaseError::PasswordChangeRequired(format!(
            "code={} status={}: {}",
            error.business_code, error.http_status, error.message
        ));
    }
    if error.is_refresh_rejected() || error.is_client_rejected() {
        return LeaseError::SessionInvalid(format!(
            "code={} status={}: {}",
            error.business_code, error.http_status, error.message
        ));
    }
    LeaseError::Transient(format!(
        "code={} status={}: {}",
        error.business_code, error.http_status, error.message
    ))
}
