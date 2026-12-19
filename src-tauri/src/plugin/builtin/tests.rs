use super::*;
use crate::plugin::trust::TRUST_BUILTIN;

pub(super) const PC_CONTROL: &str = "com.stabledge.pc-control";

pub(super) fn bundled_source() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/com.stabledge.pc-control")
}

/// 能在本机装上的电脑控制源码。随包清单只声明 Windows（首版不上 Linux，清单不改），
/// 而同步、升级、卸载这些用例验的是与平台无关的逻辑：本机在声明里时就用随包目录本身，
/// 否则用一份补上本机平台的临时副本。
pub(super) struct InstallableSource {
    _copy: Option<tempfile::TempDir>,
    path: std::path::PathBuf,
}

impl InstallableSource {
    pub(super) fn path(&self) -> &Path {
        &self.path
    }
}

pub(super) fn installable_source() -> InstallableSource {
    let bundled = bundled_source();
    let mut manifest = read_manifest(&bundled);
    if declares_this_platform(&manifest) {
        return InstallableSource {
            _copy: None,
            path: bundled,
        };
    }
    declare_this_platform(&mut manifest);
    let copy = tempfile::tempdir().unwrap();
    copy_dir(&bundled, copy.path());
    write_manifest(copy.path(), &manifest);
    InstallableSource {
        path: copy.path().to_path_buf(),
        _copy: Some(copy),
    }
}

fn this_platform() -> &'static str {
    crate::plugin::manifest::current_platform().expect("supported build target")
}

fn declares_this_platform(manifest: &serde_json::Value) -> bool {
    let Some(platforms) = manifest["platforms"].as_array() else {
        return false;
    };
    platforms
        .iter()
        .any(|platform| platform.as_str() == Some(this_platform()))
}

/// 清单没声明本机平台时补上；已声明时不动。
pub(super) fn declare_this_platform(manifest: &mut serde_json::Value) {
    if declares_this_platform(manifest) {
        return;
    }
    manifest["platforms"]
        .as_array_mut()
        .expect("manifest platforms")
        .push(this_platform().into());
}

pub(super) fn read_manifest(source: &Path) -> serde_json::Value {
    let path = source.join(crate::plugin::layout::MANIFEST_FILE);
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

pub(super) fn write_manifest(source: &Path, manifest: &serde_json::Value) {
    let path = source.join(crate::plugin::layout::MANIFEST_FILE);
    std::fs::write(path, serde_json::to_vec_pretty(manifest).unwrap()).unwrap();
}

pub(super) struct Fixture {
    _root: tempfile::TempDir,
    pub(super) registry: PluginRegistry,
    plugins: std::path::PathBuf,
    data: std::path::PathBuf,
    pub(super) skills: std::path::PathBuf,
}

impl Fixture {
    pub(super) fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let registry = PluginRegistry::new(root.path().to_path_buf());
        Self {
            registry,
            plugins: root.path().join("plugins"),
            data: root.path().join("plugin-data"),
            skills: root.path().join("skills"),
            _root: root,
        }
    }

    pub(super) fn roots(&self) -> BuiltinRoots<'_> {
        BuiltinRoots {
            registry: &self.registry,
            plugin_root: &self.plugins,
            data_root: &self.data,
            skills_dir: &self.skills,
        }
    }
}

#[test]
fn bundled_pc_control_installs_disabled_and_only_once() {
    let fixture = Fixture::new();
    let source = installable_source();
    let installed = sync_one(source.path(), &fixture.roots()).unwrap();
    assert_eq!(installed.as_deref(), Some(PC_CONTROL));

    let record = fixture.registry.get(PC_CONTROL).unwrap().unwrap();
    assert_eq!(record.source, SOURCE_BUILTIN);
    assert_eq!(record.status, "disabled");
    assert_eq!(record.trust_level, TRUST_BUILTIN);
    assert!(record.manifest.signature.is_none());

    assert_eq!(sync_one(source.path(), &fixture.roots()).unwrap(), None);
}

/// 电脑控制首版不上 Linux：随包源码原样同步时按平台拒绝、不进注册表；整体同步跳过它，
/// 不报错，也不耽误同一资源目录下其它能装的插件。
#[cfg(target_os = "linux")]
#[test]
fn bundled_pc_control_is_skipped_as_unsupported_on_linux() {
    const PATCHED_COPY_DIR: &str = "pc-control-patched";
    let fixture = Fixture::new();
    assert!(matches!(
        sync_one(&bundled_source(), &fixture.roots()),
        Err(BuiltinError::Pack(PackError::Manifest(ManifestError::UnsupportedPlatform)))
    ));
    assert!(fixture.registry.get(PC_CONTROL).unwrap().is_none());

    let resources = tempfile::tempdir().unwrap();
    let builtin_dir = resources.path().join(RESOURCE_DIR);
    copy_dir(&bundled_source(), &builtin_dir.join(PC_CONTROL));
    assert!(sync(resources.path(), &fixture.roots()).is_empty());
    assert!(fixture.registry.get(PC_CONTROL).unwrap().is_none());

    copy_dir(installable_source().path(), &builtin_dir.join(PATCHED_COPY_DIR));
    assert_eq!(sync(resources.path(), &fixture.roots()), vec![PC_CONTROL]);
}

