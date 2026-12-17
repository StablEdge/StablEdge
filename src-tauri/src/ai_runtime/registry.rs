//! 按插件持有运行时服务实例。
//!
//! 早先 `AppState` 里挂的是单个 `AiRuntimeService`，等于宿主假定"AI 运行时只会有
//! 一个，而且就是 IndexTTS"。这里改成按 `plugin_id` 索引：实例在首次调用时按声明
//! 建出来，之后复用（进程句柄、安装闸、日志缓冲都是有状态的，不能每次重建）。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::{AiRuntimeService, AiRuntimeSpec};
use crate::process::host_job::kill_adopted;
use crate::state::AccountScope;

pub struct AiRuntimeRegistry {
    account_scope: Arc<AccountScope>,
    resource_dir: PathBuf,
    keyring: Arc<crate::security::ApiKeyStore>,
    services: Mutex<HashMap<String, ServiceEntry>>,
}

struct ServiceEntry {
    user_hash: String,
    user_root: PathBuf,
    service: Arc<AiRuntimeService>,
}

impl AiRuntimeRegistry {
    /// 构造可跨账号存活的注册表。
    ///
    /// 注册表只持有共享作用域，每次取服务都重新读取同一份原子快照。切换协调器必须
    /// 先等待 [`Self::stop_all`] 成功，再调用 `AccountScope::replace`。
    pub fn new_scoped(
        account_scope: Arc<AccountScope>,
        resource_dir: &Path,
        keyring: Arc<crate::security::ApiKeyStore>,
    ) -> Arc<Self> {
        Arc::new(Self {
            account_scope,
            resource_dir: resource_dir.to_owned(),
            keyring,
            services: Mutex::new(HashMap::new()),
        })
    }

    /// 取（或建）某插件的运行时服务。
    ///
    /// 插件升级后声明可能变了，缓存实例按版本作废重建。重建会连带 drop 掉旧的子
    /// 进程句柄（`kill_on_drop`），这正是想要的：companion 脚本随包一起换了，旧
    /// 进程跑的已经是上一版的代码。
    pub fn service(&self, spec: AiRuntimeSpec) -> Arc<AiRuntimeService> {
        let scope = self.account_scope.snapshot();
        let mut services = self.services.lock().expect("ai runtime registry poisoned");
        if let Some(existing) = services.get(spec.plugin_id()) {
            if existing.service.spec().version() == spec.version()
                && existing.user_hash == scope.user_hash
                && existing.user_root == scope.user_root
            {
                return existing.service.clone();
            }
        }
        let service = Arc::new(AiRuntimeService::new(
            scope.user_root.clone(),
            self.resource_dir.clone(),
            self.keyring.clone(),
            scope.clone(),
            spec,
        ));
        services.insert(
            service.spec().plugin_id().to_owned(),
            ServiceEntry {
                user_hash: scope.user_hash,
                user_root: scope.user_root,
                service: service.clone(),
            },
        );
        service
    }

    /// 停止全部 companion、取消安装任务和在途 AI 请求，并清空服务缓存。
    ///
    /// 账号切换必须等待本方法成功后才能发布新 `AccountScope`。取消超时会返回错误，
    /// 此时调用方不得继续换绑，否则旧安装任务仍可能写入旧账号目录。
    pub async fn stop_all(&self) -> Result<(), String> {
        let services = {
            let services = self.services.lock().expect("ai runtime registry poisoned");
            services
                .values()
                .map(|entry| entry.service.clone())
                .collect::<Vec<_>>()
        };
        let mut first_error = None;
        for service in services {
            if let Err(error) = service.teardown_for_scope_switch().await {
                first_error.get_or_insert(error);
            }
        }
        if let Some(error) = first_error {
            // 保留缓存，允许协调器在拒绝 scope replace 后重试 teardown。
            return Err(error);
        }
        self.services
            .lock()
            .expect("ai runtime registry poisoned")
            .clear();
        Ok(())
    }

    /// 清除当前账号的全部内存会话；语义与 `stop_all` 相同但名称供切换编排对齐。
    pub async fn clear_sessions(&self) -> Result<(), String> {
        self.stop_all().await
    }

    /// 启动期清理孤儿安装残留。
    ///
    /// 安装任务的状态只存在内存里：宿主中途退出后 staging 目录（可达 10 GB+）会
    /// 一直计入存储用量且无法续用。这一步刻意不依赖任何插件声明——残留可能来自
    /// 已被卸载的插件，那时注册表里已经没有它的记录了。
    pub fn spawn_orphan_cleanup(self: &Arc<Self>) {
        let root = super::runtimes_root(&self.account_scope.snapshot().user_root);
        crate::runtime::spawn_background(async move {
            let removed = tokio::task::spawn_blocking(move || cleanup_orphan_staging(&root)).await;
            match removed {
                Ok(count) if count > 0 => {
                    tracing::info!(target: "ai_runtime", count, "removed orphan staging dirs");
                }
                Err(error) => {
                    tracing::warn!(target: "ai_runtime", %error, "orphan staging cleanup failed");
                }
                _ => {}
            }
        });
    }
}

