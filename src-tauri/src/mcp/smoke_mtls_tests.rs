//! 远程 mTLS 客户端证书冒烟（`#[ignore]`，需要本机 Python）：夹具改说 https 并要求客户端证书，
//! Streamable HTTP 与旧 HTTP+SSE 各走一遍——不带证书握手失败、保存证书后（指纹变、确认卡多一条
//! `remote_client_cert`）重新信任即可连通、证书文件被改动后拒绝连接。
//!
//! 证书由 [`super::test_pki`] 在临时目录里现生成；夹具的服务端证书由测试 CA 签发，测试 CA 只经
//! `#[cfg(test)]` 的 [`super::client::remote_plan::test_roots`] 加进信任根。运行方式同
//! [`super::smoke_sse_tests`]（模块过滤改成 `mcp::smoke_mtls`）。

use super::client::remote_plan::test_roots;
use super::codes::LOCAL_MCP_CLIENT_CERT_INVALID;
use super::constants_client_cert::DANGER_REMOTE_CLIENT_CERT;
use super::smoke_http_support::{
    setup_remote, FixtureOptions, HttpSmoke, TRANSPORT_HTTP, TRANSPORT_SSE,
};
use super::smoke_support::{logged, smoke_python};
use super::test_pki::{generate, s as path_str, TestPki};
use super::types_credentials::{McpCredentialInput, McpCredentialKind};
use std::path::Path;

const TOOL_COUNT: u32 = 3;
const EVENT_HANDSHAKE_FAILED: &str = "tls_handshake_failed";
const EVENT_CLIENT_CERT: &str = "tls_client_cert";
/// 冒烟改写证书文件时追加的内容（只要让 SHA-256 变化即可）。
const TAMPER_SUFFIX: &[u8] = b"\n";

fn mtls_options(pki: &TestPki, legacy_sse: bool) -> FixtureOptions {
    FixtureOptions {
        legacy_sse,
        mtls: Some([
            pki.server_pem.clone(),
            pki.server_key.clone(),
            pki.ca_pem.clone(),
        ]),
        ..FixtureOptions::STREAMABLE
    }
}

fn cert_row(cert: &Path, key: Option<&Path>) -> McpCredentialInput {
    McpCredentialInput {
        key: None,
        name: String::new(),
        kind: McpCredentialKind::ClientCert,
        value: None,
        cert_path: Some(path_str(cert).to_owned()),
        key_path: key.map(|k| path_str(k).to_owned()),
    }
}

/// 保存证书 → 确认卡出现客户端证书风险项、指纹变化 → 按新指纹重新信任。
async fn save_cert_and_retrust(s: &HttpSmoke, row: McpCredentialInput) {
    let before = s.before_trust.trust_card.fingerprint.clone();
    s.service
        .save_credentials(s.server_id.clone(), vec![row], vec![])
        .await
        .expect("save client cert");
    let detail = s
        .service
        .get_server(s.server_id.clone())
        .await
        .expect("detail");
    assert_ne!(detail.trust_card.fingerprint, before);
    assert!(
        detail
            .trust_card
            .dangers
            .iter()
            .any(|d| d.kind == DANGER_REMOTE_CLIENT_CERT),
        "{:?}",
        detail.trust_card.dangers
    );
    s.service
        .trust_server(s.server_id.clone(), detail.trust_card.fingerprint.clone())
        .await
        .expect("retrust");
}

async fn run(transport: &str, legacy_sse: bool, separate_key: bool) {
    let Some(python) = smoke_python() else { return };
    let pki_dir = tempfile::tempdir().expect("pki dir");
    let pki = generate(pki_dir.path());
    test_roots::trust_pem(pki.ca_text.as_bytes());
    let s = setup_remote(&python, &mtls_options(&pki, legacy_sse), None, transport).await;

    // 没有客户端证书：夹具在 TLS 握手阶段就拒绝。
    let denied = s.service.test_connection(s.server_id.clone()).await;
    assert!(!denied.ok);
    assert!(logged(&s.fixture.log, "event", EVENT_HANDSHAKE_FAILED));

    let row = if separate_key {
        cert_row(&pki.client_pem, Some(&pki.client_key))
    } else {
        cert_row(&pki.client_bundle, None)
    };
    save_cert_and_retrust(&s, row).await;
    let test = s.service.test_connection(s.server_id.clone()).await;
    assert!(test.ok, "test connection failed: {:?}", test.error);
    assert_eq!(test.tool_count, TOOL_COUNT);
    assert!(logged(&s.fixture.log, "event", EVENT_CLIENT_CERT));

    // 保存后证书文件被改动：哈希对不上，不发任何请求就拒绝。
    let tampered = if separate_key {
        &pki.client_pem
    } else {
        &pki.client_bundle
    };
    let mut bytes = std::fs::read(tampered).expect("read cert");
    bytes.extend_from_slice(TAMPER_SUFFIX);
    std::fs::write(tampered, bytes).expect("tamper cert");
    let refused = s.service.test_connection(s.server_id.clone()).await;
    assert!(!refused.ok);
    let error = refused.error.expect("cert error");
    assert_eq!(error.code, LOCAL_MCP_CLIENT_CERT_INVALID, "{error:?}");
    assert!(!error.message.contains("PRIVATE KEY"), "{}", error.message);
    s.finish().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_mtls_streamable_http_with_bundle() {
    run(TRANSPORT_HTTP, false, false).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_mtls_streamable_http_with_separate_key() {
    run(TRANSPORT_HTTP, false, true).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local python: set SE_MCP_SMOKE_PYTHON"]
async fn smoke_mtls_legacy_sse_with_bundle() {
    run(TRANSPORT_SSE, true, false).await;
}
