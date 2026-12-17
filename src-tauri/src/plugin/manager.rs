use std::collections::HashMap;
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use tokio::sync::{oneshot, Mutex, RwLock};
use tokio::task::JoinHandle;

use super::generated_protocol;
use super::layout;
use super::process::{self, SandboxedChild};
use super::protocol::{
    RpcError, RpcPayload, RpcRequest, RpcResponse, RpcVersion, MAX_FRAME_BYTES, RPC_TIMEOUT_SECS,
};
use super::registry::PluginRegistry;
use super::runtime_io::{spawn_stderr_reader, spawn_stdout_reader};

struct PluginRuntime {
    child: Mutex<SandboxedChild>,
    stdin: Arc<Mutex<process::PluginStdin>>,
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<RpcResponse>>>>,
    tasks: Mutex<Vec<JoinHandle<()>>>,
}

pub struct PluginManager {
    account_scope: Arc<crate::state::AccountScope>,
    resource_dir: std::path::PathBuf,
    broker_token: Arc<String>,
    lifecycle_emitter: Arc<std::sync::RwLock<Option<super::protocol::LifecycleEmitter>>>,
    registry: PluginRegistry,
    runtimes: RwLock<HashMap<String, Arc<PluginRuntime>>>,
    scope_transition: RwLock<()>,
}

impl PluginManager {
    pub fn for_account_scope(
        account_scope: Arc<crate::state::AccountScope>,
        resource_dir: std::path::PathBuf,
    ) -> Self {
        Self {
            registry: PluginRegistry::for_account_scope(account_scope.clone()),
            account_scope,
            resource_dir,
            broker_token: Arc::new(uuid::Uuid::new_v4().to_string()),
            lifecycle_emitter: Arc::new(std::sync::RwLock::new(None)),
            runtimes: RwLock::new(HashMap::new()),
            scope_transition: RwLock::new(()),
        }
    }

    pub fn registry(&self) -> &PluginRegistry {
        &self.registry
    }

    pub(crate) fn plugin_root(&self) -> std::path::PathBuf {
        self.account_scope
            .snapshot()
            .user_root
            .join(crate::state::paths::PLUGIN)
    }

    pub(crate) fn data_root(&self) -> std::path::PathBuf {
        let user_root = self.account_scope.snapshot().user_root;
        crate::security::UserConfig::load(&user_root)
            .plugin_data_path
            .unwrap_or_else(|| user_root.join(crate::state::paths::PLUGINDATA))
    }

    pub(crate) fn broker_token(&self) -> Arc<String> {
        self.broker_token.clone()
    }

    pub(crate) fn attach_lifecycle_emitter<F>(&self, emitter: F)
    where
        F: Fn(super::protocol::PluginLifecycleEvent) + Send + Sync + 'static,
    {
        if let Ok(mut slot) = self.lifecycle_emitter.write() {
            *slot = Some(Arc::new(emitter));
        }
    }

    /// 主动广播一条生命周期事件。
    ///
    /// 除了插件进程自己死掉（`runtime_io` 那条路），**注册表被改动**也必须广播：
    /// 顶栏贡献槽这类 UI 只订阅 `plugin_lifecycle_changed`，宿主不发就只能等它自己
    /// 30s 轮询——用户装完/启用后盯着顶栏没反应，会以为"必须重启才生效"。
    ///
    /// 先取出 Arc 再调用，不在持锁期间执行 emitter（它会走 Tauri 事件总线）。
    pub(crate) fn emit_lifecycle(&self, event: super::protocol::PluginLifecycleEvent) {
        let emitter = self
            .lifecycle_emitter
            .read()
            .ok()
            .and_then(|slot| slot.clone());
        if let Some(emit) = emitter {
            emit(event);
        }
    }

