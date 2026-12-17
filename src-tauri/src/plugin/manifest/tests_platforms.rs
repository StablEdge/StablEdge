//! `platforms` 的 Linux 取值：解析与 schema 枚举不分平台都要过；平台校验只在 Linux 上验证。
use super::*;

const LINUX_X86_64: &str = "linux-x86_64";

fn v3_with_platforms(platforms: &[&str]) -> serde_json::Value {
    let mut value = super::tests::v3_manifest();
    value["platforms"] = serde_json::json!(platforms);
    value
}

/// 读仓库里现成的清单（官方插件、示例插件、签名夹具）。它们目前只声明 Windows 和 macOS。
/// 别的模块的用例要读这些清单、验的又是和平台无关的事时，也用它。
///
/// 当前平台在声明里时和直接调 `parse` 完全一样。不在声明里时（Linux）`parse` 会按平台拒绝，
/// 这里只接受这一种拒绝并返回反序列化结果，让与平台无关的断言（签名字节、贡献点形状）照常跑。
/// 注意：排在平台检查之后的那些校验，在这种情况下跑不到。
pub(crate) fn parse_repo_manifest(bytes: &[u8]) -> PluginManifest {
    let manifest: PluginManifest = serde_json::from_slice(bytes).unwrap();
    if manifest.supports_current_platform() {
        return PluginManifest::parse(bytes).unwrap();
    }
    assert!(
        matches!(manifest.validate(), Err(ManifestError::UnsupportedPlatform)),
        "当前平台不在清单声明里时，只能因平台被拒"
    );
    manifest
}

fn schema_platforms(version: u8) -> Vec<String> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(format!(
        "../plugin/protocol/v{version}/manifest.schema.json"
    ));
    let schema: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    schema["properties"]["platforms"]["items"]["enum"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn linux_only_manifest_parses_and_matches_schema_enum() {
    for version in 1..=3 {
        let allowed = schema_platforms(version);
        assert!(
            allowed.iter().any(|value| value == LINUX_X86_64),
            "v{version} schema 的 platforms 枚举缺 {LINUX_X86_64}"
        );
    }

    let manifest: PluginManifest =
        serde_json::from_value(v3_with_platforms(&[LINUX_X86_64])).unwrap();
    assert_eq!(manifest.platforms, vec![LINUX_X86_64.to_owned()]);
    let allowed = schema_platforms(3);
    for platform in &manifest.platforms {
        assert!(
            allowed.contains(platform),
            "{platform} 不在 v3 schema 枚举里"
        );
    }
    // 除平台外的校验都要通过：Linux x86_64 上整体通过，其他平台只能因平台被拒。
    assert!(matches!(
        manifest.validate(),
        Ok(()) | Err(ManifestError::UnsupportedPlatform)
    ));
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[test]
fn linux_only_manifest_passes_platform_check_on_linux() {
    let bytes = serde_json::to_vec(&v3_with_platforms(&[LINUX_X86_64])).unwrap();
    let manifest = PluginManifest::parse(&bytes).unwrap();
    assert_eq!(manifest.platforms, vec![LINUX_X86_64.to_owned()]);
}

#[cfg(target_os = "linux")]
#[test]
fn windows_only_manifest_is_rejected_on_linux() {
    let manifest: PluginManifest =
        serde_json::from_value(v3_with_platforms(&["windows-x86_64"])).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::UnsupportedPlatform)
    ));
}
