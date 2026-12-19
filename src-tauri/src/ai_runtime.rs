use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;

use tokio::process::{Child, Command};
use tokio::sync::{watch, Mutex, RwLock};

use crate::plugin::layout;
use crate::process::host_job::kill_adopted;

/// 引导用的 uv 版本。这是宿主自己的工具链选择，不属于插件声明的范围——插件说的是
/// "装什么"，包管理器用哪个版本是宿主的实现细节。
const UV_VERSION: &str = "0.8.14";
const INSTALL_LOG_NAME: &str = "install.log";
/// companion 读取访问令牌的环境变量。这是宿主与 companion 之间的固定契约（连同
/// `--model-dir/--host/--port` 三个参数），任何 AI 运行时插件的脚本都得照它实现。
const COMPANION_TOKEN_ENV: &str = "STABLEDGE_RUNTIME_TOKEN";
/// 模型目录名。**用户自管**：安装流程不再下载模型（见 `model.rs` 的取舍说明），
/// 用户把模型放进这里即可，UI 提供一键打开。刻意不带点前缀——这是要在资源管理器
/// 里给人看的目录，也刻意放在 `current/` 之外：staging 提交会整目录替换 `current`，
/// 模型放里面会被每次重装连带清掉。
const MODEL_DIR_NAME: &str = "model";

/// 状态快照。定义与 [`status`] 模块放在一起——它在那里被组装，字段含义只有对着
/// 组装逻辑看才说得清。
pub use status::AiRuntimeStatus;

#[derive(Debug, Clone)]
struct JobSnapshot {
    state: String,
    phase: Option<String>,
    message: Option<String>,
    job_id: Option<String>,
    phase_started: Option<std::time::Instant>,
}

impl Default for JobSnapshot {
    fn default() -> Self {
        Self {
            state: "not_installed".to_owned(),
            phase: None,
            message: None,
            job_id: None,
            phase_started: None,
        }
    }
}

struct RuntimeProcess {
    child: Child,
    token: String,
    port: u16,
}

pub struct AiRuntimeService {
    /// 该实例服务的插件声明。宿主不再内置任何"装什么"的知识，全从这里取。
    spec: AiRuntimeSpec,
    user_root: PathBuf,
    resource_dir: PathBuf,
    /// 远程模式的访问令牌只进 OS keyring，不落盘（工程化要求 §七 SEC7）。
    keyring: Arc<crate::security::ApiKeyStore>,
    account_scope: crate::state::AccountScopeSnapshot,
    job: RwLock<JobSnapshot>,
    install_gate: Mutex<()>,
    cancel: Mutex<Option<watch::Sender<bool>>>,
    process: Mutex<Option<RuntimeProcess>>,
    client: reqwest::Client,
    /// 远程模式专用：保留系统代理（用户可能正靠它访问那台机器）。
    remote_client: reqwest::Client,
    log: Arc<Mutex<progress::InstallLog>>,
    usage: Mutex<progress::UsageTracker>,
}

impl AiRuntimeService {
    pub fn new(
        user_root: PathBuf,
        resource_dir: PathBuf,
        keyring: Arc<crate::security::ApiKeyStore>,
        account_scope: crate::state::AccountScopeSnapshot,
        spec: AiRuntimeSpec,
    ) -> Self {
        let runtime_root = runtimes_root(&user_root).join(spec.plugin_id());
        if let Err(error) =
            install::repair_legacy_python_layout(&runtime_root, &runtime_root.join("current"))
        {
            tracing::warn!(plugin_id = spec.plugin_id(), %error, "repair legacy AI runtime failed");
        }
        // 日志落在运行时根目录（staging 之外）：安装失败时 staging 会被整棵
        // 删除，日志必须活得比它久，否则最需要日志的那次恰好没有日志。
        let log_path = runtimes_root(&user_root)
            .join(spec.plugin_id())
            .join(INSTALL_LOG_NAME);
        Self {
            spec,
            user_root,
            resource_dir,
            keyring,
            account_scope,
            log: Arc::new(Mutex::new(progress::InstallLog::new(log_path))),
            usage: Mutex::new(progress::UsageTracker::default()),
            job: RwLock::new(JobSnapshot::default()),
            install_gate: Mutex::new(()),
            cancel: Mutex::new(None),
            process: Mutex::new(None),
            client: reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("loopback runtime client"),
            remote_client: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("remote runtime client"),
        }
    }

