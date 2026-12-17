//! 用户自管的模型目录：就绪判定、一键打开、可选的镜像自动下载。
//!
//! **为什么模型不再是安装流程的一部分**：实测用户链路上 `hf_xet` 与 `git` 都会
//! 出现同一种静默挂死——TCP 连接 Established、进程零 CPU、零写入、且工具自身没有
//! 超时（观测到过 `git index-pack` 收下包头后 7 分钟不动，对端是代理的 fake-ip
//! 地址）。把几个 GB 的模型压在安装流程里，等于把整条部署链路押在最脆弱的一段上：任何
//! 一次中断都让前面装好的整棵依赖一起白费。
//!
//! 改成：安装只做源码与 Python 环境（全是可重试的小文件），模型交给用户用浏览器
//! 或下载器取回后放进固定目录——这类工具有断点续传、有分流规则、失败可见。自动
//! 下载保留为可选项，默认走镜像。

use std::path::PathBuf;
use std::sync::Arc;

use tokio::process::Command;
use tokio::sync::watch;

use super::command::{
    run_command, MODEL_DOWNLOAD_ATTEMPTS, MODEL_STALL_LIMIT, MODEL_STALL_POLL, STALLED_PREFIX,
};
use super::progress::StallWatch;
use super::spec::ModelDownload;
use super::{install, AiRuntimeService, AiRuntimeStatus};

impl AiRuntimeService {
    /// 模型实际所在目录。旧版布局（IndexTTS 0.2.7 及更早装进 `current/checkpoints`）
    /// 由清单的 `model.legacy_dir` 声明：识别得到就继续用，不逼已装好的用户重下。
    pub fn resolved_model_dir(&self) -> PathBuf {
        let Some(model) = self.spec().model() else {
            return self.model_dir();
        };
        let probe = model.files.first().map(String::as_str).unwrap_or_default();
        match &model.legacy_dir {
            Some(dir) if self.current().join(dir).join(probe).is_file() => self.current().join(dir),
            _ => self.model_dir(),
        }
    }

    /// 缺失的模型文件清单（相对模型目录）。为空即就绪。
    ///
    /// 宿主先判定一遍，避免"部署显示成功、一启动就 500"。清单来自插件声明，与
    /// companion 自己的必需文件校验是同一份事实的两处表达。
    pub fn model_missing(&self) -> Vec<String> {
        let Some(model) = self.spec().model() else {
            return Vec::new();
        };
        let dir = self.resolved_model_dir();
        model
            .files
            .iter()
            .filter(|name| !dir.join(name).is_file())
            .cloned()
            .collect()
    }

    /// 在系统文件管理器中打开模型目录。不存在时先创建——否则用户点了按钮什么也
    /// 不会发生，而"目录还没建"恰恰是最需要这个按钮的时候。
    pub fn open_model_dir(&self) -> Result<PathBuf, String> {
        let dir = self.resolved_model_dir();
        std::fs::create_dir_all(&dir).map_err(|error| format!("AI_RUNTIME_IO_FAILED:{error}"))?;
        crate::security::open_path(&dir).map_err(|e| format!("AI_RUNTIME_OPEN_FAILED:{e}"))?;
        Ok(dir)
    }

    /// 在系统浏览器打开模型下载页。
    ///
    /// 插件 iframe 是 `sandbox="allow-scripts"`（无 `allow-popups`），自己开不了
    /// 外链，只能由宿主代打开。**URL 由宿主按枚举名拼出**，插件传不进任意网址——
    /// 否则这就成了"让宿主打开任意链接"的通用能力。
    pub fn open_model_source(&self, source: &str) -> Result<String, String> {
        let url = self
            .spec()
            .model_source_url(source)
            .ok_or_else(|| format!("AI_RUNTIME_MODEL_SOURCE_UNKNOWN:{source}"))?;
        crate::security::open_url_str(&url).map_err(|e| format!("AI_RUNTIME_OPEN_FAILED:{e}"))?;
        Ok(url)
    }

