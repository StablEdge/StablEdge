//! P4-5：宿主启动期资源存在性检查（`docs/工程化落地标准.md §5.4`）。
//!
//! 范围 / 非目标：
//!
//! - **范围**：在 `tauri::Builder::setup` 早期、`AppState::initialize` 之前
//!   做一次只读 smoke——确认 sidecar 可执行（或 dev fallback 的
//!   `python/app/main.py`）、bundled CPython/Node/Git 这类启动期就需要的运行时
//!   资源存在；缺失立即返回结构化错误（或 dev warning），让 setup 走"明确"
//!   分支，而不是后面 `SidecarManager::start` 那种"先 spawn 后失败"、或
//!   `shell_execute` 回退系统 PATH 结果跑成 dev 模式的模糊路径。
//! - **非目标**：本文件**不**触磁盘上的用户数据（不读 `<user_root>`、不查
//!   `auth.json` / `device_id`）；它们的存在性约束属于 P4-4 重置语义与 P11
//!   身份重建，本切片只关心"运行时资产"。
//!
//! 错误码字面量集中在 [`codes`] 子模块；前端 `errorCodes.ts` 的同步登记
//! 配套见 P4-A 的 `UI_PREF_SCHEMA_MIGRATION_FAILED` 模式。
//!
//! 设计取舍：
//!
//! - **dev fallback 不做硬错**：`python/app/main.py` 若存在直接放行，dev
//!   模式不依赖 bundle 资源；只在生产路径（`exe_dir/agent-sidecar*`）下
//!   严格判定。判定口径与 `crate::sidecar::binary::find_sidecar_path`
//!   保持一致（P7-7 PR-G 后从 `SidecarManager` 关联函数提到 `binary`
//!   子模块的自由函数）——本模块只复用候选路径列表，不重新发明搜索策略。
//! - **bundled python/node 缺失只是 warning**：`shell_execute` 的 PATH 注入
//!   （见 `crate::runtime_bin`）在 bundled runtime 缺失时回退系统 PATH 的
//!   `python` / `node`；这一行为在 dev 与 P0 时期 GA 已被广泛接受，本切片
//!   不收紧成致命错误，避免误伤当前没把 runtime 打进 bundle 的工作树。
//!   要在 P9 打包正式化时才升格成致命。

use std::path::PathBuf;

pub mod codes {
    pub const SIDECAR_BINARY_MISSING: &str = "RESOURCE_SIDECAR_BINARY_MISSING";
    pub const BUNDLED_PYTHON_MISSING: &str = "RESOURCE_BUNDLED_PYTHON_MISSING";
    pub const BUNDLED_NODE_MISSING: &str = "RESOURCE_BUNDLED_NODE_MISSING";
    pub const BUNDLED_TSX_MISSING: &str = "RESOURCE_BUNDLED_TSX_MISSING";
    pub const PORTABLE_GIT_MISSING: &str = "RESOURCE_PORTABLE_GIT_MISSING";
    pub const OFFICE_WORKER_MISSING: &str = "RESOURCE_OFFICE_WORKER_MISSING";
    pub const RIPGREP_MISSING: &str = "RESOURCE_RIPGREP_MISSING";
    pub const FFMPEG_MISSING: &str = "RESOURCE_FFMPEG_MISSING";
    pub const TERMINAL_BASH_INTEGRATION_MISSING: &str =
        "RESOURCE_TERMINAL_BASH_INTEGRATION_MISSING";
}

/// 缺失资源的结构化报告。
///
/// `hint` 字段刻意不上日志或 IPC payload——它是给开发者看的"如何修复"
/// 提示（例如"请确认 `bundle.externalBin` 已包含 agent-sidecar"），由
/// 调用方在转 setup 失败错误时拼进 message。
#[derive(Debug, Clone)]
pub struct MissingResource {
    pub code: &'static str,
    pub message: String,
    pub fatal: bool,
    pub hint: &'static str,
}