/// tauri.conf.json 里映射到 `builtin-plugins/<id>/` 的每个仓库插件都能按内置方式装上，
/// 且清单里的 plugin_id 和目录名一致（同步按 plugin_id 认插件）。
#[test]
fn every_plugin_shipped_in_tauri_conf_installs_as_builtin() {
    let conf: serde_json::Value =
        serde_json::from_str(include_str!("../../../tauri.conf.json")).expect("tauri.conf.json");
    let prefix = format!("{RESOURCE_DIR}/");
    let mut ids: Vec<String> = conf["bundle"]["resources"]
        .as_object()
        .expect("bundle.resources is a map")
        .values()
        .filter_map(|to| to.as_str()?.strip_prefix(prefix.as_str()))
        .filter_map(|rest| rest.split('/').next().map(str::to_owned))
        .collect();
    ids.sort();
    ids.dedup();
    assert!(ids.iter().any(|id| id == PC_CONTROL), "{ids:?}");
    for id in &ids {
        let fixture = Fixture::new();
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../plugin")
            .join(id);
        // 和 `sync` 一样：清单不支持当前平台的内置插件跳过（如只支持 Windows 的插件在 Linux 上）。
        let installed = match sync_one(&source, &fixture.roots()) {
            Ok(installed) => installed,
            Err(BuiltinError::Pack(PackError::Manifest(ManifestError::UnsupportedPlatform))) => {
                continue
            }
            Err(error) => panic!("{id}: {error}"),
        };
        assert_eq!(installed.as_deref(), Some(id.as_str()));
        let record = fixture.registry.get(id).unwrap().unwrap();
        assert_eq!(record.source, SOURCE_BUILTIN, "{id}");
        assert_eq!(record.status, "disabled", "{id}");
    }
}

#[test]
fn sync_reads_every_plugin_under_the_resource_dir() {
    let fixture = Fixture::new();
    let resources = tempfile::tempdir().unwrap();
    let target = resources.path().join(RESOURCE_DIR).join(PC_CONTROL);
    copy_dir(installable_source().path(), &target);
    assert_eq!(sync(resources.path(), &fixture.roots()), vec![PC_CONTROL]);
    assert!(sync(resources.path(), &fixture.roots()).is_empty());
}

#[test]
fn missing_resource_dir_is_a_no_op() {
    let fixture = Fixture::new();
    let resources = tempfile::tempdir().unwrap();
    assert!(sync(resources.path(), &fixture.roots()).is_empty());
}

#[test]
fn only_newer_builtin_versions_replace_the_installed_copy() {
    let fixture = Fixture::new();
    sync_one(installable_source().path(), &fixture.roots()).unwrap();
    let mut record = fixture.registry.get(PC_CONTROL).unwrap().unwrap();

    assert!(!needs_install(Some(&record), &record.version.clone()));
    assert!(needs_install(Some(&record), "99.0.0"));
    assert!(!needs_install(Some(&record), "0.0.1"));

    record.source = "developer".into();
    assert!(!needs_install(Some(&record), "99.0.0"));
    assert!(needs_install(None, "1.0.0"));
}

#[test]
fn builtin_comes_back_after_a_user_copy_is_uninstalled() {
    let fixture = Fixture::new();
    let source = installable_source();
    sync_one(source.path(), &fixture.roots()).unwrap();
    let record = fixture.registry.get(PC_CONTROL).unwrap().unwrap();
    fixture
        .registry
        .upsert(
            &record.manifest,
            "developer",
            "enabled",
            "",
            &record.permissions,
        )
        .unwrap();
    assert_eq!(sync_one(source.path(), &fixture.roots()).unwrap(), None);

    fixture.registry.tombstone(PC_CONTROL).unwrap();
    assert_eq!(
        sync_one(source.path(), &fixture.roots())
            .unwrap()
            .as_deref(),
        Some(PC_CONTROL)
    );
    let record = fixture.registry.get(PC_CONTROL).unwrap().unwrap();
    assert_eq!(record.source, SOURCE_BUILTIN);
    assert_eq!(record.status, "disabled");
}

#[test]
fn uninstalled_builtin_stays_uninstalled() {
    let fixture = Fixture::new();
    let source = installable_source();
    sync_one(source.path(), &fixture.roots()).unwrap();
    fixture.registry.tombstone(PC_CONTROL).unwrap();

    assert_eq!(sync_one(source.path(), &fixture.roots()).unwrap(), None);
    let record = fixture.registry.get(PC_CONTROL).unwrap().unwrap();
    assert_eq!(record.source, SOURCE_BUILTIN);
    assert_eq!(record.status, STATUS_UNINSTALLED);
}

pub(super) fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap().flatten() {
        let path = entry.path();
        let destination = to.join(entry.file_name());
        if path.is_dir() {
            copy_dir(&path, &destination);
        } else {
            std::fs::copy(&path, &destination).unwrap();
        }
    }
}
