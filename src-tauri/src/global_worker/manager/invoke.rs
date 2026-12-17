use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::plugin_worker::types::{WorkerCaller, WorkerExecutionPolicy};

use crate::global_worker::codes::{
    LIVENESS_TIMEOUT_MS, PLUGIN_WORKER_TIMEOUT, PLUGIN_WORKER_UNRESPONSIVE,
};

use super::process::WorkerProcess;
use super::rpc::{ensure_initialized, request, DEFAULT_TIMEOUT_MS};
use super::spawn::{runtime_from_entrypoint, spawn_off_runtime};
use super::GlobalWorkerManager;

const METHOD_HEALTH: &str = "worker.health";
const HEALTH_TIMEOUT_MS: u64 = 5_000;
/// Worker Protocol 2.0 允许的健康状态；`ok` 之类的自造值会被拒绝。
const HEALTH_READY_STATUSES: &[&str] = &["ready", "degraded"];

/// 业务调用超时后判定 Worker 是"慢"还是"冻死"。
///
/// 超时本身不回收进程：Worker 可能只是慢，迟到的应答会按 id 跳过。但事件循环
/// 冻死的 Worker（沙箱内永不返回的同步系统调用、死循环）会让之后每一次调用都
/// 吃满 deadline，只有 `worker.cancel` / 停用能救——能力探测里一个 `execSync`
/// 把整组 Worker 项全拖成"未测"就是这样来的。这里补一次短超时 health：
/// 有应答即保留进程、维持 `PLUGIN_WORKER_TIMEOUT`；无应答即终止进程并升级为
/// `PLUGIN_WORKER_UNRESPONSIVE`，下一次调用走 `has_exited` 路径计入崩溃预算。
async fn settle_timeout(process: &mut WorkerProcess) -> String {
    match request(process, METHOD_HEALTH, json!({}), LIVENESS_TIMEOUT_MS, None).await {
        Ok(_) => PLUGIN_WORKER_TIMEOUT.to_owned(),
        Err(_) => {
            // 传输层错误时 `request` 已经 terminate；再调一次是幂等的。
            process.terminate().await;
            PLUGIN_WORKER_UNRESPONSIVE.to_owned()
        }
    }
}

/// 业务 `worker.invoke` 的统一收尾：仅超时走活性判定，其余错误原样上抛。
pub(super) async fn invoke_response(
    process: &mut WorkerProcess,
    response: Result<Value, String>,
) -> Result<Value, String> {
    let response = match response {
        Err(error) if error == PLUGIN_WORKER_TIMEOUT => return Err(settle_timeout(process).await),
        other => other?,
    };
    response
        .get("output")
        .cloned()
        .ok_or_else(|| "PLUGIN_WORKER_INVALID_RESPONSE".to_owned())
}