    /// 测试用构造：keyring 走独立 service name，且这些用例都不进远程模式，
    /// 因此实际不会触达 OS 凭据库。
    #[cfg(test)]
    pub(crate) fn new_for_tests(user_root: PathBuf, resource_dir: PathBuf) -> Self {
        Self::new(
            user_root.clone(),
            resource_dir,
            Arc::new(crate::security::ApiKeyStore::new(
                "stabledge-ai-runtime-test".to_owned(),
            )),
            crate::state::AccountScopeSnapshot {
                auth_tenant_id: "local".into(),
                tenant_id: "default".into(),
                principal_key: "p2_ai_runtime_test".into(),
                storage_tenant_key: "default".into(),
                storage_user_key: "test-user".into(),
                hash_version: 2,
                user_id: "test-user".into(),
                user_hash: "test-user".into(),
                user_root: user_root.clone(),
            },
            tests::sample_spec(),
        )
    }

    pub fn spec(&self) -> &AiRuntimeSpec {
        &self.spec
    }

    fn root(&self) -> PathBuf {
        runtimes_root(&self.user_root).join(self.spec.plugin_id())
    }

    fn current(&self) -> PathBuf {
        self.root().join("current")
    }

    fn installed(&self) -> bool {
        let current = self.current();
        let marker_matches = std::fs::read_to_string(current.join(".installed"))
            .is_ok_and(|revision| revision.trim() == self.spec.revision());
        marker_matches
            && current.join("src").is_dir()
            && project_python_exe(&current.join("src")).is_file()
            && install::project_venv_home_exists(&current.join("src"))
            && bootstrap_uv_exe(&current).is_file()
            && current
                .join(self.spec.companion_working_directory())
                .is_dir()
            && self
                .spec
                .companion_python_paths()
                .iter()
                .all(|path| current.join(path).is_dir())
            && current
                .join("companion")
                .join(self.spec.companion_entry())
                .is_file()
    }

    pub(super) fn model_dir(&self) -> PathBuf {
        self.root().join(MODEL_DIR_NAME)
    }

    /// 真实磁盘占用（同步版，用于安装前校验与 `ensure_budget`）。
    /// 统计范围见 [`Self::usage_dirs`]：uv 缓存同卷时被硬链接共享，不重复计入。
    fn usage(&self) -> u64 {
        self.usage_dirs()
            .iter()
            .map(|dir| layout::directory_usage(dir))
            .sum()
    }

    /// 安装日志尾部（最近若干行，已脱敏）。
    pub async fn log_tail(&self, limit: usize) -> Vec<String> {
        self.log.lock().await.tail(limit)
    }

    pub async fn install(
        self: &Arc<Self>,
        companion: Vec<u8>,
        budget_bytes: u64,
    ) -> Result<AiRuntimeStatus, String> {
        let _gate = self.install_gate.lock().await;
        self.cleanup_staging().await?;
        let headroom = self.spec.headroom_bytes();
        if budget_bytes < headroom {
            return Err(format!(
                "AI_RUNTIME_BUDGET_TOO_SMALL:至少需要预留 {} GiB",
                headroom >> 30
            ));
        }
        if self.usage().saturating_add(headroom) > budget_bytes {
            return Err("AI_RUNTIME_BUDGET_EXCEEDED".to_owned());
        }
        self.spawn_job(
            budget_bytes,
            "preparing",
            move |service, cancel| async move {
                service.run_install(companion, budget_bytes, cancel).await
            },
        )
        .await
    }

    pub async fn cancel(&self) -> bool {
        let sender = self.cancel.lock().await.clone();
        if let Some(sender) = sender {
            self.set_job("cancelling", None, None, None).await;
            sender.send(true).is_ok()
        } else {
            false
        }
    }

