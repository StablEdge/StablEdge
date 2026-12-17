//! [`super::smoke_tests`] 的夹具与辅助：找 Python、读夹具日志、查进程存活、拼网关请求、
//! 走一遍「新增 → 启用 → 信任 → 测试连接」得到就绪的服务器。

use super::codes::{LOCAL_MCP_DISABLED, LOCAL_MCP_UNTRUSTED};
use super::gateway_types::CallRequest;
use super::service::McpService;
use super::types::{McpServerDraft, McpServerStatus};
use crate::security::keyring::ApiKeyStore;
use crate::state::{AccountScope, AccountScopeSnapshot};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

const PYTHON_ENV: &str = "SE_MCP_SMOKE_PYTHON";
const FIXTURE_SEGMENTS: &[&str] = &["tests", "fixtures", "mcp_smoke_server.py"];
pub(super) const SERVER_NAME: &str = "smoke";
const FIXTURE_SERVER_NAME: &str = "se-smoke";
const FIXTURE_PROTOCOL: &str = "2025-11-25";
const THREAD_ID: &str = "smoke-thread";
const KEYRING_SERVICE: &str = "stabledge-test-mcp-smoke";
const TOOL_COUNT: u32 = 4;
pub(super) const WAIT_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const POLL_INTERVAL: Duration = Duration::from_millis(100);

/// 冒烟用的 Python：环境变量完全未设置时跳过（返回 `None`）；设置了但不是文件时 panic——
/// 显式要跑冒烟却指错路径，不能静默跳过让 `--ignored` 看起来全绿。
pub(super) fn smoke_python() -> Option<PathBuf> {
    let Some(raw) = std::env::var_os(PYTHON_ENV) else {
        eprintln!("skip mcp smoke: {PYTHON_ENV} is not set");
        return None;
    };
    Some(require_file(PathBuf::from(raw)))
}

fn require_file(path: PathBuf) -> PathBuf {
    assert!(
        path.is_file(),
        "{PYTHON_ENV}={} is not a file; fix the path or unset it to skip the smoke tests",
        path.display()
    );
    path
}

pub(super) fn canonical(tool: &str) -> String {
    format!("mcp__{SERVER_NAME}__{tool}")
}

pub(super) fn log_entries(path: &Path) -> Vec<Value> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect()
}

pub(super) fn logged(path: &Path, key: &str, value: &str) -> bool {
    log_entries(path).iter().any(|entry| entry[key] == value)
}

pub(super) async fn wait_until(what: &str, mut check: impl FnMut() -> bool) {
    let deadline = Instant::now() + WAIT_TIMEOUT;
    while !check() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

/// 进程仍在运行（能打开且退出码为 `STILL_ACTIVE`）。
pub(super) fn process_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    // SAFETY: 只查询；句柄在本函数内关闭。
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code = 0u32;
        let ok = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        ok != 0 && code == STILL_ACTIVE as u32
    }
}

pub(super) fn request(
    call_id: &str,
    tool: &str,
    arguments: Value,
    approval: Option<(&str, &str)>,
) -> CallRequest {
    let mut body = json!({
        "call_id": call_id, "name": canonical(tool), "thread_id": THREAD_ID, "arguments": arguments,
    });
    if let Some((approval_id, decision)) = approval {
        body["approval"] = json!({"approval_id": approval_id, "decision": decision});
    }
    serde_json::from_value(body).expect("call request")
}

pub(super) async fn call(service: &McpService, request: CallRequest) -> Value {
    serde_json::to_value(service.call(request).await).expect("call response")
}

/// 第一次调用拿确认卡；返回卡片里的 `approval_id`。
pub(super) async fn approval_id(
    service: &McpService,
    call_id: &str,
    tool: &str,
    args: &Value,
) -> String {
    let card = call(service, request(call_id, tool, args.clone(), None)).await;
    assert_eq!(card["status"], "approval_required", "{card}");
    card["approval"]["approval_id"]
        .as_str()
        .expect("approval id")
        .to_owned()
}