impl GlobalWorkerManager {
    /// `policy` 必须是 `service_policy::decide_service_policy` 判定出的生效档，不是调用方传的档位。
    #[allow(clippy::too_many_arguments)]
    pub async fn invoke(
        &self,
        service_id: &str,
        api_major: u32,
        method: &str,
        mut params: Value,
        caller: Value,
        timeout_ms: Option<u64>,
        policy: WorkerExecutionPolicy,
    ) -> Result<Value, String> {
        let (manifest, root) = self.resolve(service_id, api_major)?;
        if !manifest.methods.iter().any(|item| item == method) {
            return Err("GLOBAL_WORKER_METHOD_NOT_DECLARED".to_owned());
        }
        let key = self.service_slot_key(&manifest, policy, &caller)?;
        // 写锁内查表 + 占位：spawn 期间到达的并发调用等待同一次拉起，而不是
        // 各自再 spawn（惊群曾同时发起十几次沙箱拉起，把 tokio 线程池吃满）。
        let slot = {
            let mut processes = self.processes.write().await;
            if let Some(existing) = processes.get(&key).cloned() {
                existing
            } else {
                let created = Arc::new(Mutex::new(
                    self.spawn_service(&manifest, &root, policy).await?,
                ));
                processes.insert(key.clone(), created.clone());
                created
            }
        };
        let mut process = slot.lock().await;
        self.revive_if_exited(
            &mut process,
            &key,
            Some((&manifest.service_id, &manifest.version)),
            || self.spawn_service(&manifest, &root, policy),
        )
        .await?;
        let expected_plugin = format!("service:{}", manifest.service_id);
        ensure_initialized(
            &mut process,
            &expected_plugin,
            &manifest.version,
            &manifest.service_id,
        )
        .await?;
        if !process.declared_methods.contains(method) {
            return Err("GLOBAL_WORKER_METHOD_NOT_DECLARED_BY_RUNTIME".to_owned());
        }
        let source_caller: WorkerCaller = serde_json::from_value(caller.clone())
            .map_err(|_| "PLUGIN_WORKER_INVALID_CALLER".to_owned())?;
        let mut host_caller = source_caller.clone();
        host_caller.worker_id = format!("service:{}", manifest.service_id);
        host_caller.worker_instance_id =
            format!("service:{}@{}", manifest.service_id, manifest.version);
        self.tokens
            .transfer_tokens(&source_caller, &host_caller, &mut params)
            .await?;
        let response = request(
            &mut process,
            "worker.invoke",
            json!({ "operation": method, "input": params, "context": caller }),
            timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(100, 120_000),
            Some((&self.tokens, &host_caller, self, false)),
        )
        .await;
        invoke_response(&mut process, response).await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn invoke_plugin(
        &self,
        key: String,
        root: PathBuf,
        entrypoint: String,
        plugin_id: &str,
        plugin_version: &str,
        worker_id: &str,
        method: &str,
        params: Value,
        caller: Value,
        timeout_ms: Option<u64>,
        policy: WorkerExecutionPolicy,
        memory_mb: u32,
        cpu_percent: u32,
        only_if_running: bool,
    ) -> Result<Value, String> {
        if only_if_running {
            return self
                .invoke_running_plugin(&key, method, params, caller, timeout_ms)
                .await;
        }
        let runtime = runtime_from_entrypoint(&entrypoint)?;
        let data_dir = self.plugin_worker_data_dir(plugin_id)?;
        // 单飞语义同 `invoke`：见上方注释。
        let slot = {
            let mut processes = self.processes.write().await;
            if let Some(existing) = processes.get(&key).cloned() {
                existing
            } else {
                let created = Arc::new(Mutex::new(
                    spawn_off_runtime(
                        &self.resource_dir,
                        &root,
                        Some(&data_dir),
                        runtime,
                        &entrypoint,
                        policy,
                        plugin_id,
                        memory_mb,
                        cpu_percent,
                    )
                    .await?,
                ));
                processes.insert(key.clone(), created.clone());
                created
            }
        };
        let mut process = slot.lock().await;
        self.revive_if_exited(&mut process, &key, None, || {
            spawn_off_runtime(
                &self.resource_dir,
                &root,
                Some(&data_dir),
                runtime,
                &entrypoint,
                policy,
                plugin_id,
                memory_mb,
                cpu_percent,
            )
        })
        .await?;
        ensure_initialized(&mut process, plugin_id, plugin_version, worker_id).await?;
        if !process.declared_methods.contains(method) {
            return Err("PLUGIN_WORKER_METHOD_NOT_DECLARED".to_owned());
        }
        let host_caller: WorkerCaller = serde_json::from_value(caller.clone())
            .map_err(|_| "PLUGIN_WORKER_INVALID_CALLER".to_owned())?;
        let response = request(
            &mut process,
            "worker.invoke",
            json!({ "operation": method, "input": params, "context": caller }),
            timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(100, 120_000),
            Some((&self.tokens, &host_caller, self, true)),
        )
        .await;
        invoke_response(&mut process, response).await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn start_plugin(
        &self,
        key: String,
        root: PathBuf,
        entrypoint: String,
        plugin_id: &str,
        plugin_version: &str,
        worker_id: &str,
        memory_mb: u32,
        cpu_percent: u32,
    ) -> Result<(), String> {
        let runtime = runtime_from_entrypoint(&entrypoint)?;
        let data_dir = self.plugin_worker_data_dir(plugin_id)?;
        // 单飞语义同 `invoke`：见上方注释。
        let slot = {
            let mut processes = self.processes.write().await;
            if let Some(existing) = processes.get(&key).cloned() {
                existing
            } else {
                let created = Arc::new(Mutex::new(
                    spawn_off_runtime(
                        &self.resource_dir,
                        &root,
                        Some(&data_dir),
                        runtime,
                        &entrypoint,
                        WorkerExecutionPolicy::Sandbox,
                        plugin_id,
                        memory_mb,
                        cpu_percent,
                    )
                    .await?,
                ));
                processes.insert(key, created.clone());
                created
            }
        };
        let mut process = slot.lock().await;
        if process.has_exited()? {
            *process = spawn_off_runtime(
                &self.resource_dir,
                &root,
                Some(&data_dir),
                runtime,
                &entrypoint,
                WorkerExecutionPolicy::Sandbox,
                plugin_id,
                memory_mb,
                cpu_percent,
            )
            .await?;
        }
        ensure_initialized(&mut process, plugin_id, plugin_version, worker_id).await?;
        let health = request(
            &mut process,
            METHOD_HEALTH,
            json!({}),
            HEALTH_TIMEOUT_MS,
            None,
        )
        .await?;
        let status = health.get("status").and_then(Value::as_str);
        if !status.is_some_and(|value| HEALTH_READY_STATUSES.contains(&value)) {
            // 状态值不合法的进程留着也没用；回收后下一次 start 会重拉。
            process.terminate().await;
            return Err(format!(
                "PLUGIN_WORKER_HEALTH_INVALID:{}",
                status.unwrap_or_default()
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod liveness_tests {
    //! 超时后的活性判定需要真进程：用系统/内置 Node 起一个不设沙箱的 Worker。

    use super::*;
    use std::path::Path;

    const SHORT_TIMEOUT_MS: u64 = 300;
    const STARTUP_TIMEOUT_MS: u64 = 60_000;

    fn node_available() -> bool {
        let bundled =
            crate::runtime_bin::node_exe(&Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"));
        bundled.exists()
            || std::env::var_os("PATH").is_some_and(|path| {
                std::env::split_paths(&path)
                    .any(|dir| dir.join("node.exe").exists() || dir.join("node").exists())
            })
    }

    async fn spawn_plain_node(script: &str) -> (tempfile::TempDir, WorkerProcess) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("main.mjs"), script).unwrap();
        let process = spawn_off_runtime(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"),
            dir.path(),
            None,
            "node",
            "main.mjs",
            WorkerExecutionPolicy::Unrestricted,
            "liveness-test",
            256,
            25,
        )
        .await
        .expect("spawn plain node worker");
        (dir, process)
    }

    async fn wait_exited(process: &mut WorkerProcess) -> bool {
        for _ in 0..40 {
            if process.has_exited().unwrap() {
                return true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        false
    }

    /// 只是慢（不回 invoke 但回 health）的 Worker：维持 TIMEOUT，进程保留。
    #[tokio::test]
    async fn slow_worker_keeps_timeout_and_survives() {
        if !node_available() {
            eprintln!("skipping: no node runtime");
            return;
        }
        let (_dir, mut process) = spawn_plain_node(
            r#"process.stdin.setEncoding("utf8");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const frame = JSON.parse(line);
    if (frame.method === "worker.health") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: { status: "ready" } }) + "\n");
    }
  }
});
"#,
        )
        .await;
        // 等 Node 起好再计时，冷启动不算进活性探测（否则全量并发下「慢」会被判成「冻死」）。
        let ready = request(
            &mut process,
            METHOD_HEALTH,
            json!({}),
            STARTUP_TIMEOUT_MS,
            None,
        );
        ready
            .await
            .expect("slow worker answers health once started");
        let timed_out = request(
            &mut process,
            "worker.invoke",
            json!({}),
            SHORT_TIMEOUT_MS,
            None,
        )
        .await;
        assert_eq!(timed_out, Err(PLUGIN_WORKER_TIMEOUT.to_owned()));
        let settled = invoke_response(&mut process, timed_out).await;
        assert_eq!(settled, Err(PLUGIN_WORKER_TIMEOUT.to_owned()));
        assert!(
            !process.has_exited().unwrap(),
            "slow worker must be kept alive"
        );
        process.terminate().await;
    }

    /// 主线程冻死（收到任何输入就死循环）的 Worker：升级为 UNRESPONSIVE 并终止进程。
    #[tokio::test]
    async fn frozen_worker_is_terminated_as_unresponsive() {
        if !node_available() {
            eprintln!("skipping: no node runtime");
            return;
        }
        let (_dir, mut process) =
            spawn_plain_node(r#"process.stdin.on("data", () => { for (;;) {} });"#).await;
        let timed_out = request(
            &mut process,
            "worker.invoke",
            json!({}),
            SHORT_TIMEOUT_MS,
            None,
        )
        .await;
        assert_eq!(timed_out, Err(PLUGIN_WORKER_TIMEOUT.to_owned()));
        let settled = invoke_response(&mut process, timed_out).await;
        assert_eq!(settled, Err(PLUGIN_WORKER_UNRESPONSIVE.to_owned()));
        assert!(
            wait_exited(&mut process).await,
            "frozen worker must be terminated"
        );
    }
}