/// 资源候选路径来源——与 `sidecar::binary::find_sidecar_path` 同口径
/// （P7-7 PR-G 后从 `SidecarManager::find_sidecar_path` 重定位），
/// 但只做存在性判断，不返回具体路径（避免和真启动逻辑双源）。
pub fn sidecar_binary_candidates(exe_dir: &std::path::Path) -> Vec<PathBuf> {
    let (plain, triple) = crate::product::bundled_binary_names(crate::product::SIDECAR_BIN_STEM);

    vec![
        exe_dir.join(plain),
        exe_dir.join(&triple),
        exe_dir.join("binaries").join(&triple),
        exe_dir.join("..").join("binaries").join(&triple),
    ]
}

/// dev fallback 的 python 入口——`exe/../../../python/app/main.py`，
/// 与 `sidecar::binary::find_sidecar_path` 中 `dev_main` 同口径
/// （P7-7 PR-G 后从 `SidecarManager::find_sidecar_path` 重定位）。
pub fn dev_sidecar_main(exe_dir: &std::path::Path) -> PathBuf {
    exe_dir
        .join("..")
        .join("..")
        .join("..")
        .join("python")
        .join("app")
        .join("main.py")
}

pub fn office_worker_entry_candidates(
    exe_dir: &std::path::Path,
    resource_dir: &std::path::Path,
) -> Vec<PathBuf> {
    vec![
        resource_dir.join("office-worker").join("worker.mjs"),
        exe_dir
            .join("..")
            .join("..")
            .join("..")
            .join("office-worker")
            .join("worker.mjs"),
    ]
}

/// **唯一对外入口**：检查启动期关键资源。
///
/// 返回 `Vec<MissingResource>`：空 vec → 全部通过；非空 → 上层应据
/// `MissingResource::fatal` 决定是否中断 setup（默认 true 等价于 setup
/// 失败）。
pub fn verify_critical_resources(
    exe_dir: &std::path::Path,
    resource_dir: &std::path::Path,
) -> Vec<MissingResource> {
    // 与 `sidecar::binary::find_sidecar_path` 的 `allow_source` 同一条规则：只有 debug 构建认源码 sidecar。
    verify_critical_resources_with(exe_dir, resource_dir, cfg!(debug_assertions))
}

