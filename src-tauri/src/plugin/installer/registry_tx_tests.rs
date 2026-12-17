//! 安装注册表单事务：任一表失败整体回滚、事务内重校验发布者、日志脱敏、争用时排队。

use std::io::{self, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};

use super::{
    install_zip_attributed, manifest_from_zip, registry_tx, InstallError, InstallSource,
    PluginInstallGrantSelection,
};
use crate::plugin::host_permissions::{HOST_PERMISSION_NET_FETCH, HOST_WORKER_ID};
use crate::plugin::layout;
use crate::plugin::pack::PluginPackService;
use crate::plugin::registry::PluginRegistry;
use crate::plugin::registry_log::ops;
use crate::plugin::trust::{trust_level_for_source, PluginInstallAttribution};
use crate::storage::db::user_schema::open_user_db;

const PLUGIN_ID: &str = "com.example.registry-tx";
const WORKER_ID: &str = "main";
const OPTIONAL_WORKSPACE_PERMISSION: &str = "storage.kv";
pub(super) const OLD_VERSION: &str = "1.0.0";
pub(super) const NEW_VERSION: &str = "2.0.0";
const PUBLISHER: &str = "Registry Tx Test";
const OTHER_PUBLISHER: &str = "Someone Else";
const INSTALLED_STATUS: &str = "disabled";
const TRUSTED: &str = "trusted";
const SANDBOX: &str = "sandbox";
const PACKAGE_HASH: &str = "package-hash";
/// 注入失败的错误文本带一个 Windows 路径（含此用户名），用来检验日志脱敏。
const LEAKY_USER: &str = "alice";

/// 依次让四张表各自的写入步骤失败。
const FAILURE_TRIGGERS: [&str; 4] = [
    "CREATE TRIGGER inject BEFORE UPDATE ON plugin_registry \
     BEGIN SELECT RAISE(ABORT, 'blocked C:\\Users\\alice\\user.db'); END;",
    "CREATE TRIGGER inject BEFORE DELETE ON plugin_worker_grant \
     WHEN OLD.permission='execution_policy' \
     BEGIN SELECT RAISE(ABORT, 'blocked C:\\Users\\alice\\user.db'); END;",
    "CREATE TRIGGER inject BEFORE INSERT ON plugin_worker_grant WHEN NEW.worker_id='host' \
     BEGIN SELECT RAISE(ABORT, 'blocked C:\\Users\\alice\\user.db'); END;",
    "CREATE TRIGGER inject BEFORE INSERT ON plugin_permission \
     BEGIN SELECT RAISE(ABORT, 'blocked C:\\Users\\alice\\user.db'); END;",
];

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

/// 一个 workspace + 一个 Worker 的包：可选 workspace 权限、可选宿主 net.fetch；
/// `trusted` 决定 Worker 是否申请 trusted（即是否写 execution_policy 行）。
pub(super) fn package(version: &str, trusted: bool) -> Vec<u8> {
    let root = tempfile::tempdir().expect("source");
    let policy = if trusted { TRUSTED } else { SANDBOX };
    for (relative, body) in [
        ("payload/ui/index.html", "<html></html>"),
        ("payload/worker/main.mjs", "export {};"),
    ] {
        let path = root.path().join(relative);
        std::fs::create_dir_all(path.parent().expect("parent")).expect("dir");
        std::fs::write(path, body).expect("payload");
    }
    let manifest = serde_json::json!({
        "schema_version": 3,
        "plugin_id": PLUGIN_ID,
        "name": "Registry Tx",
        "version": version,
        "minimum_app_version": "0.3.8",
        "contributions": { "workspaces": [{
            "id": "board",
            "title": "Board",
            "entrypoint": "payload/ui/index.html",
            "bridge_version": "1.0",
            "worker": WORKER_ID,
            "allowed_placements": ["replace_editor"],
            "default_placement": "replace_editor"
        }] },
        "workers": [{
            "id": WORKER_ID,
            "entrypoint": "payload/worker/main.mjs",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 },
            "execution_policy": policy
        }],
        "requested_permissions": [
            { "permission": OPTIONAL_WORKSPACE_PERMISSION, "worker": WORKER_ID, "optional": true },
            { "permission": HOST_PERMISSION_NET_FETCH, "worker": HOST_WORKER_ID, "optional": true }
        ],
        "platforms": [platform()],
        "files": {},
        "publisher": PUBLISHER
    });
    std::fs::write(
        root.path().join(layout::MANIFEST_FILE),
        serde_json::to_vec_pretty(&manifest).expect("manifest json"),
    )
    .expect("manifest");
    PluginPackService
        .build_unsigned(root.path())
        .expect("unsigned pack")
}

fn owner() -> PluginInstallAttribution {
    PluginInstallAttribution::new("user".into(), "device".into())
}

pub(super) fn install(root: &Path, bytes: &[u8], grant_optional: bool) -> Result<(), InstallError> {
    let selection: Vec<_> = [
        (OPTIONAL_WORKSPACE_PERMISSION, None),
        (HOST_PERMISSION_NET_FETCH, Some(HOST_WORKER_ID.to_owned())),
    ]
    .into_iter()
    .filter(|_| grant_optional)
    .map(|(permission, worker)| PluginInstallGrantSelection {
        permission: permission.to_owned(),
        worker,
    })
    .collect();
    install_zip_attributed(
        &PluginRegistry::new(root.to_path_buf()),
        &root.join("plugins"),
        &root.join("plugindata"),
        &root.join("skills"),
        bytes,
        InstallSource::Developer,
        &owner(),
        Some(&selection),
        true,
    )
    .map(|_| ())
}