impl AiRuntimeService {
    async fn teardown_for_scope_switch(&self) -> Result<(), String> {
        super::request::cancel_inflight(self);
        if let Some(sender) = self.cancel.lock().await.clone() {
            let _ = sender.send(true);
        }
        let mut stop_error = None;
        if let Some(mut process) = self.process.lock().await.take() {
            if let Err(error) = kill_adopted(&mut process.child).await {
                stop_error = Some(format!("AI_RUNTIME_STOP_FAILED:{error}"));
            }
        }

        let stopped = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let busy = {
                    let job = self.job.read().await;
                    matches!(job.state.as_str(), "installing" | "cancelling")
                };
                if self.cancel.lock().await.is_none() && !busy {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await;
        if stopped.is_err() {
            return Err("AI_RUNTIME_SCOPE_TEARDOWN_TIMEOUT".to_owned());
        }
        stop_error.map_or(Ok(()), Err)
    }
}

/// 删除所有插件运行时目录下的 staging 残留，返回删除个数。
fn cleanup_orphan_staging(runtimes_root: &Path) -> usize {
    let Ok(plugins) = std::fs::read_dir(runtimes_root) else {
        return 0;
    };
    let mut removed = 0;
    for plugin in plugins.flatten() {
        let Ok(entries) = std::fs::read_dir(plugin.path()) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            // `.staging-` 为历史命名，`.stg-` 为压短后的现行命名。
            if (name.starts_with(".staging-") || name.starts_with(".stg-"))
                && std::fs::remove_dir_all(entry.path()).is_ok()
            {
                removed += 1;
            }
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::AccountScopeSnapshot;

    fn snapshot(user: &str, root: PathBuf) -> AccountScopeSnapshot {
        AccountScopeSnapshot {
            tenant_id: "tenant".to_owned(),
            user_id: user.to_owned(),
            user_hash: format!("hash-{user}"),
            user_root: root,
            ..Default::default()
        }
    }

    fn scoped_registry(scope: Arc<AccountScope>, resources: &Path) -> Arc<AiRuntimeRegistry> {
        AiRuntimeRegistry::new_scoped(
            scope,
            resources,
            Arc::new(crate::security::ApiKeyStore::new(
                "stabledge-ai-runtime-registry-test".to_owned(),
            )),
        )
    }

    #[test]
    fn orphan_cleanup_removes_staging_across_plugins_and_keeps_the_rest() {
        let root = tempfile::tempdir().expect("tempdir");
        let runtimes = root.path().join("ai");
        for plugin in ["com.a.one", "com.b.two"] {
            let dir = runtimes.join(plugin);
            std::fs::create_dir_all(dir.join(".stg-abc")).expect("staging");
            std::fs::create_dir_all(dir.join(".staging-old")).expect("legacy staging");
            std::fs::create_dir_all(dir.join("current")).expect("current");
            std::fs::create_dir_all(dir.join("model")).expect("model");
        }
        assert_eq!(cleanup_orphan_staging(&runtimes), 4);
        for plugin in ["com.a.one", "com.b.two"] {
            let dir = runtimes.join(plugin);
            assert!(dir.join("current").is_dir(), "已装好的运行时不能被清掉");
            assert!(dir.join("model").is_dir(), "用户自放的模型不能被清掉");
            assert!(!dir.join(".stg-abc").exists());
        }
    }

    #[tokio::test]
    async fn scoped_registry_rebuilds_services_after_teardown_and_scope_replace() {
        let roots = tempfile::tempdir().expect("roots");
        let resources = tempfile::tempdir().expect("resources");
        let user_a = roots.path().join("user-a");
        let user_b = roots.path().join("user-b");
        let scope = Arc::new(AccountScope::new(snapshot("a", user_a.clone())));
        let registry = scoped_registry(scope.clone(), resources.path());

        let first = registry.service(crate::ai_runtime::tests::sample_spec());
        assert!(first.root().starts_with(&user_a));
        registry.stop_all().await.expect("teardown old scope");
        scope.replace(snapshot("b", user_b.clone()));

        let second = registry.service(crate::ai_runtime::tests::sample_spec());
        assert!(second.root().starts_with(&user_b));
        assert!(
            !Arc::ptr_eq(&first, &second),
            "旧账号服务实例不得跨 scope 复用"
        );
    }

    #[tokio::test]
    async fn clear_sessions_discards_cached_services() {
        let roots = tempfile::tempdir().expect("roots");
        let resources = tempfile::tempdir().expect("resources");
        let scope = Arc::new(AccountScope::new(snapshot(
            "a",
            roots.path().join("user-a"),
        )));
        let registry = scoped_registry(scope, resources.path());
        let first = registry.service(crate::ai_runtime::tests::sample_spec());

        registry.clear_sessions().await.expect("clear sessions");

        let second = registry.service(crate::ai_runtime::tests::sample_spec());
        assert!(!Arc::ptr_eq(&first, &second), "清理后不得复用旧会话实例");
    }
}
