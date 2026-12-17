use super::ports::BoxFuture;
use super::*;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use std::sync::atomic::AtomicUsize;
use std::sync::Mutex as StdMutex;

mod context;
mod invalidation;
mod lifecycle;
mod password_change;
mod renewal;

/// 造一个 `exp` 为 `now + lifetime` 的 token。
fn token(tag: &str, lifetime: i64) -> String {
    let exp = jwt::now_secs() + lifetime;
    let payload = URL_SAFE_NO_PAD.encode(format!(r#"{{"exp":{exp},"tag":"{tag}"}}"#));
    format!("h.{payload}.s")
}

/// 一次成功 refresh 的脚本项；响应不带 `must_change_password`（旧 UB / 标志不变）。
fn refreshed(access_token: String, refresh_token: &str) -> RefreshResult {
    RefreshResult {
        access_token,
        refresh_token: refresh_token.into(),
        must_change_password: None,
    }
}

#[derive(Default)]
struct FakeRotator {
    refresh_calls: AtomicUsize,
    switch_calls: AtomicUsize,
    /// 每次 refresh 消费一个脚本项；耗尽后返回网络错误。
    refresh_script: StdMutex<Vec<Result<RefreshResult, OpError>>>,
    switch_script: StdMutex<Vec<Result<SwitchCompanyResult, OpError>>>,
    /// refresh 实际收到的 RT，用于验证轮转后没有重放旧值。
    seen_refresh_tokens: StdMutex<Vec<String>>,
    /// switch_company 实际收到的 user token。
    seen_user_tokens: StdMutex<Vec<String>>,
    /// 服务端登出实际收到的 RT。
    seen_logout_tokens: StdMutex<Vec<String>>,
    /// 令服务端登出失败，验证本地撤销不受其影响。
    logout_fails: std::sync::atomic::AtomicBool,
}

impl FakeRotator {
    fn with_refresh(mut items: Vec<Result<RefreshResult, OpError>>) -> Self {
        items.reverse();
        Self {
            refresh_script: StdMutex::new(items),
            ..Default::default()
        }
    }

    fn with_switch(mut self, mut items: Vec<Result<SwitchCompanyResult, OpError>>) -> Self {
        items.reverse();
        self.switch_script = StdMutex::new(items);
        self
    }
}

impl CredentialRotator for FakeRotator {
    fn refresh<'a>(
        &'a self,
        refresh_token: &'a str,
        _ctx: &'a OpContext,
    ) -> BoxFuture<'a, Result<RefreshResult, OpError>> {
        self.refresh_calls.fetch_add(1, Ordering::SeqCst);
        self.seen_refresh_tokens
            .lock()
            .unwrap()
            .push(refresh_token.to_string());
        let next = self.refresh_script.lock().unwrap().pop();
        Box::pin(async move {
            next.unwrap_or_else(|| {
                Err(OpError {
                    business_code: 0,
                    http_status: 0,
                    message: "refresh script exhausted".into(),
                })
            })
        })
    }

    fn switch_company<'a>(
        &'a self,
        user_access: &'a str,
        _company_user_uuid: &'a str,
        company_uuid: &'a str,
        _ctx: &'a OpContext,
    ) -> BoxFuture<'a, Result<SwitchCompanyResult, OpError>> {
        self.switch_calls.fetch_add(1, Ordering::SeqCst);
        self.seen_user_tokens
            .lock()
            .unwrap()
            .push(user_access.to_string());
        let next = self.switch_script.lock().unwrap().pop();
        let fallback_company = company_uuid.to_string();
        Box::pin(async move {
            next.unwrap_or(Ok(SwitchCompanyResult {
                access_token: token("ent-auto", 3600),
                company_uuid: fallback_company,
            }))
        })
    }

    fn logout<'a>(
        &'a self,
        _token: &'a str,
        refresh_token: &'a str,
        _ctx: &'a OpContext,
    ) -> BoxFuture<'a, Result<(), OpError>> {
        self.seen_logout_tokens
            .lock()
            .unwrap()
            .push(refresh_token.to_string());
        let fails = self.logout_fails.load(Ordering::SeqCst);
        Box::pin(async move {
            if fails {
                return Err(OpError {
                    business_code: 0,
                    http_status: 0,
                    message: "offline".into(),
                });
            }
            Ok(())
        })
    }
}

#[derive(Default)]
struct FakeSink {
    writes: StdMutex<Vec<PersistedSession>>,
    cleared: AtomicUsize,
    fail: std::sync::atomic::AtomicBool,
}

impl SessionSink for FakeSink {
    fn persist(&self, session: &PersistedSession) -> Result<(), String> {
        if self.fail.load(Ordering::SeqCst) {
            return Err("disk on fire".into());
        }
        self.writes.lock().unwrap().push(session.clone());
        Ok(())
    }

    fn clear(&self) {
        self.cleared.fetch_add(1, Ordering::SeqCst);
    }
}

fn init(user_lifetime: i64, ent_lifetime: i64) -> SessionInit {
    SessionInit {
        base_url: "https://api.example/api/v1".into(),
        backend_url: "https://api.example".into(),
        agent_backend_url: "https://dab.example".into(),
        device_id: "dev-1".into(),
        user_uuid: "user-1".into(),
        username: Some("alice".into()),
        user_access: token("user-0", user_lifetime),
        refresh_token: "rt-0".into(),
        refresh_expires_at: Some("2030-01-01T00:00:00Z".into()),
        enterprise_access: if ent_lifetime > 0 {
            token("ent-0", ent_lifetime)
        } else {
            String::new()
        },
        company_uuid: "company-1".into(),
        company_user_uuid: "cu-1".into(),
        must_change_password: false,
    }
}

fn broker(rotator: Arc<FakeRotator>, sink: Arc<FakeSink>) -> CredentialBroker {
    CredentialBroker::new(rotator, sink)
}
