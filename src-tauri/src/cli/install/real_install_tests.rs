//! 真装用例（只在 Unix 上编，`#[ignore]`）：不注入假实现，用生产的 [`SystemEffects`] 把每种来源各装一个小包，
//! 走的是和 `/secure/cli/install/{preview,commit}` 两条路由相同的函数，只是票据表和用户目录是这条用例自己的。
//!
//! 每个来源依次检查：
//! 1. 预览给出绝对路径的安装器（命令原文打印出来，可以看出用的是系统的还是应用自带的）；
//! 2. 装好后登记的路径在应用自有目录里（npm 全局在 `runtime/npm-global`，pip 在 `runtime/py-cli`）；npx 不安装；
//! 3. 新条目是停用的，没有 shim，也不在索引里；
//! 4. 启用后 `runtime/cli-bin/<名字>` 存在、可执行、直接跑得通；索引里有这一条；
//! 5. 在 Agent 子进程的环境（[`agent_shell_env_from_host`]）里用 `/bin/sh -c` 执行索引给的调用写法加
//!    `--version`，退出码 0 且有输出。这一步就是「模型在终端里按名调用」。
//!
//! 要联网（npm、PyPI），要有应用自带的 Python 和 Node：默认在 `src-tauri/resources`
//! （`scripts/linux/prepare-runtimes.mjs` 放的位置），也可以用环境变量 [`ENV_RESOURCES`] 指到别处，
//! 比如安装包解开后的资源目录。用户目录是临时目录，用例结束即删。安装器和 npx 自己的缓存
//! （`~/.npm`、`~/.cache/pip`）不归这条用例管，会留在家目录里。
//!
//! 会往进程里登记资源目录（[`register_resource_dir`]，整个进程只能登记一次），所以单独跑：
//! `cargo test --lib cli::install::real_install_tests -- --ignored --nocapture`。

use super::super::constants::VERSION_ARG;
use super::super::service::{self, Notify};
use super::super::service_tests::Recorder;
use super::super::shim;
use super::super::shim_format::HOST_SHIM;
use super::super::store;
use super::super::types::CliToolStatus;
use super::commit::commit;
use super::dto::{
    CliInstallCommitResponse, CliInstallPreviewResponse, InstallDecision, InstallSource,
};
use super::effects::{Effects, SystemEffects};
use super::pip_env::py_env_dir;
use super::preview::preview;
use super::tests::{commit_request, npx_request, request};
use super::token::CliInstallTokenStore;
use crate::runtime_bin::{node_exe, npm_global_dir, python_exe};
use crate::runtime_path::{agent_shell_env_from_host, is_within, register_resource_dir};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// 资源目录（里面有 `python/`、`node/`）；没设时用仓库里的 `src-tauri/resources`。
const ENV_RESOURCES: &str = "STABLEDGE_REAL_INSTALL_RESOURCES";
const DEFAULT_RESOURCES_DIR: &str = "resources";
const SHELL: &str = "/bin/sh";
const SHELL_COMMAND_FLAG: &str = "-c";
/// 按名执行一次的上限；npx 第一次调用要下载包。
const SHELL_TIMEOUT: Duration = Duration::from_secs(300);
/// 任何人可执行的权限位。
const EXEC_BITS: u32 = 0o111;

#[derive(Clone, Copy)]
enum Kind {
    NpmGlobal,
    Npx,
    Pip,
}

/// 一个来源装哪个包。包都很小、不带编译步骤，命令入口支持 `--version`。
struct Case {
    kind: Kind,
    /// 登记名；npm 全局和 pip 的登记名就是装好后的命令名。
    name: &'static str,
    package: &'static str,
}

const CASES: &[Case] = &[
    Case {
        kind: Kind::NpmGlobal,
        name: "prettier",
        package: "prettier",
    },
    Case {
        kind: Kind::Npx,
        name: "prettier-npx",
        package: "prettier@3.3.3",
    },
    Case {
        kind: Kind::Pip,
        name: "pycodestyle",
        package: "pycodestyle",
    },
];

fn resource_dir() -> PathBuf {
    std::env::var_os(ENV_RESOURCES).map_or_else(
        || Path::new(env!("CARGO_MANIFEST_DIR")).join(DEFAULT_RESOURCES_DIR),
        PathBuf::from,
    )
}

/// 这种来源装进哪个应用自有目录；npx 不安装，没有。
fn own_dir(kind: Kind, user_root: &Path) -> Option<PathBuf> {
    match kind {
        Kind::NpmGlobal => Some(npm_global_dir(user_root)),
        Kind::Pip => Some(py_env_dir(user_root)),
        Kind::Npx => None,
    }
}

fn ensure(ok: bool, what: impl FnOnce() -> String) -> Result<(), String> {
    ok.then_some(()).ok_or_else(what)
}

/// 索引里这一条的调用写法；不在索引里是 None。
fn invocation_of(user_root: &Path, name: &str) -> Result<Option<String>, String> {
    let index = service::index(user_root).map_err(|error| format!("index: {error:?}"))?;
    let tool = index.tools.into_iter().find(|tool| tool.name == name);
    Ok(tool.map(|tool| tool.invocation))
}

