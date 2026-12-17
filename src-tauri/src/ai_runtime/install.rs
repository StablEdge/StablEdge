use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio::process::Command;
use tokio::sync::{watch, Mutex};

use super::command::run_command;
use super::progress::InstallLog;
use super::{AiRuntimeService, UV_VERSION};
use crate::product::PRODUCT_DIR;

/// 所有联网步骤的"无数据即中止"秒数（git 低速阈值 / uv 与 hf 的读超时）。
///
/// 缺了它整条链路会静默挂死：实测代理会把长连接掐成"Established 但零字节"，
/// git 与 hf 默认都没有超时，会永久等待。宁可报错重试，不要无限期挂着。
pub(super) const HTTP_TIMEOUT_SECS: &str = "60";
/// git 的低速中止：`HTTP_TIMEOUT_SECS` 秒内平均低于 1 KB/s 即失败退出。
const GIT_LOW_SPEED_LIMIT: &str = "http.lowSpeedLimit=1024";
/// 源码获取的重试次数。加了低速中止后 git 会快速失败，重试成本只是重连。
const SOURCE_ATTEMPTS: u32 = 3;

impl AiRuntimeService {
    pub(super) async fn run_install(
        &self,
        companion: Vec<u8>,
        budget_bytes: u64,
        mut cancel: watch::Receiver<bool>,
    ) -> Result<(), String> {
        let root = self.root();
        // staging 目录名刻意压短（Windows MAX_PATH=260：site-packages 里
        // transformers 等包的最深文件在长前缀下会直接超限）。
        let attempt_id = uuid::Uuid::new_v4().simple().to_string();
        let staging = root.join(format!(".stg-{}", &attempt_id[..8]));
        let mut staging_guard = StagingGuard(Some(staging.clone()));
        let current = self.current();
        // Python 解释器不能放进稍后会改名的 staging：venv 在 Windows 的
        // pyvenv.cfg、在 Unix 的 python symlink 都记录绝对路径。放到插件根下的
        // 稳定目录，staging -> current 原子提交后路径仍然有效。
        let python_install_dir = root.join("python");
        // 下载缓存放在 staging 之外的稳定目录：安装失败重试时 uv/hf 可以复用
        // 已下载的轮子与模型分片（数 GB），不必从零再来。成功后统一删除。
        // uv 缓存必须放在**短路径**下：sdist（如 antlr4-python3-runtime）的
        // setuptools 构建发生在缓存目录内，嵌套实测可达 290+ 字符，放在用户
        // 数据深层路径下必然触发 MAX_PATH 写入失败（No such file or directory）。
        let cache_root = root.join(".cache");
        let uv_cache = short_uv_cache_dir(&root);
        let log = self.log.clone();
        // hf_xet 已禁用（见 model.rs），其块缓存对后续安装不再有价值，
        // 实测能占 5 GiB+，留着只是白占预算。
        let _ = std::fs::remove_dir_all(cache_root.join("hf").join("xet"));
        std::fs::create_dir_all(staging.join("companion")).map_err(io_error)?;
        std::fs::write(
            staging
                .join("companion")
                .join(self.spec().companion_entry()),
            companion,
        )
        .map_err(io_error)?;

        self.set_job(
            "installing",
            Some("source"),
            Some("正在获取运行时源码（约 1 分钟）…".to_owned()),
            None,
        )
        .await;
        for attempt in 1..=SOURCE_ATTEMPTS {
            match self.fetch_source(&staging, &mut cancel, &log).await {
                Ok(()) => break,
                Err(error) if error == "AI_RUNTIME_JOB_CANCELLED" => return Err(error),
                Err(error) if attempt < SOURCE_ATTEMPTS => {
                    log.lock().await.push("source", &format!("retry: {error}"));
                    // 半成品仓库会让下次 clone 报"目录非空"，重试前先清掉。
                    let _ = std::fs::remove_dir_all(staging.join("src"));
                    self.set_job(
                        "installing",
                        Some("source"),
                        Some(format!(
                            "源码获取失败，正在重试（第 {} 次，共 {SOURCE_ATTEMPTS} 次）…",
                            attempt + 1
                        )),
                        None,
                    )
                    .await;
                }
                Err(error) => return Err(error),
            }
        }
        self.ensure_budget(budget_bytes)?;

        // 设备偏好决定装哪一路依赖，两者体量可能差一个数量级，提示语要说实话
        // ——而"多大"只有插件知道，宿主报的数字必须来自声明。
        let wants_gpu = self.config().wants_gpu();
        self.set_job(
            "installing",
            Some("python"),
            Some(format!(
                "正在安装 Python 环境与 {} 依赖（需下载约 {} GB，视网络可能需要较长时间；\
                 上方存储用量会持续增长，属正常进度）…",
                if wants_gpu { "GPU" } else { "CPU" },
                self.spec().install_gib(wants_gpu),
            )),
            None,
        )
        .await;
        let python = crate::runtime_bin::python_exe(&self.resource_dir);
        run_command(
            "python_venv",
            Command::new(python)
                .arg("-m")
                .arg("venv")
                .arg(staging.join("bootstrap")),
            &mut cancel,
            &log,
            None,
        )
        .await?;
        let bootstrap_python = bootstrap_python_exe(&staging);
        run_command(
            "bootstrap_uv",
            Command::new(&bootstrap_python)
                .arg("-m")
                .arg("pip")
                .arg("install")
                .arg("--disable-pip-version-check")
                .arg(format!("uv=={UV_VERSION}")),
            &mut cancel,
            &log,
            None,
        )
        .await?;
        let uv = super::bootstrap_uv_exe(&staging);
        let python_version = self.spec().python_version().to_owned();
        run_command(
            "uv_python_install",
            Command::new(&uv)
                .arg("python")
                .arg("install")
                .arg(&python_version)
                .env("UV_PYTHON_INSTALL_DIR", &python_install_dir)
                .env("UV_CACHE_DIR", &uv_cache)
                .env("UV_HTTP_TIMEOUT", HTTP_TIMEOUT_SECS),
            &mut cancel,
            &log,
            None,
        )
        .await?;
        // 两种上游布局走两条路径，选哪条由插件声明：带 pyproject 的 uv 项目
        // `uv sync`；只有 requirements 文件的项目 `uv venv` + `uv pip install -r`。
        // 上游是哪种布局只有插件知道，宿主对着 requirements 项目跑 uv sync 只会
        // 硬失败。两条路径的 venv 都落在 `src/.venv`，启动侧无需分辨。
        if let Some(requirements) = self.spec().requirements() {
            run_command(
                "uv_venv",
                Command::new(&uv)
                    .arg("venv")
                    .arg(staging.join("src").join(".venv"))
                    .arg("--python")
                    .arg(&python_version)
                    .env("UV_PYTHON_INSTALL_DIR", &python_install_dir)
                    .env("UV_CACHE_DIR", &uv_cache)
                    .env("UV_HTTP_TIMEOUT", HTTP_TIMEOUT_SECS),
                &mut cancel,
                &log,
                None,
            )
            .await?;
            let mut pip_requirements = Command::new(&uv);
            pip_requirements
                .arg("pip")
                .arg("install")
                .arg("--python")
                .arg(project_python_exe(&staging.join("src")))
                .arg("-r")
                .arg(staging.join("src").join(requirements))
                .env("UV_PYTHON_INSTALL_DIR", &python_install_dir)
                .env("UV_CACHE_DIR", &uv_cache)
                .env("UV_HTTP_TIMEOUT", HTTP_TIMEOUT_SECS);
            if let Some(backend) = self.spec().torch_backend(wants_gpu) {
                pip_requirements.env("UV_TORCH_BACKEND", backend);
            }
            run_command(
                "uv_pip_requirements",
                &mut pip_requirements,
                &mut cancel,
                &log,
                None,
            )
            .await?;
        } else {
            let mut sync = Command::new(&uv);
            sync.arg("sync").arg("--project").arg(staging.join("src"));
            for extra in self.spec().extras() {
                sync.arg("--extra").arg(extra);
            }
            sync.arg("--python")
                .arg(&python_version)
                .env("UV_PYTHON_INSTALL_DIR", &python_install_dir)
                .env("UV_CACHE_DIR", &uv_cache)
                .env("UV_HTTP_TIMEOUT", HTTP_TIMEOUT_SECS);
            // 只有声明了 torch 构建的运行时才设这个变量：非 torch 项目收到它没有意义。
            // 用环境变量而非 `--torch-backend` 传：uv 对未知参数是硬失败，对未知环境
            // 变量只是忽略。万一 uv 版本不支持，装的还是默认构建（能跑，只是体积没省
            // 下来），而不是整条安装直接崩。真实结果由 verify_torch 打进日志。
            if let Some(backend) = self.spec().torch_backend(wants_gpu) {
                sync.env("UV_TORCH_BACKEND", backend);
            }
            run_command("uv_sync", &mut sync, &mut cancel, &log, None).await?;
        }
        if !self.spec().packages().is_empty() {
            let mut extra_packages = Command::new(&uv);
            extra_packages
                .arg("pip")
                .arg("install")
                .arg("--python")
                .arg(project_python_exe(&staging.join("src")));
            for package in self.spec().packages() {
                extra_packages.arg(package);
            }
            run_command(
                "uv_pip_extra",
                extra_packages
                    .env("UV_PYTHON_INSTALL_DIR", &python_install_dir)
                    .env("UV_CACHE_DIR", &uv_cache)
                    .env("UV_HTTP_TIMEOUT", HTTP_TIMEOUT_SECS),
                &mut cancel,
                &log,
                None,
            )
            .await?;
        }
        self.ensure_budget(budget_bytes)?;
        if self.spec().torch_backend(wants_gpu).is_some() {
            self.verify_torch(&staging, wants_gpu, &mut cancel, &log)
                .await?;
        }
        // 缓存不再需要，及时归还预算；失败/取消时保留以加速重试。
        let _ = std::fs::remove_dir_all(&cache_root);
        let _ = std::fs::remove_dir_all(&uv_cache);
        std::fs::write(staging.join(".installed"), self.spec().revision()).map_err(io_error)?;
        commit_staging(&root, &staging, &current)?;
        staging_guard.0 = None;
        Ok(())
    }

