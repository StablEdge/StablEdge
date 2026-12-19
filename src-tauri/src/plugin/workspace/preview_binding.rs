//! 工作室预览的宿主内存登记：一次预览 = 一份 [`PreviewBinding`]。
//!
//! 预览会话一律以 `layout::STUDIO_PREVIEW_PLUGIN_ID` 为身份，能力不读注册表与
//! `plugin_permission`，只认这里显式授予、且 manifest 确有声明的能力；预览结束时
//! `revoke` 让所有持有同一登记的会话立即失效，不等会话过期。

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};

use super::PREVIEW_MAX_LIFETIME_SECS;
use crate::plugin::manifest::PluginManifest;
use crate::plugin_worker::policy::runs_on_this_computer;

/// 预览会话读 UI 资源用的来源；`binding` 是授权与作废的唯一依据。
#[derive(Debug, Clone)]
pub(super) struct PreviewAssetSource {
    pub root: PathBuf,
    pub files: BTreeMap<String, String>,
    pub binding: Arc<PreviewBinding>,
}

#[derive(Debug)]
pub(crate) struct PreviewBinding {
    manifest: PluginManifest,
    package_root: PathBuf,
    user_root: PathBuf,
    data_root: PathBuf,
    granted: RwLock<BTreeSet<String>>,
    /// 已勾选「本电脑模式」（unrestricted）的 Worker id，只由 [`Self::enable_local_mode`] 写入。
    local_mode: RwLock<BTreeSet<String>>,
    revoked: AtomicBool,
    /// 登记创建的时刻（Unix 秒），绝对上限从这里起算。
    started_at: i64,
}

impl PreviewBinding {
    /// `manifest` 是预览包里的原始 manifest（真实 plugin_id），只用来核对能力声明；
    /// `user_root` / `data_root` 在创建时定下，账号切换后清理仍指向当初那个账号。
    pub(crate) fn new(
        manifest: PluginManifest,
        package_root: PathBuf,
        user_root: PathBuf,
        data_root: PathBuf,
    ) -> Self {
        Self {
            manifest,
            package_root,
            user_root,
            data_root,
            granted: RwLock::new(BTreeSet::new()),
            local_mode: RwLock::new(BTreeSet::new()),
            revoked: AtomicBool::new(false),
            started_at: chrono::Utc::now().timestamp(),
        }
    }

    /// 预览会话最晚的到期时刻（Unix 秒）：续期不越过它。
    pub(crate) fn deadline(&self) -> i64 {
        self.started_at + PREVIEW_MAX_LIFETIME_SECS
    }

    /// 到 `now` 为止是否已到绝对上限；到了就按会话过期处理，续期也救不回来。
    pub(crate) fn outlived(&self, now: i64) -> bool {
        now >= self.deadline()
    }

    /// 预览包的原始 manifest；broker 的预览分支从这里读 Worker 声明与真实版本。
    pub(crate) fn manifest(&self) -> &PluginManifest {
        &self.manifest
    }

    /// 预览包的解包目录；预览 Worker 从这里拉起，不用正式插件的已安装目录。
    pub(crate) fn package_root(&self) -> &Path {
        &self.package_root
    }

    pub(crate) fn user_root(&self) -> &Path {
        &self.user_root
    }

    pub(crate) fn data_root(&self) -> &Path {
        &self.data_root
    }

    /// 授予能力：只收 manifest 声明过的项，未声明的静默忽略；已作废的登记不再接受授予。
    /// 返回本次调用后实际生效的能力集合，便于调用方核对。启动预览时由
    /// `plugin_studio::preview_grants` 按预览支持名单调用。
    pub(crate) fn grant(&self, capabilities: &[&str]) -> BTreeSet<String> {
        let Ok(mut granted) = self.granted.write() else {
            return BTreeSet::new();
        };
        if self.is_revoked() {
            return BTreeSet::new();
        }
        for capability in capabilities {
            if self.manifest.has_capability(capability) {
                granted.insert((*capability).to_string());
            }
        }
        granted.clone()
    }

    pub(crate) fn allows(&self, capability: &str) -> bool {
        if self.is_revoked() {
            return false;
        }
        self.granted
            .read()
            .map(|granted| granted.contains(capability))
            .unwrap_or(false)
    }

    /// 该 Worker 是否已勾选本电脑模式。只读查询：没勾、登记已作废都返回 false，
    /// 调用方据此拒绝 unrestricted 请求，不降级成沙箱运行。
    pub(crate) fn local_mode_enabled(&self, worker_id: &str) -> bool {
        if self.is_revoked() {
            return false;
        }
        self.local_mode
            .read()
            .map(|workers| workers.contains(worker_id))
            .unwrap_or(false)
    }