    /// 可选的模型自动下载。运行时装好后才能用（复用其中的 uv 与 Python 环境）。
    ///
    /// `source` 是声明里的来源枚举名，不是 URL——同 `open_model_source`。
    pub async fn download_model(
        self: &Arc<Self>,
        budget_bytes: u64,
        source: &str,
    ) -> Result<AiRuntimeStatus, String> {
        if !self.installed() {
            return Err("AI_RUNTIME_NOT_INSTALLED".to_owned());
        }
        let target = self
            .spec()
            .model_download(source)
            .ok_or_else(|| format!("AI_RUNTIME_MODEL_SOURCE_UNKNOWN:{source}"))?;
        let _gate = self.install_gate.lock().await;
        self.spawn_job(budget_bytes, "model", move |service, cancel| async move {
            service
                .run_model_download(budget_bytes, target, cancel)
                .await
        })
        .await
    }

    async fn run_model_download(
        &self,
        budget_bytes: u64,
        target: ModelDownload,
        mut cancel: watch::Receiver<bool>,
    ) -> Result<(), String> {
        let model = self
            .spec()
            .model()
            .ok_or("AI_RUNTIME_MODEL_NOT_DECLARED")?
            .clone();
        let root = self.root();
        let uv = super::bootstrap_uv_exe(&self.current());
        if !uv.is_file() {
            return Err("AI_RUNTIME_UV_MISSING:运行时环境不完整，请重新部署".to_owned());
        }
        let model_dir = self.model_dir();
        let cache_dir = root.join(".cache").join("model");
        let uv_cache = install::short_uv_cache_dir(&root);
        let log = self.log.clone();
        self.set_job(
            "installing",
            Some("model"),
            Some(format!(
                "正在下载模型 {}（约 {:.1} GB，来源：{}）。可随时取消，\
                 已下载部分会续传；也可取消后自行下载并放入模型文件夹…",
                model.repository,
                model.approx_gib,
                target.label()
            )),
            None,
        )
        .await;
        for attempt in 1..=MODEL_DOWNLOAD_ATTEMPTS {
            // 看门狗只盯下载目录：这一步可断点续传，杀掉重来是安全的。
            let stall = StallWatch::new(
                vec![model_dir.clone(), cache_dir.clone()],
                MODEL_STALL_LIMIT,
                MODEL_STALL_POLL,
            );
            let mut command = Command::new(&uv);
            command
                .arg("run")
                .arg("--project")
                .arg(self.current().join("src"))
                // 不要顺手同步项目环境：安装结束时 uv 缓存已删，一次 sync 会为了
                // 校验整棵依赖重新联网，而这里只需要一个临时的下载器叠加层。
                .arg("--no-sync");
            let step = self.add_download_args(&mut command, &target, &model_dir, &cache_dir);
            command
                .env("UV_PYTHON_INSTALL_DIR", self.current().join("python"))
                .env("UV_CACHE_DIR", &uv_cache)
                .env("UV_HTTP_TIMEOUT", install::HTTP_TIMEOUT_SECS);
            let result = run_command(step, &mut command, &mut cancel, &log, Some(stall)).await;
            match result {
                Ok(()) => break,
                Err(error)
                    if error.starts_with(STALLED_PREFIX) && attempt < MODEL_DOWNLOAD_ATTEMPTS =>
                {
                    self.set_job(
                        "installing",
                        Some("model"),
                        Some(format!(
                            "下载停滞超过 {} 分钟，已重启下载（第 {} 次尝试，\
                             已下载部分会续传）…",
                            MODEL_STALL_LIMIT.as_secs() / 60,
                            attempt + 1
                        )),
                        None,
                    )
                    .await;
                }
                Err(error) => return Err(error),
            }
        }
        let missing = self.model_missing();
        if !missing.is_empty() {
            return Err(format!(
                "AI_RUNTIME_MODEL_INCOMPLETE:下载结束但仍缺少 {}",
                missing.join(", ")
            ));
        }
        let _ = std::fs::remove_dir_all(&cache_dir);
        let _ = std::fs::remove_dir_all(&uv_cache);
        self.ensure_budget(budget_bytes)
    }