    /// 把"实际装到的 torch 构建 / CUDA 是否可用"打进安装日志。仅在插件声明了
    /// `python.torch_backend` 时执行——那是宿主唯一能知道"这是个 PyTorch 项目"
    /// 的途径。
    ///
    /// `import torch` 失败说明依赖并未完整装好，不能写 `.installed` 标记；CUDA
    /// 不可用则只记提示，因为包本身已完整，用户仍可改用 CPU 模式。
    async fn verify_torch(
        &self,
        staging: &Path,
        wants_gpu: bool,
        cancel: &mut watch::Receiver<bool>,
        log: &Arc<Mutex<InstallLog>>,
    ) -> Result<(), String> {
        const SCRIPT: &str = "import torch;\
            print(f'torch={torch.__version__} cuda={torch.version.cuda} \
available={torch.cuda.is_available()}')";
        run_command(
            "torch_check",
            Command::new(project_python_exe(&staging.join("src")))
                .arg("-c")
                .arg(SCRIPT),
            cancel,
            log,
            None,
        )
        .await?;
        if wants_gpu {
            log.lock().await.push(
                "torch_check",
                &format!(
                    "若上一行显示 available=False，说明这台机器的驱动无法启用 CUDA，\
                     可在配置页改用 CPU 模式重装以省下约 {} GB。",
                    self.spec().install_gib_delta()
                ),
            );
        }
        Ok(())
    }