/// 注册表行版本、发布者 + 三类授权的可比快照。
pub(super) type RegistryState = (String, String, Vec<String>, Vec<(String, bool)>, Vec<bool>);

pub(super) fn registry_state(root: &Path) -> RegistryState {
    let registry = PluginRegistry::new(root.to_path_buf());
    let record = registry.get(PLUGIN_ID).expect("get").expect("record");
    let policies = registry
        .list_worker_policy_grants(PLUGIN_ID)
        .expect("policy grants")
        .into_iter()
        .map(|grant| grant.policy)
        .collect();
    let host = registry
        .list_host_permissions(PLUGIN_ID)
        .expect("host grants")
        .into_iter()
        .map(|grant| (grant.permission, grant.granted))
        .collect();
    let workspace = record
        .workspace_permissions
        .iter()
        .filter(|state| state.permission == OPTIONAL_WORKSPACE_PERMISSION)
        .map(|state| state.granted)
        .collect();
    let publisher = record.manifest.publisher;
    (record.version, publisher, policies, host, workspace)
}

fn version_dir(root: &Path, version: &str) -> std::path::PathBuf {
    layout::package_version_dir(&root.join("plugins"), PLUGIN_ID, version).expect("version dir")
}

#[derive(Clone, Default)]
struct Capture(Arc<Mutex<Vec<u8>>>);

impl Write for Capture {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.lock().expect("capture").extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn captured<T>(f: impl FnOnce() -> T) -> (T, String) {
    let capture = Capture::default();
    let writer = capture.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(move || writer.clone())
        .with_ansi(false)
        .finish();
    let value = tracing::subscriber::with_default(subscriber, f);
    let bytes = capture.0.lock().expect("capture").clone();
    (value, String::from_utf8(bytes).expect("utf8 log"))
}

#[test]
fn failure_in_any_table_rolls_back_registry_grants_and_directories() {
    for trigger in FAILURE_TRIGGERS {
        let root = tempfile::tempdir().expect("root");
        install(root.path(), &package(OLD_VERSION, true), true).expect("install v1");
        let before = registry_state(root.path());
        // v1 四张表都有内容，回滚断言才有意义。
        assert_eq!((before.2.len(), before.3.len(), before.4.len()), (1, 1, 1));
        assert!(before.3[0].1 && before.4[0]);
        open_user_db(root.path())
            .expect("db")
            .execute_batch(trigger)
            .expect("trigger");

        let (result, log) = captured(|| install(root.path(), &package(NEW_VERSION, false), false));

        let rejected = matches!(result, Err(InstallError::Registry(_)));
        assert!(rejected, "{trigger}: {result:?}");
        assert_eq!(registry_state(root.path()), before, "{trigger}");
        assert!(version_dir(root.path(), OLD_VERSION).is_dir(), "{trigger}");
        assert!(!version_dir(root.path(), NEW_VERSION).exists(), "{trigger}");
        let line = log
            .lines()
            .find(|line| line.contains(ops::INSTALL_TX))
            .unwrap_or_else(|| panic!("{trigger}: no {} log in {log}", ops::INSTALL_TX));
        assert!(line.contains(PLUGIN_ID), "{line}");
        assert!(!log.contains(LEAKY_USER), "{log}");
        let root_text = root.path().to_string_lossy().into_owned();
        assert!(!line.contains(&root_text), "{line}");
    }
}

#[test]
fn publisher_changed_inside_the_transaction_is_rejected() {
    let root = tempfile::tempdir().expect("root");
    install(root.path(), &package(OLD_VERSION, true), true).expect("install v1");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = manifest_from_zip(&package(NEW_VERSION, false)).expect("manifest");
    // 解包前的校验已经通过，此后另一个连接把发布者改掉了。
    let mut hijacked = manifest.clone();
    hijacked.publisher = OTHER_PUBLISHER.to_owned();
    hijacked.version = OLD_VERSION.to_owned();
    registry
        .upsert_with_trust(
            &hijacked,
            InstallSource::Developer.as_str(),
            INSTALLED_STATUS,
            PACKAGE_HASH,
            &[],
            trust_level_for_source(InstallSource::Developer),
            Some(&owner()),
        )
        .expect("concurrent publisher change");
    let before = registry_state(root.path());

    let permissions = manifest.effective_permissions();
    let attribution = owner();
    let result = registry_tx::commit(
        &registry,
        &registry_tx::RegistryWrite {
            manifest: &manifest,
            source: InstallSource::Developer.as_str(),
            trust_level: trust_level_for_source(InstallSource::Developer),
            package_hash: PACKAGE_HASH,
            permissions: &permissions,
            installed_by: Some(&attribution),
            granted_optional_permissions: None,
        },
    );

    assert!(matches!(result, Err(InstallError::PublisherChanged)));
    assert_eq!(registry_state(root.path()), before);
    assert_eq!(before.1, OTHER_PUBLISHER);
}
