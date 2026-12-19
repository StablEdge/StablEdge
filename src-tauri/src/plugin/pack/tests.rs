use super::*;
use crate::plugin::installer;
use sha2::{Digest, Sha256};
use std::fs;

const PAYLOAD_PATH: &str = "payload/resources/data.txt";
const ORIGINAL_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";
const ICON_PATH: &str = "payload/resources/icon.png";

/// 给源码目录补一个 200px 图标并在清单里声明（签名打包门禁要求）。
fn add_icon(root: &Path) {
    let manifest_path = root.join("plugin.json");
    let mut manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(&manifest_path).expect("manifest")).expect("json");
    let icon = root.join(ICON_PATH);
    fs::create_dir_all(icon.parent().expect("icon dir")).expect("icon dir");
    fs::write(&icon, crate::plugin::icon_validate::png_bytes(200)).expect("icon");
    manifest["icon"] = serde_json::json!({ "resource_id": "pack-icon" });
    let contributions = manifest["contributions"]
        .as_object_mut()
        .expect("contributions");
    let resources = contributions
        .entry("resources")
        .or_insert_with(|| serde_json::json!([]));
    resources.as_array_mut().expect("resources").push(
        serde_json::json!({ "id": "pack-icon", "path": ICON_PATH, "media_type": "image/png" }),
    );
    fs::write(
        &manifest_path,
        serde_json::to_vec_pretty(&manifest).expect("json"),
    )
    .expect("manifest");
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).expect("copy dir");
    for entry in fs::read_dir(from).expect("read dir") {
        let entry = entry.expect("entry");
        let target = to.join(entry.file_name());
        if entry.file_type().expect("type").is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            fs::copy(entry.path(), target).expect("copy file");
        }
    }
}

fn platform() -> &'static str {
    if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        "windows-x86_64"
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "macos-aarch64"
    } else {
        "macos-x86_64"
    }
}

