//! JS 打包脚本签的带 `ui` 清单，Rust 必须能验签：两端签名字节逐字节一致。
//! 夹具由 `scripts/plugin-ui-signing-fixtures.mjs` 用临时测试密钥生成，私钥不落盘。

use super::*;
use ed25519_dalek::VerifyingKey;

const TEST_PUBLIC_KEY_HEX: &str = include_str!("fixtures/ui_signing_test_key.hex");
const V2_FIXTURE: &str = include_str!("fixtures/ui_signing_v2.json");
const V3_FIXTURE: &str = include_str!("fixtures/ui_signing_v3.json");
const ED25519_KEY_BYTES: usize = 32;
const HEX_RADIX: u32 = 16;

fn test_key() -> VerifyingKey {
    let hex = TEST_PUBLIC_KEY_HEX.trim();
    let bytes: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&hex[index..index + 2], HEX_RADIX).unwrap())
        .collect();
    let raw: [u8; ED25519_KEY_BYTES] = bytes.try_into().expect("ed25519 公钥应为 32 字节");
    VerifyingKey::from_bytes(&raw).unwrap()
}

#[test]
fn js_signed_ui_manifests_verify_in_rust() {
    for (fixture, version, theme) in [
        (V2_FIXTURE, 2, PluginUiTheme::Disabled),
        (V3_FIXTURE, 3, PluginUiTheme::Host),
    ] {
        let manifest = super::tests_platforms::parse_repo_manifest(fixture.as_bytes());
        assert_eq!(manifest.schema_version, version);
        assert_eq!(manifest.ui.as_ref().and_then(|ui| ui.theme), Some(theme));
        manifest
            .verify_signature(&test_key())
            .unwrap_or_else(|error| panic!("v{version} 夹具验签失败: {error}"));
    }
}

#[test]
fn tampered_ui_theme_fails_verification() {
    for fixture in [V2_FIXTURE, V3_FIXTURE] {
        let mut manifest = super::tests_platforms::parse_repo_manifest(fixture.as_bytes());
        let flipped = if manifest.uses_host_theme() {
            PluginUiTheme::Disabled
        } else {
            PluginUiTheme::Host
        };
        manifest.ui = Some(PluginUiManifest {
            theme: Some(flipped),
        });
        assert!(matches!(
            manifest.verify_signature(&test_key()),
            Err(ManifestError::InvalidSignature)
        ));
    }
}

#[test]
fn removing_ui_restores_unsigned_payload_shape() {
    // 不带 ui 时序列化里不出现该键（skip_serializing_if），旧包签名字节不受影响。
    for fixture in [V2_FIXTURE, V3_FIXTURE] {
        let mut manifest = super::tests_platforms::parse_repo_manifest(fixture.as_bytes());
        manifest.ui = None;
        let payload = manifest.signing_payload().unwrap();
        let text = String::from_utf8_lossy(&payload);
        assert!(!text.contains("\"ui\""), "缺省 ui 不应进签名字节");
    }
}