    /// 取源码：浅过滤 clone + 检出固定 revision。
    ///
    /// 两步都要挂低速中止与 `GIT_TERMINAL_PROMPT=0`：前者防代理静默掐断后永久
    /// 等待，后者防 git 因认证失败弹交互提示而挂住（管道里没人回答）。注意
    /// `--filter=blob:none` 让 checkout 也要联网懒取 blob，所以它同样是联网步骤。
    /// `-c` 通过 `GIT_CONFIG_PARAMETERS` 传给 git 自己派生的 fetch 子进程。
    async fn fetch_source(
        &self,
        staging: &Path,
        cancel: &mut watch::Receiver<bool>,
        log: &Arc<Mutex<InstallLog>>,
    ) -> Result<(), String> {
        let git = crate::runtime_bin::git_exe(&self.resource_dir);
        run_command(
            "git_clone",
            Command::new(&git)
                .arg("-c")
                .arg(GIT_LOW_SPEED_LIMIT)
                .arg("-c")
                .arg(format!("http.lowSpeedTime={HTTP_TIMEOUT_SECS}"))
                .arg("clone")
                .arg("--filter=blob:none")
                .arg("--no-checkout")
                // 管道输出时 git 默认不打进度，加上它日志里才看得到"收了多少"。
                .arg("--progress")
                .arg(self.spec().repository())
                .arg(staging.join("src"))
                .env("GIT_LFS_SKIP_SMUDGE", "1")
                .env("GIT_TERMINAL_PROMPT", "0"),
            cancel,
            log,
            None,
        )
        .await?;
        run_command(
            "git_checkout",
            Command::new(&git)
                .arg("-c")
                .arg(GIT_LOW_SPEED_LIMIT)
                .arg("-c")
                .arg(format!("http.lowSpeedTime={HTTP_TIMEOUT_SECS}"))
                .arg("-C")
                .arg(staging.join("src"))
                .arg("checkout")
                .arg("--detach")
                .arg(self.spec().revision())
                .env("GIT_LFS_SKIP_SMUDGE", "1")
                .env("GIT_TERMINAL_PROMPT", "0"),
            cancel,
            log,
            None,
        )
        .await
    }