fn source() -> tempfile::TempDir {
    let root = tempfile::tempdir().expect("source");
    let payload = root.path().join("payload").join("resources");
    fs::create_dir_all(&payload).expect("payload");
    fs::write(payload.join("data.txt"), b"current payload").expect("payload file");
    fs::write(
        root.path().join(ICON_PATH),
        crate::plugin::icon_validate::png_bytes(200),
    )
    .expect("icon file");
    let manifest = serde_json::json!({
        "schema_version": 3,
        "plugin_id": "com.example.pack",
        "name": "Pack Test",
        "version": "1.0.0",
        "minimum_app_version": "0.3.7",
        "icon": { "resource_id": "icon" },
        "contributions": {
            "resources": [{
                "id": "data",
                "path": PAYLOAD_PATH,
                "media_type": "text/plain"
            }, {
                "id": "icon",
                "path": ICON_PATH,
                "media_type": "image/png"
            }]
        },
        "platforms": [platform()],
        "files": { PAYLOAD_PATH: ORIGINAL_HASH },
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

fn key() -> SigningKey {
    SigningKey::from_bytes(&[7_u8; 32])
}

#[test]
fn recalculates_hashes_signs_and_round_trips() {
    let source = source();
    let artifact = PluginPackService
        .build(source.path(), &key())
        .expect("package");
    let expected_hash = format!("{:x}", Sha256::digest(b"current payload"));
    assert_eq!(
        artifact.manifest.files.get(PAYLOAD_PATH),
        Some(&expected_hash)
    );
    assert_ne!(
        artifact
            .manifest
            .files
            .get(PAYLOAD_PATH)
            .map(String::as_str),
        Some(ORIGINAL_HASH)
    );
    artifact
        .manifest
        .verify_signature(&key().verifying_key())
        .expect("signature");
    let readback = installer::manifest_from_zip(&artifact.bytes).expect("readback");
    assert_eq!(readback.signature, artifact.manifest.signature);
}

#[test]
fn repeated_builds_are_byte_identical() {
    let source = source();
    let first = PluginPackService
        .build(source.path(), &key())
        .expect("first");
    let second = PluginPackService
        .build(source.path(), &key())
        .expect("second");
    assert_eq!(first.bytes, second.bytes);
    assert_eq!(first.sha256, second.sha256);
}

#[test]
fn static_topbar_plugin_needs_no_payload_directory() {
    let root = tempfile::tempdir().expect("source");
    let manifest = serde_json::json!({
        "schema_version": 3,
        "plugin_id": "com.example.static-status",
        "name": "Static Status",
        "version": "1.0.0",
        "minimum_app_version": "0.3.7",
        "contributions": {
            "topbar_items": [{
                "id": "status",
                "side": "left",
                "label": "Ready",
                "priority": 50
            }]
        },
        "workers": [],
        "requested_permissions": [],
        "required_services": [],
        "platforms": [platform()],
        "files": {},
        "publisher": "test",
        "signature": ""
    });
    fs::write(
        root.path().join("plugin.json"),
        serde_json::to_vec_pretty(&manifest).unwrap(),
    )
    .unwrap();

    let bytes = PluginPackService.build_unsigned(root.path()).unwrap();
    let readback = installer::manifest_from_zip(&bytes).expect("readback");
    assert!(readback.files.is_empty());
}

#[test]
fn signed_pack_requires_an_icon() {
    let source = source();
    let manifest_path = source.path().join("plugin.json");
    let mut manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(&manifest_path).expect("manifest")).expect("json");
    manifest.as_object_mut().expect("object").remove("icon");
    fs::write(&manifest_path, serde_json::to_vec(&manifest).expect("json")).expect("manifest");
    let error = PluginPackService
        .build(source.path(), &key())
        .expect_err("missing icon must fail");
    assert!(
        matches!(&error, PackError::Manifest(ManifestError::IconInvalid(message)) if message.contains("required"))
    );
    assert!(error.is_caller_error());
    // 不签名的内置包不受图标门禁约束。
    assert!(PluginPackService.build_unsigned(source.path()).is_ok());
}

#[test]
fn signed_pack_rejects_legacy_icon_size() {
    let source = source();
    fs::write(
        source.path().join(ICON_PATH),
        crate::plugin::icon_validate::png_bytes(256),
    )
    .expect("icon");
    let error = PluginPackService
        .build(source.path(), &key())
        .expect_err("256px icon must fail at pack time");
    assert!(
        matches!(error, PackError::Manifest(ManifestError::IconInvalid(message)) if message.contains("200x200"))
    );
}

/// perf-monitor 只声明 `windows-x86_64`，其它平台解析即 `UnsupportedPlatform`。
#[cfg(target_os = "windows")]
#[test]
fn perf_monitor_example_builds_as_a_regular_surface_plugin() {
    let example =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/com.stabledge.perf-monitor");
    let copy = tempfile::tempdir().expect("copy");
    copy_dir(&example, copy.path());
    add_icon(copy.path());
    let source = copy.path();
    let artifact = PluginPackService.build(source, &key()).unwrap();
    let item = &artifact
        .manifest
        .contributions
        .as_ref()
        .unwrap()
        .topbar_items[0];
    assert_eq!(item.entrypoint.as_deref(), Some("payload/ui/topbar.html"));
    assert!(item.worker.is_none());
    assert!(artifact.manifest.files.contains_key("payload/ui/topbar.js"));
}

/// 与官方 Node packer 同契约：README、tests 等顶层杂项被忽略、不进包。
/// 真实插件源码目录普遍带有这些文件，拒绝会让合法源码无法打包。
#[test]
fn ignores_undeclared_top_level_content() {
    let source = source();
    fs::write(source.path().join("README.md"), b"docs only").expect("extra file");
    fs::create_dir_all(source.path().join("tests")).expect("tests dir");
    fs::write(source.path().join("tests").join("app.test.js"), b"test").expect("test file");
    let artifact = PluginPackService
        .build(source.path(), &key())
        .expect("package");
    assert!(!artifact.manifest.files.contains_key("README.md"));
    assert!(!artifact.manifest.files.contains_key("tests/app.test.js"));
    let readback = installer::manifest_from_zip(&artifact.bytes).expect("readback");
    assert!(readback
        .files
        .keys()
        .all(|path| path.starts_with("payload/")));
}

/// 源目录不存在是调用方可修正的输入错误（400 + 细分码），不是宿主 500。
#[test]
fn missing_source_directory_is_a_caller_error() {
    let root = tempfile::tempdir().expect("root");
    let missing = root.path().join("does-not-exist");
    let error = PluginPackService
        .build(&missing, &key())
        .expect_err("must fail");
    assert!(matches!(error, PackError::InvalidSource(_)));
    assert!(error.is_caller_error());
    assert_eq!(
        error.protocol_code(),
        crate::plugin::codes::PLUGIN_PACKAGE_UNREADABLE
    );
}

/// 插件 Skill 不合规是作者可修正的输入错误，必须说明规则而不是报宿主 500。
#[test]
fn invalid_agent_skill_is_a_caller_error() {
    let source = source();
    let manifest_path = source.path().join("plugin.json");
    let mut manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(&manifest_path).expect("manifest")).expect("json");
    manifest["contributions"]["skills"] =
        serde_json::json!([{ "id": "agent", "entrypoint": "payload/agent/SKILL.md" }]);
    fs::write(&manifest_path, serde_json::to_vec(&manifest).expect("json")).expect("manifest");
    let agent = source.path().join("payload").join("agent");
    fs::create_dir_all(&agent).expect("agent dir");
    let skill =
        |name: &str| format!("---\nname: {name}\nallowed-tools: plugin_workspace\n---\nbody");
    fs::write(agent.join("SKILL.md"), skill("worker-probe")).expect("skill");
    let error = PluginPackService
        .build(source.path(), &key())
        .expect_err("wrong skill name must fail");
    assert!(
        matches!(error, PackError::InvalidSource(message) if message.contains("plugin.<plugin_id>"))
    );
    assert!(error.is_caller_error());
    fs::write(agent.join("SKILL.md"), skill("plugin.com.example.pack")).expect("skill");
    assert!(PluginPackService.build(source.path(), &key()).is_ok());
}

#[test]
fn discovers_payload_files_missing_from_the_source_manifest() {
    let source = source();
    fs::write(source.path().join("payload").join("extra.txt"), b"extra").expect("extra payload");
    let artifact = PluginPackService
        .build(source.path(), &key())
        .expect("package");
    assert!(artifact.manifest.files.contains_key("payload/extra.txt"));
}

#[test]
fn discards_stale_manifest_entries_missing_from_the_source() {
    let source = source();
    let manifest_path = source.path().join("plugin.json");
    let mut manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(&manifest_path).expect("read manifest"))
            .expect("parse manifest");
    manifest["files"]["payload/missing.txt"] = serde_json::json!(ORIGINAL_HASH);
    fs::write(
        &manifest_path,
        serde_json::to_vec_pretty(&manifest).expect("manifest json"),
    )
    .expect("update manifest");
    let artifact = PluginPackService
        .build(source.path(), &key())
        .expect("package");
    assert!(!artifact.manifest.files.contains_key("payload/missing.txt"));
}