    pub async fn start(&self, plugin_id: &str) -> Result<(), RpcError> {
        let _scope = self.scope_transition.read().await;
        if self.runtimes.read().await.contains_key(plugin_id) {
            return Ok(());
        }
        let record = self
            .registry
            .get(plugin_id)
            .map_err(db_error)?
            .ok_or_else(|| permanent("PLUGIN_NOT_FOUND", "plugin is not installed"))?;
        if !matches!(record.status.as_str(), "enabled" | "starting" | "enabling") {
            return Err(permanent("PLUGIN_DISABLED", "plugin is disabled"));
        }
        // UI-only plugins are hosted by the workspace iframe runtime and have no
        // executable provider process to start.
        if !record.manifest.has_capability("knowledge_provider") {
            return Ok(());
        }
        let package =
            layout::package_version_dir(&self.plugin_root(), &record.plugin_id, &record.version)
                .map_err(|_| permanent("PLUGIN_RUNTIME_FAILED", "invalid package layout"))?;
        let entrypoint =
            package.join(
                record.manifest.entrypoint.as_deref().ok_or_else(|| {
                    permanent("PLUGIN_RUNTIME_FAILED", "plugin entrypoint missing")
                })?,
            );
        let limits =
            record.manifest.resource_limits.as_ref().ok_or_else(|| {
                permanent("PLUGIN_RUNTIME_FAILED", "plugin resource limits missing")
            })?;
        let instance_id = uuid::Uuid::new_v4().to_string();
        let handshake_token = uuid::Uuid::new_v4().to_string();
        let bundled_python = crate::runtime_bin::python_exe(&self.resource_dir);
        let python = if bundled_python.is_file() {
            Some(bundled_python)
        } else if cfg!(debug_assertions) {
            Some(std::path::PathBuf::from("python"))
        } else {
            None
        };
        let plugin_data_root = layout::ensure_plugin_data_layout(&self.data_root(), plugin_id)
            .map_err(|_| transient("PLUGIN_RUNTIME_FAILED", "plugin data layout unavailable"))?;
        let worker_data_dir = plugin_data_root.join(layout::DATA_DIR);
        // spawn 走阻塞线程池：Windows 首次拉起沙箱要写 AppContainer ACL
        // （阻塞式系统调用），不允许占用 tokio 异步工作线程。
        let mut child = {
            let entrypoint = entrypoint.clone();
            let python = python.clone();
            let plugin_id = plugin_id.to_owned();
            let worker_data_dir = worker_data_dir.clone();
            let instance_id = instance_id.clone();
            let handshake_token = handshake_token.clone();
            let memory_mb = limits.memory_mb;
            let cpu_percent = limits.cpu_percent;
            tokio::task::spawn_blocking(move || {
                process::spawn(
                    &entrypoint,
                    python.as_deref(),
                    &plugin_id,
                    Some(&worker_data_dir),
                    &instance_id,
                    &handshake_token,
                    memory_mb,
                    cpu_percent,
                )
            })
            .await
            .map_err(|_| transient("PLUGIN_RUNTIME_FAILED", "plugin spawn task failed"))?
            .map_err(|_| transient("PLUGIN_RUNTIME_FAILED", "plugin process failed to start"))?
        };
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| transient("PLUGIN_RUNTIME_FAILED", "plugin stdin unavailable"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| transient("PLUGIN_RUNTIME_FAILED", "plugin stdout unavailable"))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| transient("PLUGIN_RUNTIME_FAILED", "plugin stderr unavailable"))?;
        let stdin = Arc::new(Mutex::new(stdin));
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let logs_dir = plugin_data_root.join(layout::LOGS_DIR);

