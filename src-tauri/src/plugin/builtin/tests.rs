use super::*;
use crate::plugin::trust::TRUST_BUILTIN;

pub(super) const PC_CONTROL: &str = "com.stabledge.pc-control";

pub(super) fn bundled_source() -> std::path::PathBuf {
    // macOS 打包的是独立的 mac 版目录（tauri.macos.conf.json 覆盖资源映射），
    // Windows 版清单的 platforms 不含 macOS，会被 sync_one 判为 UnsupportedPlatform。
    // 见 docs/MacOS-only/macos-merge-protection-checklist.md §10。
    let dir = if cfg!(target_os = "macos") {
        "../plugin/com.stabledge.pc-control.macos"
    } else {
        "../plugin/com.stabledge.pc-control"
    };
    Path::new(env!("CARGO_MANIFEST_DIR")).join(dir)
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
    let installed = sync_one(&bundled_source(), &fixture.roots()).unwrap();
    assert_eq!(installed.as_deref(), Some(PC_CONTROL));

    let record = fixture.registry.get(PC_CONTROL).unwrap().unwrap();
    assert_eq!(record.source, SOURCE_BUILTIN);
    assert_eq!(record.status, "disabled");
    assert_eq!(record.trust_level, TRUST_BUILTIN);
    assert!(record.manifest.signature.is_none());

    assert_eq!(sync_one(&bundled_source(), &fixture.roots()).unwrap(), None);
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
    copy_dir(&bundled_source(), &target);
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
    sync_one(&bundled_source(), &fixture.roots()).unwrap();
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
    sync_one(&bundled_source(), &fixture.roots()).unwrap();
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
    assert_eq!(sync_one(&bundled_source(), &fixture.roots()).unwrap(), None);

    fixture.registry.tombstone(PC_CONTROL).unwrap();
    assert_eq!(
        sync_one(&bundled_source(), &fixture.roots())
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
    sync_one(&bundled_source(), &fixture.roots()).unwrap();
    fixture.registry.tombstone(PC_CONTROL).unwrap();

    assert_eq!(sync_one(&bundled_source(), &fixture.roots()).unwrap(), None);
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