#[test]
fn failed_build_does_not_touch_existing_output() {
    let source = source();
    fs::write(source.path().join("plugin.json"), b"{ not json").expect("break manifest");
    let output_root = tempfile::tempdir().expect("output root");
    let output = output_root.path().join("plugin.seplugin");
    fs::write(&output, b"existing package").expect("existing output");
    assert!(PluginPackService
        .pack(source.path(), &output, &key())
        .is_err());
    assert_eq!(
        fs::read(output).expect("preserved output"),
        b"existing package"
    );
}

#[test]
fn atomically_replaces_an_existing_output() {
    let source = source();
    let output_root = tempfile::tempdir().expect("output root");
    let output = output_root.path().join("plugin.seplugin");
    fs::write(&output, b"old").expect("old output");
    let result = PluginPackService
        .pack(source.path(), &output, &key())
        .expect("pack");
    let bytes = fs::read(&output).expect("new output");
    assert_eq!(format!("{:x}", Sha256::digest(&bytes)), result.sha256);
    installer::manifest_from_zip(&bytes).expect("valid output");
}

#[test]
fn packed_plugin_installs_without_a_publisher_public_key() {
    let source = source();
    let artifact = PluginPackService
        .build(source.path(), &key())
        .expect("pack plugin");
    let root = tempfile::tempdir().expect("install root");
    let registry = crate::plugin::registry::PluginRegistry::new(root.path().to_path_buf());
    let attribution =
        crate::plugin::trust::PluginInstallAttribution::new("user".into(), "device".into());
    let manifest = installer::install_zip_attributed(
        &registry,
        &root.path().join("plugins"),
        &root.path().join("plugindata"),
        &root.path().join("skills"),
        &artifact.bytes,
        installer::InstallSource::Developer,
        &attribution,
        None,
        false,
    )
    .expect("install without publisher key");
    assert_eq!(
        registry
            .get(&manifest.plugin_id)
            .expect("registry query")
            .expect("installed")
            .source,
        "developer"
    );
}

#[test]
fn rejects_payload_symlinks_when_the_platform_allows_creating_one() {
    let source = source();
    let outside = tempfile::NamedTempFile::new().expect("outside file");
    let link = source.path().join("payload").join("linked.txt");
    if create_file_symlink(outside.path(), &link).is_err() {
        return;
    }
    assert!(matches!(
        PluginPackService.build(source.path(), &key()),
        Err(PackError::Symlink(_))
    ));
}

#[test]
#[ignore = "manual repository-external end-to-end smoke"]
fn external_creator_package_round_trips_through_user_approved_install() {
    let source = std::env::var("STABLEDGE_PLUGIN_SOURCE").expect("source env");
    let output = std::env::var("STABLEDGE_PLUGIN_OUTPUT").expect("output env");
    let key = SigningKey::from_bytes(&[42_u8; 32]);
    let artifact = PluginPackService
        .pack(Path::new(&source), Path::new(&output), &key)
        .expect("pack external plugin");
    let root = tempfile::tempdir().expect("install root");
    let registry = crate::plugin::registry::PluginRegistry::new(root.path().to_path_buf());
    let attribution =
        crate::plugin::trust::PluginInstallAttribution::new("user".into(), "device".into());
    let manifest = installer::install_zip_attributed(
        &registry,
        &root.path().join("plugins"),
        &root.path().join("plugindata"),
        &root.path().join("skills"),
        &artifact.bytes,
        installer::InstallSource::Developer,
        &attribution,
        None,
        true,
    )
    .expect("user-approved install");
    assert_eq!(manifest.plugin_id, "com.stabledge.system-monitor");
    assert_eq!(
        registry
            .get(&manifest.plugin_id)
            .expect("registry query")
            .expect("installed")
            .source,
        "developer"
    );
}

#[cfg(unix)]
fn create_file_symlink(source: &Path, destination: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(source, destination)
}

#[cfg(windows)]
fn create_file_symlink(source: &Path, destination: &Path) -> std::io::Result<()> {
    std::os::windows::fs::symlink_file(source, destination)
}