        let reader = spawn_stdout_reader(
            plugin_id.to_owned(),
            stdout,
            stdin.clone(),
            pending.clone(),
            self.registry.clone(),
            logs_dir.clone(),
            self.lifecycle_emitter
                .read()
                .ok()
                .and_then(|slot| slot.clone()),
        );
        let stderr_reader = spawn_stderr_reader(plugin_id.to_owned(), stderr, logs_dir);
        let runtime = Arc::new(PluginRuntime {
            child: Mutex::new(child),
            stdin,
            pending,
            tasks: Mutex::new(vec![reader, stderr_reader]),
        });
        self.runtimes
            .write()
            .await
            .insert(plugin_id.to_owned(), runtime);
        if let Err(error) = self
            .request(
                plugin_id,
                generated_protocol::methods::PLUGIN_HEALTH,
                RpcPayload::Health { handshake_token },
            )
            .await
        {
            let _ = self.stop(plugin_id).await;
            let _ = self.registry.set_status(plugin_id, "failed");
            return Err(error);
        }
        self.registry
            .set_status(plugin_id, "enabled")
            .map_err(db_error)?;
        Ok(())
    }

    pub async fn request(
        &self,
        plugin_id: &str,
        method: &str,
        params: RpcPayload,
    ) -> Result<RpcPayload, RpcError> {
        let runtime = self
            .runtimes
            .read()
            .await
            .get(plugin_id)
            .cloned()
            .ok_or_else(|| permanent("PLUGIN_DISABLED", "plugin is not running"))?;
        let request_id = uuid::Uuid::new_v4().to_string();
        let request = RpcRequest {
            jsonrpc: RpcVersion::V2,
            id: request_id.clone(),
            method: method.to_owned(),
            params,
        };
        let mut encoded = serde_json::to_vec(&request)
            .map_err(|_| permanent("PLUGIN_INVALID_REQUEST", "request serialization failed"))?;
        if encoded.len() > MAX_FRAME_BYTES {
            return Err(permanent(
                "PLUGIN_FRAME_TOO_LARGE",
                "RPC frame exceeds limit",
            ));
        }
        encoded.push(b'\n');
        let (sender, receiver) = oneshot::channel();
        runtime
            .pending
            .lock()
            .await
            .insert(request_id.clone(), sender);
        let write = tokio::time::timeout(
            std::time::Duration::from_secs(RPC_TIMEOUT_SECS),
            runtime.stdin.lock().await.write_all(&encoded),
        )
        .await;
        if !matches!(write, Ok(Ok(()))) {
            runtime.pending.lock().await.remove(&request_id);
            return Err(transient("PLUGIN_RUNTIME_FAILED", "plugin write failed"));
        }
        let response =
            match tokio::time::timeout(std::time::Duration::from_secs(RPC_TIMEOUT_SECS), receiver)
                .await
            {
                Ok(Ok(response)) => response,
                Ok(Err(_)) => {
                    return Err(transient(
                        "PLUGIN_RUNTIME_FAILED",
                        "plugin response channel closed",
                    ));
                }
                Err(_) => {
                    runtime.pending.lock().await.remove(&request_id);
                    return Err(transient("PLUGIN_RPC_TIMEOUT", "plugin request timed out"));
                }
            };
        if let Some(error) = response.error {
            return Err(error);
        }
        response
            .result
            .ok_or_else(|| permanent("PLUGIN_INVALID_REQUEST", "plugin returned no result"))
    }

    pub async fn stop(&self, plugin_id: &str) -> Result<(), RpcError> {
        let runtime = self.runtimes.write().await.remove(plugin_id);
        let Some(runtime) = runtime else {
            return Ok(());
        };
        Self::stop_runtime(runtime).await;
        Ok(())
    }

    async fn stop_runtime(runtime: Arc<PluginRuntime>) {
        for (_, sender) in runtime.pending.lock().await.drain() {
            let _ = sender.send(RpcResponse {
                jsonrpc: RpcVersion::V2,
                id: String::new(),
                result: None,
                error: Some(transient("PLUGIN_RUNTIME_FAILED", "plugin stopped")),
            });
        }
        for task in runtime.tasks.lock().await.drain(..) {
            task.abort();
        }
        runtime.child.lock().await.terminate().await;
    }

    /// Stops every account-bound plugin process and fails all pending RPCs.
    ///
    /// The account switch coordinator must await this before replacing the
    /// shared [`crate::state::AccountScope`].
    pub async fn stop_all(&self) {
        let _scope = self.scope_transition.write().await;
        self.stop_all_during_scope_transition().await;
    }

    async fn stop_all_during_scope_transition(&self) {
        let runtimes = {
            let mut runtimes = self.runtimes.write().await;
            std::mem::take(&mut *runtimes)
        };
        for runtime in runtimes.into_values() {
            Self::stop_runtime(runtime).await;
        }
    }
}

mod errors;
#[cfg(test)]
mod testing;
use errors::{db_error, permanent, transient};
