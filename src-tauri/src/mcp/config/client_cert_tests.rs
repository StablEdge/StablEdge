use super::super::client_cert_meta::{self, apply_row, status_row};
use super::*;
use crate::mcp::codes::LOCAL_MCP_CONFIG_INVALID;
use crate::mcp::constants_client_cert::{CLIENT_CERT_KEY, DANGER_REMOTE_CLIENT_CERT};
use crate::mcp::test_pki::{generate, s};
use crate::mcp::types::{
    McpCredentialInput, McpCredentialKind, McpCredentialSource, McpServerDraft,
};

fn remote() -> McpServerDraft {
    let mut draft = McpServerDraft::named("api");
    draft.transport = "http".into();
    draft.url = Some("https://mcp.example.com/mcp".into());
    draft
}

fn cert_row(cert: Option<&str>, key: Option<&str>) -> McpCredentialInput {
    McpCredentialInput {
        key: None,
        name: String::new(),
        kind: McpCredentialKind::ClientCert,
        value: None,
        cert_path: cert.map(str::to_owned),
        key_path: key.map(str::to_owned),
    }
}

#[test]
fn bundle_and_split_files_load_with_hashes() {
    let dir = tempfile::tempdir().unwrap();
    let pki = generate(dir.path());
    let bundle = cert_ref(s(&pki.client_bundle), None).unwrap();
    assert_eq!(bundle.cert_sha256.len(), 64);
    assert!(bundle.key_path.is_none() && bundle.key_sha256.is_none());
    let split = cert_ref(s(&pki.client_pem), Some(s(&pki.client_key))).unwrap();
    assert!(split.key_sha256.is_some());
    assert_ne!(split.cert_sha256, bundle.cert_sha256);
    assert!(verified_pem(&split).is_ok());
}

#[test]
fn reqwest_accepts_the_identity_and_rejects_a_mismatched_key() {
    let dir = tempfile::tempdir().unwrap();
    let pki = generate(dir.path());
    let good = cert_ref(s(&pki.client_pem), Some(s(&pki.client_key))).unwrap();
    let mut plan = crate::mcp::client::remote_plan::test_plan(&[]);
    plan.client_cert = Some(good);
    assert!(crate::mcp::client::http_client::build_client(&plan).is_ok());
    let stray = cert_ref(s(&pki.client_pem), Some(s(&pki.stray_key))).unwrap();
    plan.client_cert = Some(stray);
    let error = crate::mcp::client::http_client::build_client(&plan).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_CLIENT_CERT_INVALID);
}

#[test]
fn unsupported_files_get_explicit_codes() {
    let dir = tempfile::tempdir().unwrap();
    let pki = generate(dir.path());
    let missing = dir.path().join("nope.pem");
    let code = |cert: &str, key: Option<&str>| cert_ref(cert, key).unwrap_err().code;
    assert_eq!(code(s(&missing), None), LOCAL_MCP_CLIENT_CERT_UNREADABLE);
    assert_eq!(code("client.pem", None), LOCAL_MCP_CLIENT_CERT_UNREADABLE);
    assert_eq!(code(s(dir.path()), None), LOCAL_MCP_CLIENT_CERT_UNREADABLE);

    let encrypted = dir.path().join("enc.pem");
    std::fs::write(
        &encrypted,
        "-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----\n",
    )
    .unwrap();
    let pkcs12 = dir.path().join("client.p12");
    std::fs::write(&pkcs12, [0x30u8, 0x82, 0x01, 0x00, 0x02, 0x01, 0x03]).unwrap();
    let public = dir.path().join("pub.pem");
    std::fs::write(
        &public,
        "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
    )
    .unwrap();
    for bad in [&encrypted, &pkcs12, &public] {
        assert_eq!(code(s(bad), None), LOCAL_MCP_CLIENT_CERT_INVALID, "{bad:?}");
    }
    // 只有证书没有私钥、证书文件里已有私钥又另选私钥文件、私钥文件里没有私钥。
    assert_eq!(
        code(s(&pki.client_pem), None),
        LOCAL_MCP_CLIENT_CERT_INVALID
    );
    let doubled = code(s(&pki.client_bundle), Some(s(&pki.client_key)));
    assert_eq!(doubled, LOCAL_MCP_CLIENT_CERT_INVALID);
    let no_key = code(s(&pki.client_pem), Some(s(&pki.ca_pem)));
    assert_eq!(no_key, LOCAL_MCP_CLIENT_CERT_INVALID);
}