/// 可注入版本：`allow_dev_main` 为假时 `dev_main` 即使存在也不算 dev。
/// release 的 sidecar 查找不会用它，这里若放行，缺冻结包的安装会晚到 sidecar 启动才报错。
fn verify_critical_resources_with(
    exe_dir: &std::path::Path,
    resource_dir: &std::path::Path,
    allow_dev_main: bool,
) -> Vec<MissingResource> {
    let mut report = Vec::new();

    // 1. sidecar binary 或 dev fallback。
    let dev_main = dev_sidecar_main(exe_dir);
    let has_dev = allow_dev_main && dev_main.exists();
    let candidates = sidecar_binary_candidates(exe_dir);
    let has_prod = candidates.iter().any(|p| p.exists());

    if !has_dev && !has_prod {
        let candidate_summary = candidates
            .iter()
            .map(|p| p.display().to_string())
            .collect::<Vec<_>>()
            .join(", ");
        report.push(MissingResource {
            code: codes::SIDECAR_BINARY_MISSING,
            message: format!(
                "agent-sidecar binary not found; checked candidates=[{candidate_summary}], dev_main={}",
                dev_main.display()
            ),
            fatal: true,
            hint: "Confirm `bundle.externalBin` in tauri.conf.json includes agent-sidecar; or in dev, ensure python/app/main.py exists",
        });
    }

    // 2. bundled CPython（dev 模式回退到系统 python，**warning 不致命**）。
    //    布局来源统一走 `runtime_bin`，与 agent shell PATH 注入同口径，避免双源。
    let bundled_python = crate::runtime_bin::python_exe(resource_dir);
    if !bundled_python.exists() {
        report.push(MissingResource {
            code: codes::BUNDLED_PYTHON_MISSING,
            message: format!(
                "bundled CPython not found at {} (dev fallback to system python will be used)",
                bundled_python.display()
            ),
            fatal: false,
            hint: "Add CPython to bundle.resources for production; dev workflows can use system python",
        });
    }

    // 3. bundled Node（缺失只是 warning：dev 回退系统 PATH 的 node；正式 release
    //    与 bundled CPython 同口径升格为致命）。
    let bundled_node = crate::runtime_bin::node_exe(resource_dir);
    if !bundled_node.exists() {
        report.push(MissingResource {
            code: codes::BUNDLED_NODE_MISSING,
            message: format!(
                "bundled Node.js not found at {} (system node on PATH will be used)",
                bundled_node.display()
            ),
            fatal: false,
            hint: "Add Node.js to bundle.resources (resources/node/) for offline node/npm/npx; system node works otherwise",
        });
    }

    let bundled_tsx = crate::runtime_bin::tsx_entry(resource_dir);
    let development_tsx = crate::runtime_bin::resolve_tsx_entry(resource_dir);
    if !bundled_tsx.exists() && (!has_dev || !development_tsx.exists()) {
        report.push(MissingResource {
            code: codes::BUNDLED_TSX_MISSING,
            message: format!("bundled tsx entry not found at {}", bundled_tsx.display()),
            fatal: !has_dev,
            hint: "Install dependencies and keep tsx plus its runtime dependencies in bundle.resources",
        });
    }

    // 4. 便携 git（缺失只是 warning：运行时回退系统 PATH 的 git，见 `crate::git_bin`）。
    let portable_git = crate::runtime_bin::git_exe(resource_dir);
    if !portable_git.exists() {
        report.push(MissingResource {
            code: codes::PORTABLE_GIT_MISSING,
            message: format!(
                "portable git not bundled at {} (system git on PATH will be used)",
                portable_git.display()
            ),
            fatal: false,
            hint: "Add MinGit to bundle.resources (resources/git/) for offline git; system git works otherwise",
        });
    }

    let office_worker = office_worker_entry_candidates(exe_dir, resource_dir);
    if !office_worker.iter().any(|p| p.exists()) {
        let candidate_summary = office_worker
            .iter()
            .map(|p| p.display().to_string())
            .collect::<Vec<_>>()
            .join(", ");
        report.push(MissingResource {
            code: codes::OFFICE_WORKER_MISSING,
            message: format!("office worker entry not found; checked candidates=[{candidate_summary}]"),
            fatal: false,
            hint: "List office-worker runtime modules and ../office-worker/node_modules/ in bundle.resources (probes and tests excluded); dev workflows should keep office-worker/worker.mjs in repo root",
        });
    }

    let bundled_rg = crate::runtime_bin::rg_exe(resource_dir);
    if crate::runtime_bin::resolve_rg(resource_dir).is_none() {
        report.push(MissingResource {
            code: codes::RIPGREP_MISSING,
            message: format!(
                "ripgrep not found at {} and rg is not available on PATH",
                bundled_rg.display()
            ),
            fatal: false,
            hint: "Add ripgrep to bundle.resources (resources/ripgrep/) for offline grep; dev workflows can use system rg",
        });
    }

    // 音视频转写用的 ffmpeg：缺了只影响转写工具（工具报 MEDIA_TRANSCRIBE_FFMPEG_MISSING），不致命。
    let bundled_ffmpeg = crate::runtime_bin::ffmpeg_exe(resource_dir);
    if !bundled_ffmpeg.is_file() {
        report.push(MissingResource {
            code: codes::FFMPEG_MISSING,
            message: format!("bundled ffmpeg not found at {}", bundled_ffmpeg.display()),
            fatal: false,
            hint: "Keep resources/ffmpeg/ in bundle.resources; build it with scripts/ffmpeg/build-ffmpeg.sh",
        });
    }

    let bash_integration =
        resource_dir.join(crate::terminal::constants::BASH_INTEGRATION_RELATIVE_PATH);
    if !bash_integration.is_file() {
        report.push(MissingResource {
            code: codes::TERMINAL_BASH_INTEGRATION_MISSING,
            message: format!(
                "terminal Bash integration not found at {}",
                bash_integration.display()
            ),
            fatal: cfg!(target_os = "macos"),
            hint: "Add resources/terminal/ to bundle.resources; it provides Bash command history integration",
        });
    }

    report
}

#[cfg(test)]
#[path = "resource_check_tests.rs"]
mod tests;