    pub(super) fn ensure_budget(&self, budget_bytes: u64) -> Result<(), String> {
        if self.usage() > budget_bytes {
            Err("AI_RUNTIME_BUDGET_EXCEEDED".to_owned())
        } else {
            Ok(())
        }
    }

    /// 清理本插件运行时目录下的 staging 残留。
    ///
    /// 与启动期的 [`super::AiRuntimeRegistry::spawn_orphan_cleanup`] 互为兜底：那边
    /// 扫全部插件（含已卸载的），这边在每次安装入口再兜一次，`install_gate` 保证
    /// 二者不会与真实安装并发。
    pub(super) async fn cleanup_staging(&self) -> Result<(), String> {
        let root = self.root();
        tokio::task::spawn_blocking(move || {
            let Ok(entries) = std::fs::read_dir(root) else {
                return Ok(());
            };
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                // `.staging-` 为历史命名，`.stg-` 为压短后的现行命名。
                if name.starts_with(".staging-") || name.starts_with(".stg-") {
                    std::fs::remove_dir_all(entry.path()).map_err(io_error)?;
                }
            }
            Ok(())
        })
        .await
        .map_err(|error| format!("AI_RUNTIME_CLEANUP_FAILED:{error}"))?
    }
}

fn commit_staging(root: &Path, staging: &Path, current: &Path) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(io_error)?;
    let backup = root.join(format!(".backup-{}", uuid::Uuid::new_v4()));
    let had_current = current.exists();
    if had_current {
        std::fs::rename(current, &backup).map_err(io_error)?;
    }
    if let Err(error) = std::fs::rename(staging, current) {
        if had_current {
            let _ = std::fs::rename(&backup, current);
        }
        return Err(io_error(error));
    }
    if backup.exists() {
        let _ = std::fs::remove_dir_all(backup);
    }
    Ok(())
}