#[test]
fn errors_name_the_file_but_never_the_directory_or_content() {
    let dir = tempfile::tempdir().unwrap();
    let pki = generate(dir.path());
    let key_text = std::fs::read_to_string(&pki.client_key).unwrap();
    let error = cert_ref(s(&pki.client_key), None).unwrap_err();
    assert!(error.message.contains("client.key"), "{}", error.message);
    assert!(!error.message.contains(s(dir.path())));
    assert!(!error.message.contains(key_text.lines().nth(1).unwrap()));
    assert_eq!(
        format!("{:?}", read_pem(s(&pki.client_key)).unwrap()),
        "PemBytes(<redacted>)"
    );
}

#[test]
fn changed_files_are_rejected_at_connect_time() {
    let dir = tempfile::tempdir().unwrap();
    let pki = generate(dir.path());
    let saved = cert_ref(s(&pki.client_bundle), None).unwrap();
    let other_dir = dir.path().join("other");
    std::fs::create_dir(&other_dir).unwrap();
    let other = generate(&other_dir);
    std::fs::copy(&other.client_bundle, &pki.client_bundle).unwrap();
    let error = verified_pem(&saved).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_CLIENT_CERT_INVALID);
    assert!(error.message.contains("changed"), "{}", error.message);
}

#[test]
fn wipe_zeroes_buffers() {
    let mut buf = b"-----BEGIN PRIVATE KEY-----".to_vec();
    wipe(&mut buf);
    assert!(buf.iter().all(|b| *b == 0));
}

#[test]
fn saving_a_row_records_paths_hashes_and_file_source() {
    let dir = tempfile::tempdir().unwrap();
    let pki = generate(dir.path());
    let mut draft = remote();
    apply_row(&mut draft, &cert_row(Some(s(&pki.client_bundle)), None), 7).unwrap();
    let cert = draft.client_cert.clone().unwrap();
    assert_eq!(cert.cert_path, s(&pki.client_bundle));
    let meta = &draft.credentials[CLIENT_CERT_KEY];
    assert_eq!(meta.kind, McpCredentialKind::ClientCert);
    assert_eq!(meta.source, McpCredentialSource::File);
    assert_eq!(meta.updated_at_ms, Some(7));
    assert!(crate::mcp::config::validate_draft(&draft).is_ok());
    let config = serde_json::to_string(&draft).unwrap();
    assert!(
        !config.contains("PRIVATE KEY"),
        "PEM never lands in config_json"
    );

    let row = status_row(&draft).unwrap();
    assert_eq!(row.name, "client-bundle.pem");
    assert!(row.set);
    let hit = client_cert_meta::danger(&draft).unwrap();
    assert_eq!(hit.kind, DANGER_REMOTE_CLIENT_CERT);
    assert_eq!(hit.detail, "client-bundle.pem");

    // 只提交键、不选新文件：保留原引用与更新时间。
    let keep = McpCredentialInput {
        key: Some(CLIENT_CERT_KEY.into()),
        ..cert_row(None, None)
    };
    apply_row(&mut draft, &keep, 9).unwrap();
    assert_eq!(draft.client_cert, Some(cert));
    assert_eq!(draft.credentials[CLIENT_CERT_KEY].updated_at_ms, Some(7));
}

#[test]
fn client_certs_are_remote_only_and_never_carry_values() {
    let dir = tempfile::tempdir().unwrap();
    let pki = generate(dir.path());
    let mut local = McpServerDraft::named("gh");
    local.command = Some("npx".into());
    let row = cert_row(Some(s(&pki.client_bundle)), None);
    assert_eq!(
        apply_row(&mut local, &row, 1).unwrap_err().code,
        LOCAL_MCP_CONFIG_INVALID
    );
    let with_value = McpCredentialInput {
        value: Some("pem".into()),
        ..row.clone()
    };
    assert!(apply_row(&mut remote(), &with_value, 1).is_err());
    assert!(apply_row(&mut remote(), &cert_row(None, None), 1).is_err());

    let mut moved = remote();
    apply_row(&mut moved, &row, 1).unwrap();
    moved.transport = "stdio".into();
    moved.command = Some("npx".into());
    assert!(client_cert_meta::validate(&moved).is_err());
    let mut relative = remote();
    apply_row(&mut relative, &row, 1).unwrap();
    relative.client_cert.as_mut().unwrap().cert_path = "client.pem".into();
    assert!(client_cert_meta::validate(&relative).is_err());
    client_cert_meta::remove(&mut relative);
    assert!(relative.client_cert.is_none());
    assert!(!relative.credentials.contains_key(CLIENT_CERT_KEY));
}
