//! 测试用的临时 PKI（rcgen，只在内存与临时目录里）：一个 CA、一张 127.0.0.1 服务端证书、一张客户端
//! 证书。供客户端证书单测与 mTLS 冒烟共用；不落仓库，用完随临时目录删除。
//!
//! 本仓库的 rcgen 关了 `pem` feature，这里自己把 DER 包成 PEM（RFC 7468，每行 64 字符）。

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rcgen::{
    BasicConstraints, Certificate, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa,
    KeyPair,
};
use std::path::{Path, PathBuf};

const CA_NAME: &str = "se-mcp-test-ca";
const SERVER_HOST: &str = "127.0.0.1";
const CLIENT_NAME: &str = "se-mcp-test-client";
const PEM_LINE_LEN: usize = 64;
const LABEL_CERT: &str = "CERTIFICATE";
/// rcgen 的 `serialize_der` 是 PKCS#8。
const LABEL_KEY: &str = "PRIVATE KEY";

/// PEM 文件路径：`*_pem` 只含证书，`*_key` 只含私钥，`client_bundle` 证书 + 私钥同一文件。
pub struct TestPki {
    pub ca_pem: PathBuf,
    pub server_pem: PathBuf,
    pub server_key: PathBuf,
    pub client_pem: PathBuf,
    pub client_key: PathBuf,
    pub client_bundle: PathBuf,
    /// 另一把与客户端证书不配对的私钥。
    pub stray_key: PathBuf,
    pub ca_text: String,
}

/// DER → PEM 文本。
pub fn pem(label: &str, der: &[u8]) -> String {
    let body = STANDARD.encode(der);
    let mut out = format!("-----BEGIN {label}-----\n");
    for chunk in body.as_bytes().chunks(PEM_LINE_LEN) {
        out.push_str(std::str::from_utf8(chunk).expect("base64 is ascii"));
        out.push('\n');
    }
    out.push_str(&format!("-----END {label}-----\n"));
    out
}

fn cert_pem(cert: &Certificate) -> String {
    pem(LABEL_CERT, cert.der())
}

fn key_pem(key: &KeyPair) -> String {
    pem(LABEL_KEY, &key.serialize_der())
}

fn write(dir: &Path, name: &str, text: &str) -> PathBuf {
    let path = dir.join(name);
    std::fs::write(&path, text).expect("write pem");
    path
}

fn leaf(
    names: Vec<String>,
    purpose: ExtendedKeyUsagePurpose,
    ca: &Certificate,
    ca_key: &KeyPair,
) -> (Certificate, KeyPair) {
    let key = KeyPair::generate().expect("leaf key");
    let mut params = CertificateParams::new(names).expect("leaf params");
    params
        .distinguished_name
        .push(DnType::CommonName, CLIENT_NAME);
    params.extended_key_usages = vec![purpose];
    let cert = params.signed_by(&key, ca, ca_key).expect("leaf cert");
    (cert, key)
}

/// 在 `dir` 下生成整套证书。
pub fn generate(dir: &Path) -> TestPki {
    let ca_key = KeyPair::generate().expect("ca key");
    let mut ca_params = CertificateParams::new(Vec::<String>::new()).expect("ca params");
    ca_params
        .distinguished_name
        .push(DnType::CommonName, CA_NAME);
    ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    let ca = ca_params.self_signed(&ca_key).expect("ca cert");
    let (server, server_key) = leaf(
        vec![SERVER_HOST.to_owned()],
        ExtendedKeyUsagePurpose::ServerAuth,
        &ca,
        &ca_key,
    );
    let (client, client_key) = leaf(
        Vec::new(),
        ExtendedKeyUsagePurpose::ClientAuth,
        &ca,
        &ca_key,
    );
    let stray = KeyPair::generate().expect("stray key");
    let client_cert_pem = cert_pem(&client);
    let client_key_pem = key_pem(&client_key);
    TestPki {
        ca_pem: write(dir, "ca.pem", &cert_pem(&ca)),
        server_pem: write(dir, "server.pem", &cert_pem(&server)),
        server_key: write(dir, "server.key", &key_pem(&server_key)),
        client_pem: write(dir, "client.pem", &client_cert_pem),
        client_key: write(dir, "client.key", &client_key_pem),
        client_bundle: write(
            dir,
            "client-bundle.pem",
            &format!("{client_cert_pem}{client_key_pem}"),
        ),
        stray_key: write(dir, "stray.key", &key_pem(&stray)),
        ca_text: cert_pem(&ca),
    }
}

/// 路径转 `&str`（临时目录都是合法 UTF-8）。
pub fn s(path: &Path) -> &str {
    path.to_str().expect("utf-8 temp path")
}
