//! [`super::smoke_http_tests`] / [`super::smoke_sse_tests`] 的夹具：起本机 HTTP 夹具进程（`127.0.0.1:<随机端口>`）、
//! 按导入流程（明文请求头值进钥匙串）新增远程服务器、启用、信任。
//!
//! 夹具端口不是 443 且是 http 回环：只有 MCP 出站档案允许，默认档案仍然拒绝（见
//! `security/outbound_mcp_tests.rs`）。冒烟固定 `noSystemProxy`，避免本机系统代理截走回环请求。

use super::service::McpService;
use super::smoke_support::{new_service, SERVER_NAME};
use super::types::{McpServerDetail, McpServerStatus};
use serde_json::json;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;

const FIXTURE_SEGMENTS: &[&str] = &["tests", "fixtures", "mcp_http_smoke_server.py"];
const PORT_LINE_PREFIX: &str = "PORT ";
const ENDPOINT_PATH: &str = "/mcp";
/// 旧 HTTP+SSE 模式下夹具的事件流地址（Streamable POST 到这里会得到 405）。
const LEGACY_SSE_PATH: &str = "/sse";
const SCHEME_HTTP: &str = "http";
const SCHEME_HTTPS: &str = "https";
pub(super) const TRANSPORT_HTTP: &str = "http";
pub(super) const TRANSPORT_SSE: &str = "sse";
pub(super) const TOKEN: &str = "tok-smoke-7c1f9e";
pub(super) const CUSTOM_HEADER: &str = "X-Smoke-Tag";
pub(super) const CUSTOM_HEADER_VALUE: &str = "tag-smoke-51ab";

/// 夹具进程；drop 时按 PID（`Child::kill`）结束。
pub(super) struct Fixture {
    child: Child,
    pub url: String,
    pub log: PathBuf,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// 夹具参数：`require_token` 时每个请求都要 `Authorization: Bearer <TOKEN>`；
/// `legacy_sse` 时夹具只说旧 HTTP+SSE，`endpoint_cross_origin` 让 endpoint 事件指向别的源。
pub(super) struct FixtureOptions {
    pub require_token: bool,
    pub discover_http400: bool,
    pub legacy_sse: bool,
    pub endpoint_cross_origin: bool,
    /// 双向 TLS：(服务端证书, 服务端私钥, 签发客户端证书的 CA)，夹具改说 https。
    pub mtls: Option<[PathBuf; 3]>,
}

impl FixtureOptions {
    /// Streamable HTTP、不要 token（其余组合用结构体更新语法在此基础上改）。
    pub const STREAMABLE: Self = Self {
        require_token: false,
        discover_http400: false,
        legacy_sse: false,
        endpoint_cross_origin: false,
        mtls: None,
    };
}

pub(super) fn start_fixture(python: &Path, root: &Path, options: &FixtureOptions) -> Fixture {
    let script = FIXTURE_SEGMENTS
        .iter()
        .fold(PathBuf::from(env!("CARGO_MANIFEST_DIR")), |dir, seg| {
            dir.join(seg)
        });
    let log = root.join("http-fixture-log.jsonl");
    let mut command = Command::new(python);
    command.arg(script).arg("--log").arg(&log);
    if options.require_token {
        command.args(["--require-token", TOKEN]);
    }
    if options.discover_http400 {
        command.args(["--discover", "http400"]);
    }
    if options.legacy_sse {
        command.arg("--legacy-sse");
    }
    if options.endpoint_cross_origin {
        command.arg("--endpoint-cross-origin");
    }
    if let Some([cert, key, ca]) = &options.mtls {
        command
            .arg("--tls-cert")
            .arg(cert)
            .arg("--tls-key")
            .arg(key);
        command.arg("--client-ca").arg(ca);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn http fixture");
    let stdout = child.stdout.take().expect("fixture stdout");
    let mut line = String::new();
    BufReader::new(stdout)
        .read_line(&mut line)
        .expect("fixture port line");
    let port: u16 = line
        .trim()
        .strip_prefix(PORT_LINE_PREFIX)
        .and_then(|p| p.parse().ok())
        .unwrap_or_else(|| panic!("unexpected fixture output: {line:?}"));
    let scheme = if options.mtls.is_some() {
        SCHEME_HTTPS
    } else {
        SCHEME_HTTP
    };
    let path = if options.legacy_sse {
        LEGACY_SSE_PATH
    } else {
        ENDPOINT_PATH
    };
    Fixture {
        child,
        url: format!("{scheme}://127.0.0.1:{port}{path}"),
        log,
    }
}

/// 请求头的导入文本：`token = None` 时不带 Authorization。
pub(super) fn import_text(url: &str, token: Option<&str>, transport: &str) -> String {
    let mut headers = json!({ CUSTOM_HEADER: CUSTOM_HEADER_VALUE });
    if let Some(token) = token {
        headers["Authorization"] = json!(format!("Bearer {token}"));
    }
    json!({"mcpServers": {SERVER_NAME: {
        "type": transport,
        "url": url,
        "headers": headers,
        "stabledge": {"noSystemProxy": true},
    }}})
    .to_string()
}

pub(super) struct HttpSmoke {
    pub service: Arc<McpService>,
    pub server_id: String,
    /// 信任前的详情（确认卡、密钥状态）。
    pub before_trust: McpServerDetail,
    pub fixture: Fixture,
    _root: tempfile::TempDir,
}

impl HttpSmoke {
    /// 停连接并删除服务器（连同钥匙串里的请求头密钥）。
    pub async fn finish(self) {
        self.service.stop_all().await;
        self.service
            .delete_server(self.server_id.clone())
            .await
            .expect("delete smoke server");
    }
}

/// 导入（请求头值移入钥匙串）→ 启用 → 按确认卡指纹信任；不做测试连接，由用例自己断言结果。
pub(super) async fn setup_http(
    python: &Path,
    options: &FixtureOptions,
    token: Option<&str>,
) -> HttpSmoke {
    setup_remote(python, options, token, TRANSPORT_HTTP).await
}

/// 同 [`setup_http`]，配置里的 `type` 由 `transport` 指定（`http` / `sse`）。
pub(super) async fn setup_remote(
    python: &Path,
    options: &FixtureOptions,
    token: Option<&str>,
    transport: &str,
) -> HttpSmoke {
    let root = tempfile::tempdir().expect("temp root");
    let fixture = start_fixture(python, root.path(), options);
    let service = new_service(root.path());
    let imported = service
        .commit_import(import_text(&fixture.url, token, transport), None)
        .await
        .expect("import");
    assert_eq!(imported.len(), 1);
    let server_id = imported[0].id.clone();
    assert_eq!(imported[0].transport, transport);
    let enabled = service
        .set_enabled(server_id.clone(), true)
        .await
        .expect("enable");
    assert_eq!(enabled.status, McpServerStatus::Untrusted);
    let before_trust = service.get_server(server_id.clone()).await.expect("detail");
    service
        .trust_server(
            server_id.clone(),
            before_trust.trust_card.fingerprint.clone(),
        )
        .await
        .expect("trust");
    HttpSmoke {
        service,
        server_id,
        before_trust,
        fixture,
        _root: root,
    }
}