/// 在 Agent 子进程的环境里执行一行命令，返回输出的第一行；退出码非 0、没有输出或超时都算失败。
async fn run_in_agent_shell(res: &Path, user_root: &Path, script: &str) -> Result<String, String> {
    let mut cmd = tokio::process::Command::new(SHELL);
    cmd.args([SHELL_COMMAND_FLAG, script])
        .envs(agent_shell_env_from_host(res, user_root))
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    let out = tokio::time::timeout(SHELL_TIMEOUT, cmd.output())
        .await
        .map_err(|_| format!("`{script}` timed out"))?
        .map_err(|error| format!("`{script}` failed to start: {error}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let line = stdout.lines().next().unwrap_or_default().trim();
    ensure(out.status.success() && !line.is_empty(), || {
        let stderr = String::from_utf8_lossy(&out.stderr);
        format!(
            "`{script}` exited with {:?}, stdout `{line}`, stderr: {}",
            out.status.code(),
            stderr.trim()
        )
    })?;
    Ok(line.to_owned())
}

async fn run_case(
    case: &Case,
    effects: &SystemEffects,
    tokens: &CliInstallTokenStore,
    notify: &impl Notify,
) -> Result<(), String> {
    let (res, user) = (effects.resource_dir.as_path(), effects.user_root.as_path());
    let name = case.name;
    let wanted = match case.kind {
        Kind::NpmGlobal => request(name, InstallSource::Npm, case.package),
        Kind::Npx => npx_request(name, case.package),
        Kind::Pip => request(name, InstallSource::Pip, case.package),
    };
    let token = match preview(user, tokens, &wanted, &effects.env()) {
        CliInstallPreviewResponse::Ok {
            preview_token,
            command,
            args,
            ..
        } => {
            println!("[{name}] command: {command} {}", args.join(" "));
            ensure(Path::new(&command).is_absolute(), || {
                format!("installer is not an absolute path: {command}")
            })?;
            preview_token
        }
        other => return Err(format!("preview: {other:?}")),
    };
    let approved = commit_request(&token, InstallDecision::Once, None);
    let response = commit(user, tokens, &approved, effects, notify, Instant::now()).await;
    let CliInstallCommitResponse::Ok {
        installed,
        version,
        path,
        npx,
    } = response
    else {
        return Err(format!("commit: {response:?}"));
    };
    println!("[{name}] registered: path={path:?} version={version:?}");
    let own = own_dir(case.kind, user);
    ensure(installed == own.is_some() && npx == own.is_none(), || {
        format!("installed={installed} npx={npx}")
    })?;
    if let Some(own) = &own {
        let inside = path
            .as_deref()
            .is_some_and(|path| is_within(Path::new(path), own));
        ensure(inside, || format!("outside {}: {path:?}", own.display()))?;
    }
    let status = if own.is_some() {
        CliToolStatus::Installed
    } else {
        CliToolStatus::OnDemand
    };
    let entries = store::load(user).map_err(|error| format!("load: {error:?}"))?;
    let entry = entries.iter().find(|entry| entry.name == name);
    let entry = entry.ok_or("not in the registry")?;
    let fresh = !entry.enabled && entry.status == status;
    ensure(fresh, || format!("new entry: {entry:?}"))?;
    let shim = shim::shim_path(user, name, HOST_SHIM);
    let listed = invocation_of(user, name)?;
    ensure(!shim.exists() && listed.is_none(), || {
        format!("disabled entry has a shim or is in the index: {listed:?}")
    })?;

    service::set_enabled(user, name, true, notify)
        .await
        .map_err(|error| format!("enable: {error:?}"))?;
    let invocation = invocation_of(user, name)?.ok_or("enabled entry is not in the index")?;
    if own.is_some() {
        let meta = std::fs::metadata(&shim).map_err(|error| format!("shim: {error}"))?;
        ensure(meta.permissions().mode() & EXEC_BITS != 0, || {
            format!("shim is not executable: {}", shim.display())
        })?;
        ensure(invocation == name, || format!("invocation `{invocation}`"))?;
        let direct = format!("\"{}\" {VERSION_ARG}", shim.display());
        run_in_agent_shell(res, user, &direct).await?;
    }
    let by_name = format!("{invocation} {VERSION_ARG}");
    let line = run_in_agent_shell(res, user, &by_name).await?;
    println!("[{name}] `{by_name}` -> {line}");
    Ok(())
}

#[tokio::test]
#[ignore = "installs real packages from the network; needs the bundled runtimes (see module docs)"]
async fn real_installs_land_in_app_dirs_and_run_by_name() {
    let res = resource_dir();
    for exe in [python_exe(&res), node_exe(&res)] {
        let found = exe.is_file();
        assert!(found, "missing {}; set {ENV_RESOURCES}", exe.display());
    }
    register_resource_dir(&res);
    let user = tempfile::tempdir().expect("user root");
    println!("resources: {}", res.display());
    println!("user root: {}", user.path().display());
    let effects = SystemEffects {
        resource_dir: res,
        user_root: user.path().to_path_buf(),
    };
    let tokens = CliInstallTokenStore::new();
    let recorder = Recorder::default();
    let notify = recorder.notify();
    let mut failures = Vec::new();
    // 一个一个来：安装锁是全局的，同时装会直接失败。一种来源失败不挡其余的，最后一起报。
    for case in CASES {
        match run_case(case, &effects, &tokens, &notify).await {
            Ok(()) => println!("[{}] ok", case.name),
            Err(reason) => failures.push(format!("[{}] {reason}", case.name)),
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
