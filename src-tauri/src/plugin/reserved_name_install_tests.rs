//! 保留名单只在安装 / 升级路径生效：Developer 被拒，Builtin 豁免，
//! 声称 Official 但未通过官方验签的包不会走到豁免分支。

use super::installer::{self, InstallError, InstallSource};
use super::manifest::ManifestError;
use super::pack::PluginPackService;
use super::registry::PluginRegistry;
use super::trust::PluginInstallAttribution;
use ed25519_dalek::SigningKey;
use std::fs;

const PAYLOAD_PATH: &str = "payload/resources/data.txt";
const ICON_PATH: &str = "payload/resources/icon.png";
const RESERVED_NAME: &str = "ＳｔａｂｌＥｄｇｅ 助手";
const ORDINARY_NAME: &str = "Reserved Name Probe";
const SIGNING_SEED: u8 = 11;

fn platform() -> &'static str {
    if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        "windows-x86_64"
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "macos-aarch64"
    } else if cfg!(target_os = "linux") {
        "linux-x86_64"
    } else {
        "macos-x86_64"
    }
}

fn source(name: &str) -> tempfile::TempDir {
    let root = tempfile::tempdir().expect("source");
    let payload = root.path().join("payload").join("resources");
    fs::create_dir_all(&payload).expect("payload");
    fs::write(payload.join("data.txt"), b"payload").expect("payload file");
    fs::write(
        root.path().join(ICON_PATH),
        super::icon_validate::png_bytes(200),
    )
    .expect("icon file");
    let manifest = serde_json::json!({
        "schema_version": 3,
        "plugin_id": "com.example.reserved-probe",
        "name": name,
        "version": "1.0.0",
        "minimum_app_version": "0.3.7",
        "icon": { "resource_id": "icon" },
        "contributions": {
            "resources": [
                { "id": "data", "path": PAYLOAD_PATH, "media_type": "text/plain" },
                { "id": "icon", "path": ICON_PATH, "media_type": "image/png" }
            ]
        },
        "platforms": [platform()],
        "files": {},
        "publisher": "test",
        "signature": ""
    });
    fs::write(
        root.path().join("plugin.json"),
        serde_json::to_vec_pretty(&manifest).expect("manifest json"),
    )
    .expect("manifest");
    root
}

fn signed(name: &str) -> Vec<u8> {
    let source = source(name);
    PluginPackService
        .build(source.path(), &SigningKey::from_bytes(&[SIGNING_SEED; 32]))
        .expect("pack")
        .bytes
}

fn install(bytes: &[u8], source: InstallSource) -> Result<(), InstallError> {
    let root = tempfile::tempdir().expect("install root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let attribution = PluginInstallAttribution::new("user".into(), "device".into());
    installer::install_zip_attributed(
        &registry,
        &root.path().join("plugins"),
        &root.path().join("plugindata"),
        &root.path().join("skills"),
        bytes,
        source,
        &attribution,
        None,
        false,
    )
    .map(|_| ())
}

fn install_builtin(bytes: &[u8]) -> Result<(), InstallError> {
    let root = tempfile::tempdir().expect("install root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    installer::install_builtin(
        &registry,
        &root.path().join("plugins"),
        &root.path().join("plugindata"),
        &root.path().join("skills"),
        bytes,
    )
    .map(|_| ())
}

#[test]
fn developer_install_rejects_reserved_name_variant() {
    let result = install(&signed(RESERVED_NAME), InstallSource::Developer);
    assert!(matches!(
        result,
        Err(InstallError::Manifest(ManifestError::ReservedName(_)))
    ));
}

#[test]
fn developer_install_accepts_ordinary_name() {
    assert!(install(&signed(ORDINARY_NAME), InstallSource::Developer).is_ok());
}

#[test]
fn builtin_install_is_exempt_from_reserved_names() {
    let source = source(RESERVED_NAME);
    let bytes = PluginPackService
        .build_unsigned(source.path())
        .expect("unsigned pack");
    assert!(install_builtin(&bytes).is_ok());
}

#[test]
fn claimed_official_without_official_signature_is_not_exempt() {
    let result = install(&signed(RESERVED_NAME), InstallSource::Official);
    assert!(matches!(
        result,
        Err(InstallError::Manifest(ManifestError::InvalidSignature))
    ));
}

#[test]
fn reserved_name_check_is_not_part_of_manifest_parse() {
    let bytes = signed(RESERVED_NAME);
    assert!(installer::manifest_from_zip(&bytes).is_ok());
}