    /// 按来源补齐下载器的参数与环境变量，返回日志里的步骤名。
    ///
    /// 两个平台各有各的 CLI：HF 那套的坑（xet 挂死、无读超时）在 ModelScope 上
    /// 不存在，反过来 ModelScope 也没有 HF 的 commit sha 体系——所以这里不是
    /// "同一个下载器换个 endpoint"，而是两条各自成立的路径。
    fn add_download_args(
        &self,
        command: &mut Command,
        target: &ModelDownload,
        model_dir: &std::path::Path,
        cache_dir: &std::path::Path,
    ) -> &'static str {
        match target {
            ModelDownload::HuggingFace {
                endpoint,
                repository,
                revision,
            } => {
                command
                    .arg("--with")
                    .arg("huggingface-hub[cli]")
                    .arg("hf")
                    .arg("download")
                    .arg(repository)
                    .arg("--revision")
                    .arg(revision)
                    .arg("--local-dir")
                    .arg(model_dir)
                    .env("HF_HOME", cache_dir)
                    .env("HF_ENDPOINT", endpoint)
                    // 关掉 hf_xet：实测它会挂死成僵尸态（零 CPU、零连接、零写入
                    // 且不自愈）。普通 HTTP 下载器慢一些，但有超时、有 Range 续传。
                    .env("HF_HUB_DISABLE_XET", "1")
                    // 单次读取无数据的超时。缺了它，代理静默掐断连接后进程会一直等。
                    .env("HF_HUB_DOWNLOAD_TIMEOUT", install::HTTP_TIMEOUT_SECS);
                "hf_download"
            }
            ModelDownload::ModelScope {
                repository,
                revision,
            } => {
                command
                    .arg("--with")
                    .arg("modelscope")
                    .arg("modelscope")
                    .arg("download")
                    .arg("--model")
                    .arg(repository)
                    .arg("--revision")
                    .arg(revision)
                    .arg("--local_dir")
                    .arg(model_dir)
                    .env("MODELSCOPE_CACHE", cache_dir);
                "modelscope_download"
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn service() -> (tempfile::TempDir, Arc<AiRuntimeService>) {
        let root = tempfile::tempdir().unwrap();
        let resources = tempfile::tempdir().unwrap();
        let service = Arc::new(AiRuntimeService::new_for_tests(
            root.path().to_owned(),
            resources.path().to_owned(),
        ));
        (root, service)
    }

    fn declared_files(service: &AiRuntimeService) -> Vec<String> {
        service
            .spec()
            .model()
            .expect("model declared")
            .files
            .clone()
    }

    #[test]
    fn model_missing_lists_every_declared_entry_when_empty() {
        let (_guard, service) = service();
        assert_eq!(service.model_missing(), declared_files(&service));
    }

    #[test]
    fn model_missing_is_empty_once_all_files_exist() {
        let (_guard, service) = service();
        let dir = service.model_dir();
        for name in declared_files(&service) {
            let path = dir.join(&name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"x").unwrap();
        }
        assert!(service.model_missing().is_empty());
    }

    /// 旧布局（模型在 `current/checkpoints`）必须继续被认作就绪，否则已装好的
    /// 用户升级后会被要求重新下载 5.9 GB。
    #[test]
    fn resolved_model_dir_prefers_the_declared_legacy_dir() {
        let (_guard, service) = service();
        let legacy = service.current().join("checkpoints");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join(&declared_files(&service)[0]), b"x").unwrap();
        assert_eq!(service.resolved_model_dir(), legacy);
    }

    #[test]
    fn download_model_requires_installed_runtime() {
        let (_guard, service) = service();
        let error = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(service.download_model(64 << 30, "mirror"))
            .unwrap_err();
        assert_eq!(error, "AI_RUNTIME_NOT_INSTALLED");
    }
}