/// 迁移旧版把基础 Python 放在 `current/python` 的布局，并修正 Windows venv
/// 仍指向已删除 staging 的绝对路径。迁移幂等，供服务首次构造时自动修复存量安装。
pub(super) fn repair_legacy_python_layout(root: &Path, current: &Path) -> Result<(), String> {
    let legacy = current.join("python");
    let stable = root.join("python");
    if legacy.is_dir() && !stable.exists() {
        std::fs::rename(&legacy, &stable).map_err(io_error)?;
    }

    #[cfg(windows)]
    {
        let config = current.join("src").join(".venv").join("pyvenv.cfg");
        let Ok(content) = std::fs::read_to_string(&config) else {
            return Ok(());
        };
        let mut changed = false;
        let rewritten = content
            .lines()
            .map(|line| {
                let Some((key, value)) = line.split_once('=') else {
                    return line.to_owned();
                };
                let key = key.trim();
                if !matches!(key, "home" | "executable" | "base-executable") {
                    return line.to_owned();
                }
                let path = Path::new(value.trim());
                let components = path.components().collect::<Vec<_>>();
                let Some(index) = components
                    .iter()
                    .position(|part| part.as_os_str().eq_ignore_ascii_case("python"))
                else {
                    return line.to_owned();
                };
                let relocated = components[index + 1..]
                    .iter()
                    .fold(stable.clone(), |path, part| path.join(part.as_os_str()));
                if !relocated.exists() {
                    return line.to_owned();
                }
                changed = true;
                format!("{key} = {}", relocated.display())
            })
            .collect::<Vec<_>>()
            .join("\n");
        if changed {
            std::fs::write(config, format!("{rewritten}\n")).map_err(io_error)?;
        }
    }
    Ok(())
}

pub(super) fn project_venv_home_exists(project: &Path) -> bool {
    let Ok(content) = std::fs::read_to_string(project.join(".venv").join("pyvenv.cfg")) else {
        return false;
    };
    content.lines().any(|line| {
        line.split_once('=')
            .filter(|(key, _)| key.trim() == "home")
            .is_some_and(|(_, value)| Path::new(value.trim()).exists())
    })
}

fn bootstrap_python_exe(root: &Path) -> PathBuf {
    if cfg!(windows) {
        root.join("bootstrap").join("Scripts").join("python.exe")
    } else {
        root.join("bootstrap").join("bin").join("python")
    }
}

fn project_python_exe(project: &Path) -> PathBuf {
    if cfg!(windows) {
        project.join(".venv").join("Scripts").join("python.exe")
    } else {
        project.join(".venv").join("bin").join("python")
    }
}

fn io_error(error: std::io::Error) -> String {
    format!("AI_RUNTIME_IO_FAILED:{error}")
}

/// uv 缓存的**短路径**位置（如 `C:\Users\<u>\AppData\Local\StablEdge\Cache\ai-uv`）。
///
/// 不能放在 runtime 根（用户数据深层路径）下：sdist 依赖（如 `antlr4-python3-runtime`）的
/// setuptools 构建发生在缓存目录内，嵌套实测可达 290+ 字符，超过 Windows MAX_PATH(260) 后
/// 写文件直接报 "No such file or directory"。取不到系统缓存目录时回落 runtime 根内
/// （仅理论路径，桌面平台 `dirs::cache_dir` 恒有值）。
pub(super) fn short_uv_cache_dir(root: &Path) -> PathBuf {
    dirs::cache_dir()
        .map(|dir| dir.join(PRODUCT_DIR).join("Cache").join("ai-uv"))
        .unwrap_or_else(|| root.join(".cache").join("uv"))
}

struct StagingGuard(Option<PathBuf>);

impl Drop for StagingGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = std::fs::remove_dir_all(path);
        }
    }
}