/// 有人值守的完整一轮：出卡 → 用户选 `choice` → 执行。
pub(super) async fn call_with_choice(
    service: &McpService,
    call_id: &str,
    tool: &str,
    args: Value,
    choice: &str,
) -> Value {
    let id = approval_id(service, call_id, tool, &args).await;
    call(
        service,
        request(call_id, tool, args, Some((id.as_str(), choice))),
    )
    .await
}

pub(super) struct Smoke {
    pub service: Arc<McpService>,
    pub server_id: String,
    pub log: PathBuf,
    pub variant: PathBuf,
    _root: tempfile::TempDir,
}

fn draft_for(python: &Path, log: &Path, variant: &Path) -> McpServerDraft {
    let fixture = FIXTURE_SEGMENTS
        .iter()
        .fold(PathBuf::from(env!("CARGO_MANIFEST_DIR")), |dir, seg| {
            dir.join(seg)
        });
    let mut draft = McpServerDraft::named(SERVER_NAME);
    draft.command = Some(python.to_string_lossy().into_owned());
    draft.args = vec![
        fixture.to_string_lossy().into_owned(),
        "--log".into(),
        log.to_string_lossy().into_owned(),
        "--variant-file".into(),
        variant.to_string_lossy().into_owned(),
    ];
    draft
}

/// 冒烟专用账号作用域下的服务（用户目录在 `root` 下，钥匙串用测试专用 service 名）。
pub(super) fn new_service(root: &Path) -> Arc<McpService> {
    let scope = Arc::new(AccountScope::new(AccountScopeSnapshot {
        auth_tenant_id: "smoke-tenant".into(),
        tenant_id: "smoke-tenant".into(),
        principal_key: "p2_smoke".into(),
        user_id: "smoke-user".into(),
        user_hash: "smoke-hash".into(),
        user_root: root.join("user"),
        ..Default::default()
    }));
    let keyring = Arc::new(ApiKeyStore::new(KEYRING_SERVICE.to_owned()));
    Arc::new(McpService::new(keyring, scope))
}

/// 新增（默认停用）→ 启用（待信任）→ 按确认卡指纹信任 → 测试连接就绪。
pub(super) async fn setup(python: &Path) -> Smoke {
    let root = tempfile::tempdir().expect("temp root");
    let service = new_service(root.path());
    let log = root.path().join("fixture-log.jsonl");
    let variant = root.path().join("variant.txt");

    let created = service
        .upsert_server(None, draft_for(python, &log, &variant))
        .await
        .expect("upsert");
    let server_id = created.record.id.clone();
    assert!(!created.record.enabled, "new servers start disabled");
    assert_eq!(created.summary.status, McpServerStatus::Disabled);
    let refused = service.test_connection(server_id.clone()).await;
    assert_eq!(
        refused.error.map(|e| e.code),
        Some(LOCAL_MCP_DISABLED.to_owned())
    );

    let enabled = service
        .set_enabled(server_id.clone(), true)
        .await
        .expect("enable");
    assert_eq!(enabled.status, McpServerStatus::Untrusted);
    let refused = service.test_connection(server_id.clone()).await;
    assert_eq!(
        refused.error.map(|e| e.code),
        Some(LOCAL_MCP_UNTRUSTED.to_owned())
    );

    let fingerprint = created.trust_card.fingerprint.clone();
    assert!(
        fingerprint.is_some(),
        "trust card carries the launch fingerprint"
    );
    let trusted = service
        .trust_server(server_id.clone(), fingerprint.clone())
        .await
        .expect("trust");
    assert_eq!(trusted.trusted_fingerprint, fingerprint);
    assert_eq!(trusted.summary.status, McpServerStatus::Idle);

    let test = service.test_connection(server_id.clone()).await;
    assert!(test.ok, "test connection failed: {:?}", test.error);
    assert_eq!(test.tool_count, TOOL_COUNT);
    assert_eq!(test.protocol_version.as_deref(), Some(FIXTURE_PROTOCOL));
    assert_eq!(
        test.server_info.and_then(|i| i.name).as_deref(),
        Some(FIXTURE_SERVER_NAME)
    );
    Smoke {
        service,
        server_id,
        log,
        variant,
        _root: root,
    }
}
