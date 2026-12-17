//! 运行时状态快照：字段定义、进程存活判定、任务状态归一化、用量采样。
//!
//! 从 `ai_runtime.rs` 拆出，父模块只保留生命周期入口。

use std::path::{Path, PathBuf};

use serde::Serialize;

use super::progress;
use super::{install, AiRuntimeService};
use crate::plugin::layout;

/// 下发给插件 UI 的运行时状态。
///
/// 刻意不含任何凭据：本地令牌只在宿主内存里，远程令牌只在 OS keyring 里，这里
/// 最多回一个"配过没有"的布尔值（工程化要求 §七 SEC7）。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct AiRuntimeStatus {
    pub plugin_id: String,
    pub state: String,
    pub phase: Option<String>,
    pub message: Option<String>,
    pub job_id: Option<String>,
    pub installed: bool,
    pub running: bool,
    pub used_bytes: u64,
    pub budget_bytes: u64,
    pub port: Option<u16>,
    /// 当前阶段已进行多久。让"下载 5.9 GB"这类长任务有可读的时间参照。
    pub phase_elapsed_ms: Option<u64>,
    /// 用量增长速率。不解析任何工具输出，是最可靠的"还活着"证据。
    pub rate_bytes_per_sec: Option<u64>,
    /// 距上次字节增长已过去多久。UI 据此提示"已 N 分钟无进度"。
    pub stalled_ms: Option<u64>,
    /// 上游工具最近一条带百分比的进度行（原文）。
    pub progress: Option<String>,
    /// 模型是否齐备。与 `installed` 刻意分开：运行时装好但模型未放置是常态，
    /// UI 要能分别引导这两件事，而不是笼统显示"未部署"。
    pub model_ready: bool,
    /// 模型目录绝对路径。UI 直接展示，用户也可自行到该目录放文件。
    pub model_dir: String,
    /// 缺失的模型文件清单（相对模型目录）。UI 据此告诉用户还差什么。
    pub model_missing: Vec<String>,
    /// 已核对的模型仓库与 revision。下发给 UI 拼下载命令，避免两处各写一份 sha
    /// 之后悄悄漂移。
    pub model_repo: String,
    pub model_revision: String,
    /// `local`（宿主托管运行时）或 `remote`（连用户自建的同款服务）。
    pub mode: String,
    /// `gpu` 或 `cpu`。决定装哪一路依赖，以及启动是否带 GPU 专属参数。
    pub device: String,
    /// 远程模式的服务地址；本地模式为空串。
    pub base_url: String,
    /// 远程令牌是否已配置。**只回布尔值**，令牌本身绝不出宿主。
    pub remote_token_set: bool,
}

impl AiRuntimeService {
    /// 计入用量统计的目录。
    ///
    /// uv 轮子缓存为绕开 Windows MAX_PATH 被放在 `%LOCALAPPDATA%` 下
    /// （`short_uv_cache_dir`），实测 8.18 GiB，其中 torch 单包 6.88 GiB。
    /// 但**同卷时不能计入**：uv 在 Windows/Linux 上默认用硬链接把包从缓存装进
    /// venv（实测同一个 `.pyd` 同时出现在缓存与 `.venv` 两处，NTFS 只有一份物理
    /// 字节），两边相加会把这 8 GiB 重复计一遍，让存储条虚高、预算校验误触发。
    /// 跨卷时 uv 退化为复制，那才是真的两份，必须计入。
    pub(super) fn usage_dirs(&self) -> Vec<PathBuf> {
        let runtimes = super::runtimes_root(&self.user_root);
        let uv_cache = install::short_uv_cache_dir(&self.root());
        if same_volume(&runtimes, &uv_cache) {
            vec![runtimes]
        } else {
            vec![runtimes, uv_cache]
        }
    }

    /// 带 TTL 的用量采样。目录遍历丢进阻塞线程池：安装期 UI 每 5s 轮询一次，
    /// 而运行时目录下有十几万个解包后的文件，同步遍历会直接卡住 tokio worker。
    /// 全程持锁：并发调用会排队复用同一次测量，而不是各走一遍磁盘。
    async fn sample_usage(&self) -> progress::UsageSample {
        let mut tracker = self.usage.lock().await;
        if let Some(sample) = tracker.cached() {
            return sample;
        }
        let dirs = self.usage_dirs();
        let used = tokio::task::spawn_blocking(move || {
            dirs.iter().map(|dir| layout::directory_usage(dir)).sum()
        })
        .await
        .unwrap_or(0);
        tracker.record(used)
    }