    pub async fn start(
        &self,
        companion_bytes: &[u8],
        budget_bytes: u64,
    ) -> Result<AiRuntimeStatus, String> {
        // 远程模式没有本地进程可拉起：连通性由 `health` 回答。
        if self.config().is_remote() {
            return Err("AI_RUNTIME_REMOTE_MODE:远程模式无需启动本地运行时".to_owned());
        }
        if !self.installed() {
            return Err("AI_RUNTIME_NOT_INSTALLED".to_owned());
        }
        // 模型由用户自行放置，缺失是预期路径而非异常：在这里拦住并列出缺什么，
        // 否则 companion 会在加载模型时抛 FileNotFoundError，用户只看到启动失败。
        let missing = self.model_missing();
        if !missing.is_empty() {
            return Err(format!("AI_RUNTIME_MODEL_MISSING:{}", missing.join(", ")));
        }
        {
            let mut process = self.process.lock().await;
            if process
                .as_mut()
                .is_some_and(|runtime| runtime.child.try_wait().ok().flatten().is_none())
            {
                drop(process);
                return Ok(self.status(budget_bytes).await);
            }
            *process = None;
        }

        let port = reserve_loopback_port()?;
        let token = format!("{}{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4());
        let current = self.current();
        let companion = current.join("companion").join(self.spec.companion_entry());
        refresh_companion(&companion, companion_bytes)?;
        let working_directory = current.join(self.spec.companion_working_directory());
        let mut command = Command::new(project_python_exe(&current.join("src")));
        command
            .arg(companion)
            .arg("--model-dir")
            .arg(self.resolved_model_dir())
            .arg("--host")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(port.to_string())
            .env(COMPANION_TOKEN_ENV, &token)
            .current_dir(working_directory)
            .stdin(Stdio::null())
            .kill_on_drop(true);
        if !self.spec.companion_python_paths().is_empty() {
            let python_path = std::env::join_paths(
                self.spec
                    .companion_python_paths()
                    .iter()
                    .map(|path| current.join(path)),
            )
            .map_err(|error| format!("AI_RUNTIME_SPEC_INVALID:{error}"))?;
            command.env("PYTHONPATH", python_path);
        }
        // 兼容旧 companion 所需的环境变量别名来自签名清单；宿主不认识具体插件，
        // 也不永久保留某个插件的历史变量名。
        for alias in self.spec.token_env_aliases() {
            command.env(alias, &token);
        }
        // GPU 专属参数（如 `--fp16`）由插件声明：CPU 上多数半精度算子没有实现，
        // 开了不是报错就是更慢，而哪些参数属于这一类只有插件自己知道。
        if self.config().wants_gpu() {
            command.args(self.spec.gpu_args());
        }
        crate::process::no_window::apply_tokio(&mut command);
        let child = runtime_process::spawn_logged(&mut command, self.log.clone())?;
        *self.process.lock().await = Some(RuntimeProcess { child, token, port });
        self.set_job("starting", Some("model_loading"), None, None)
            .await;
        Ok(self.status(budget_bytes).await)
    }

    pub async fn health(&self) -> Result<serde_json::Value, String> {
        let endpoint = self.resolve_endpoint().await?;
        let response = self
            .http_client()
            .get(format!("{}{}", endpoint.base, self.spec.health_path()))
            .bearer_auth(endpoint.token)
            .timeout(std::time::Duration::from_secs(10))
            .send()
            .await
            .map_err(|error| format!("AI_RUNTIME_NOT_READY:{error}"))?;
        if !response.status().is_success() {
            return Err(format!("AI_RUNTIME_NOT_READY:{}", response.status()));
        }
        let body: serde_json::Value = response
            .json()
            .await
            .map_err(|error| format!("AI_RUNTIME_INVALID_RESPONSE:{error}"))?;
        if body.get("status").and_then(serde_json::Value::as_str) != Some("ready") {
            return Err("AI_RUNTIME_NOT_READY:model_loading".to_owned());
        }
        self.set_job("ready", Some("ready"), None, None).await;
        Ok(body)
    }

    pub async fn stop(&self, budget_bytes: u64) -> Result<AiRuntimeStatus, String> {
        if let Some(mut process) = self.process.lock().await.take() {
            kill_adopted(&mut process.child)
                .await
                .map_err(|error| format!("AI_RUNTIME_STOP_FAILED:{error}"))?;
        }
        self.set_job(
            if self.installed() {
                "installed"
            } else {
                "not_installed"
            },
            None,
            None,
            None,
        )
        .await;
        Ok(self.status(budget_bytes).await)
    }

    pub async fn uninstall(&self, budget_bytes: u64) -> Result<AiRuntimeStatus, String> {
        if self.cancel().await {
            for _ in 0..100 {
                if self.cancel.lock().await.is_none() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            if self.cancel.lock().await.is_some() {
                return Err("AI_RUNTIME_CANCEL_TIMEOUT".to_owned());
            }
        }
        let _ = self.stop(budget_bytes).await;
        let root = self.root();
        let uv_cache = install::short_uv_cache_dir(&root);
        // 卸载删的是运行时字节，不是用户的接入偏好：整棵删完后把模式/设备/地址写
        // 回去，否则选过 CPU 的用户重装时会被默默换回 GPU（多装几个 GB 的依赖）。
        let config = self.config();
        if root.exists() {
            tokio::task::spawn_blocking(move || std::fs::remove_dir_all(root))
                .await
                .map_err(|error| format!("AI_RUNTIME_UNINSTALL_FAILED:{error}"))?
                .map_err(|error| format!("AI_RUNTIME_UNINSTALL_FAILED:{error}"))?;
        }
        let _ = self.save_config(&config.mode, &config.device, &config.base_url, None);
        // 短路径 uv 缓存位于 runtime 根之外，卸载时一并清理。
        let _ = std::fs::remove_dir_all(uv_cache);
        self.set_job("not_installed", None, None, None).await;
        Ok(self.status(budget_bytes).await)
    }

    /// 发请求用的 HTTP 客户端。
    ///
    /// 本地模式恒指向 127.0.0.1，必须绕开系统代理（`no_proxy`），否则 fake-ip 类
    /// 代理会把回环请求也劫走。远程模式相反：用户可能正靠代理访问那台机器，得用
    /// 默认客户端。两者都禁跟随重定向——带着 Bearer 令牌跳到别的主机是泄露。
    fn http_client(&self) -> &reqwest::Client {
        if self.config().is_remote() {
            &self.remote_client
        } else {
            &self.client
        }
    }

    async fn set_job(
        &self,
        state: &str,
        phase: Option<&str>,
        message: Option<String>,
        job_id: Option<String>,
    ) {
        let mut job = self.job.write().await;
        let phase = phase.map(str::to_owned);
        // 阶段计时只在阶段真正变化时重置，否则每次 set_job 都会把"已进行"清零。
        if job.phase != phase {
            job.phase_started = Some(std::time::Instant::now());
            if let Some(name) = &phase {
                self.log
                    .lock()
                    .await
                    .push("phase", &format!("--> {state} / {name}"));
            }
        }
        if let Some(text) = &message {
            self.log.lock().await.push(state, text);
        }
        job.state = state.to_owned();
        job.phase = phase;
        job.message = message;
        if job_id.is_some() {
            job.job_id = job_id;
        }
    }
}

mod command;
mod endpoint;
mod fs_layout;
pub mod hardware;
pub(crate) mod install;
mod job;
mod model;
pub mod progress;
mod registry;
mod request;
mod runtime_process;
mod spec;
mod status;
#[cfg(test)]
mod tests;

use fs_layout::{
    bootstrap_uv_exe, project_python_exe, refresh_companion, reserve_loopback_port, runtimes_root,
};

pub use registry::AiRuntimeRegistry;
pub use request::{RequestBlob, RequestBody};
pub use spec::AiRuntimeSpec;