    /// 记下本次预览勾选的本电脑模式 Worker（启动预览时写一次，不写 `plugin_worker_grant`、
    /// 不写配置）。只收预览包 manifest 里存在、且按 isolation 推导为 unrestricted 的 id，
    /// 其余忽略；已作废的登记不再接受。返回实际记下的 id，按名字排序。
    pub(crate) fn enable_local_mode(&self, worker_ids: &[String]) -> Vec<String> {
        let mut local_mode = self
            .local_mode
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if self.is_revoked() {
            return Vec::new();
        }
        for worker in &self.manifest.workers {
            if worker_ids.contains(&worker.id) && runs_on_this_computer(worker) {
                local_mode.insert(worker.id.clone());
            }
        }
        local_mode.iter().cloned().collect()
    }

    /// 作废后不可恢复：授予集合与本电脑模式一并清空，之后的 `allows` 一律为 false。
    pub(crate) fn revoke(&self) {
        let mut granted = self
            .granted
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        self.revoked.store(true, Ordering::SeqCst);
        granted.clear();
        drop(granted);
        self.local_mode
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clear();
    }

    pub(crate) fn is_revoked(&self) -> bool {
        self.revoked.load(Ordering::SeqCst)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(capabilities: &[&str]) -> PluginManifest {
        let platform = if cfg!(target_os = "windows") {
            "windows-x86_64"
        } else if cfg!(target_arch = "aarch64") {
            "macos-aarch64"
        } else if cfg!(target_os = "linux") {
            "linux-x86_64"
        } else {
            "macos-x86_64"
        };
        serde_json::from_value(serde_json::json!({
            "schema_version": 2,
            "plugin_id": "com.example.binding",
            "name": "Binding",
            "version": "1.0.0",
            "protocol_version": "1.0",
            "minimum_app_version": "0.3.6",
            "capabilities": capabilities,
            "platforms": [platform],
            "files": {},
            "publisher": "Test",
            "signature": "x".repeat(40)
        }))
        .expect("manifest")
    }

    fn binding(capabilities: &[&str]) -> PreviewBinding {
        PreviewBinding::new(
            manifest(capabilities),
            PathBuf::from("/cache/package"),
            PathBuf::from("/user"),
            PathBuf::from("/user/plugindata"),
        )
    }

    #[test]
    fn nothing_is_allowed_until_granted() {
        let binding = binding(&["ui.workspace", "storage.kv"]);
        assert!(!binding.allows("storage.kv"));
        assert!(!binding.allows("ui.workspace"));
        assert_eq!(binding.manifest().plugin_id, "com.example.binding");
        assert_eq!(binding.package_root(), Path::new("/cache/package"));
        assert_eq!(binding.user_root(), Path::new("/user"));
        assert_eq!(binding.data_root(), Path::new("/user/plugindata"));
    }

    #[test]
    fn grant_only_accepts_declared_capabilities() {
        let binding = binding(&["ui.workspace", "storage.kv"]);
        let effective = binding.grant(&["storage.kv", "storage.blob"]);
        assert_eq!(effective.into_iter().collect::<Vec<_>>(), ["storage.kv"]);
        assert!(binding.allows("storage.kv"));
        assert!(!binding.allows("storage.blob"));
    }

    #[test]
    fn revoke_is_immediate_and_final() {
        let binding = binding(&["storage.kv"]);
        binding.grant(&["storage.kv"]);
        binding.revoke();
        assert!(binding.is_revoked());
        assert!(!binding.allows("storage.kv"));
        assert!(binding.grant(&["storage.kv"]).is_empty());
        assert!(!binding.allows("storage.kv"));
    }

    #[test]
    fn local_mode_is_unchecked_until_written_and_after_revoke() {
        let binding = binding(&["storage.kv"]);
        assert!(!binding.local_mode_enabled("main"));
        binding
            .local_mode
            .write()
            .expect("local mode")
            .insert("main".to_owned());
        assert!(binding.local_mode_enabled("main"));
        assert!(!binding.local_mode_enabled("aux"));
        binding.revoke();
        assert!(!binding.local_mode_enabled("main"));
        assert!(binding.local_mode.read().expect("local mode").is_empty());
    }

    #[test]
    fn clones_of_the_asset_source_share_one_binding() {
        let shared = Arc::new(binding(&["storage.kv"]));
        let source = PreviewAssetSource {
            root: PathBuf::from("/cache/package"),
            files: BTreeMap::new(),
            binding: shared.clone(),
        };
        let copy = source.clone();
        shared.grant(&["storage.kv"]);
        assert!(copy.binding.allows("storage.kv"));
        shared.revoke();
        assert!(!source.binding.allows("storage.kv"));
        assert!(!copy.binding.allows("storage.kv"));
    }
}