    pub async fn status(&self, budget_bytes: u64) -> AiRuntimeStatus {
        let mut process = self.process.lock().await;
        let exit_status = process
            .as_mut()
            .and_then(|runtime| runtime.child.try_wait().ok().flatten());
        if exit_status.is_some() {
            *process = None;
        }
        let running = process.is_some();
        let port = process.as_ref().map(|runtime| runtime.port);
        drop(process);

        let mut job = self.job.read().await.clone();
        if let Some(exit_status) = exit_status {
            job.state = "failed".to_owned();
            job.phase = Some("companion_exited".to_owned());
            job.message = Some(format!("AI_RUNTIME_PROCESS_EXITED:{exit_status}"));
            *self.job.write().await = job.clone();
        }
        let installed = self.installed();
        if job.state == "not_installed" && installed {
            job.state = if running { "ready" } else { "installed" }.to_owned();
        }
        if installed
            && !running
            && !matches!(
                job.state.as_str(),
                "installing" | "cancelling" | "failed" | "cancelled"
            )
        {
            job.state = "installed".to_owned();
        }
        let busy = matches!(job.state.as_str(), "installing" | "cancelling");
        let sample = self.sample_usage().await;
        let config = self.config();
        // 十来次 stat，可以每次轮询都算；模型是用户自己往目录里放的，宿主无从
        // 得到通知，只能每次快照时重新判定。远程模式下模型在对端机器上，本地
        // 目录必然是空的，此时报"模型缺失"是纯噪音。
        let model_missing = if config.is_remote() {
            Vec::new()
        } else {
            self.model_missing()
        };
        let model = self.spec().model();
        AiRuntimeStatus {
            plugin_id: self.spec().plugin_id().to_owned(),
            state: job.state,
            phase: job.phase,
            message: job.message,
            job_id: job.job_id,
            installed,
            running,
            used_bytes: sample.used_bytes,
            budget_bytes,
            port,
            phase_elapsed_ms: job
                .phase_started
                .map(|at| at.elapsed().as_millis() as u64)
                .filter(|_| busy),
            // 速率与停滞只在安装期间有意义：空闲时用量不变，否则 UI 会一直显示
            // "已停滞 3 小时"这种毫无意义的告警。
            rate_bytes_per_sec: sample.rate_bytes_per_sec.filter(|_| busy),
            stalled_ms: sample.stalled_ms.filter(|_| busy),
            progress: if busy {
                self.log.lock().await.progress()
            } else {
                None
            },
            model_ready: model_missing.is_empty(),
            model_dir: self.resolved_model_dir().to_string_lossy().into_owned(),
            model_missing,
            model_repo: model
                .map(|model| model.repository.clone())
                .unwrap_or_default(),
            model_revision: model
                .map(|model| model.revision.clone())
                .unwrap_or_default(),
            // 令牌本身绝不出宿主：UI 只需知道"配过没有"，用来判断配置是否完整。
            // 只在远程模式下读 keyring——状态快照是每几秒一次的轮询，本地模式没有
            // 理由为此反复叩系统凭据库。
            remote_token_set: config.is_remote()
                && self.remote_token().unwrap_or_default().is_some(),
            mode: config.mode,
            device: config.device,
            base_url: config.base_url,
        }
    }
}

/// 两个路径是否落在同一个卷/文件系统上（决定 uv 是硬链接还是复制）。
fn same_volume(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        // 取盘符前缀比较：目录可能尚未创建，不能依赖 metadata。
        fn prefix(path: &Path) -> Option<String> {
            match path.components().next() {
                Some(std::path::Component::Prefix(prefix)) => {
                    Some(prefix.as_os_str().to_string_lossy().to_lowercase())
                }
                _ => None,
            }
        }
        match (prefix(left), prefix(right)) {
            (Some(left), Some(right)) => left == right,
            // 前缀取不到（非常规路径）时保守认为同卷，宁可少算也不虚报。
            _ => true,
        }
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::MetadataExt;
        // Unix 下目录未创建时 metadata 会失败，逐级上溯到存在的祖先再比较。
        fn device(path: &Path) -> Option<u64> {
            let mut current = Some(path);
            while let Some(candidate) = current {
                if let Ok(meta) = std::fs::metadata(candidate) {
                    return Some(meta.dev());
                }
                current = candidate.parent();
            }
            None
        }
        match (device(left), device(right)) {
            (Some(left), Some(right)) => left == right,
            _ => true,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_volume_detects_matching_and_differing_roots() {
        if cfg!(windows) {
            assert!(same_volume(
                Path::new(r"C:\Users\a\AppData\Roaming"),
                Path::new(r"c:\Users\a\AppData\Local")
            ));
            assert!(!same_volume(
                Path::new(r"C:\Users\a\AppData\Roaming"),
                Path::new(r"D:\cache")
            ));
        }
    }

    #[tokio::test]
    async fn usage_skips_uv_cache_on_the_same_volume() {
        let root = tempfile::tempdir().unwrap();
        let resources = tempfile::tempdir().unwrap();
        let service =
            AiRuntimeService::new_for_tests(root.path().to_owned(), resources.path().to_owned());
        let dirs = service.usage_dirs();
        let uv_cache = install::short_uv_cache_dir(&service.root());
        // 开发机上两者同卷（都在系统盘），因此 uv 缓存不得计入——否则硬链接
        // 共享的 8 GiB 会被重复统计。
        if same_volume(&dirs[0], &uv_cache) {
            assert_eq!(dirs.len(), 1, "同卷时只统计运行时目录，得到 {dirs:?}");
        } else {
            assert!(dirs.contains(&uv_cache), "跨卷时必须计入 uv 缓存");
        }
    }
}
