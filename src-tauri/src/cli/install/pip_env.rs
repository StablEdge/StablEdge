//! pip 的落点：装进用户自己 Python 的用户级目录，还是装进应用自有环境（`<user_root>/runtime/py-cli`）。
//!
//! 默认用哪一种是数据（[`CLI_INSTALL_PIP_TARGET`]）；计划、模板、准备步骤、安装后定位都只看 [`PipEnv`]，
//! 不按平台分支（用例在 [`super::pip_env_tests`]）：
//!
//! - [`PipEnv::UserSite`]：PATH 里第一个真正的解释器，`pip install --user`；
//! - [`PipEnv::AppEnv`]：每次安装前先用应用自带的 Python 执行 `-m venv <目录>`（[`prepare_steps`]），再用
//!   环境里的解释器执行 `-m pip install`。不动用户的 Python：有的系统不让往系统 Python 的用户级目录装包，
//!   也可能根本没装 pip。命令入口落在环境里解释器所在的目录，登记的就是那里的绝对路径。这个目录不进任何
//!   PATH（里面有 `python` / `pip`，进了 PATH 会盖掉内置运行时），按名调用靠 cli-bin 里的 shim。

use super::constants::PYTHON_EXE_FILE;
use super::package::InstallMode;
use super::platform::{
    PipTarget, CLI_INSTALL_PIP_TARGET, DIR_PY_CLI, PY_ENV_CREATE_ARGS, PY_ENV_PYTHON_SEGMENTS,
};
use std::path::{Path, PathBuf};

/// pip 的落点和所用的解释器（可注入）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PipEnv {
    /// 用 PATH 里第一个真正的解释器（文件名 `python_file`），装进它的用户级目录。
    UserSite { python_file: &'static str },
    /// 应用自有环境：先用 `base_python`（应用自带的 Python）在 `dir` 建独立环境，再用环境里的解释器装。
    AppEnv { base_python: PathBuf, dir: PathBuf },
}

impl PipEnv {
    /// 宿主真实环境下的默认落点。
    pub(super) fn system(bundled_python: PathBuf, user_root: &Path) -> Self {
        match CLI_INSTALL_PIP_TARGET {
            PipTarget::UserSite => Self::UserSite {
                python_file: PYTHON_EXE_FILE,
            },
            PipTarget::AppEnv => Self::AppEnv {
                base_python: bundled_python,
                dir: py_env_dir(user_root),
            },
        }
    }

    pub fn target(&self) -> PipTarget {
        match self {
            Self::UserSite { .. } => PipTarget::UserSite,
            Self::AppEnv { .. } => PipTarget::AppEnv,
        }
    }
}

/// pip 的应用自有环境目录（`{user_root}/runtime/py-cli`）：在用户数据目录里，不随应用升级丢失。
pub fn py_env_dir(user_root: &Path) -> PathBuf {
    user_root
        .join(crate::state::paths::RUNTIME)
        .join(DIR_PY_CLI)
}

/// 应用自有环境里的解释器（只做布局推导，不保证存在：第一次安装前环境还没建）。
pub fn py_env_python(dir: &Path) -> PathBuf {
    let mut path = dir.to_path_buf();
    path.extend(PY_ENV_PYTHON_SEGMENTS);
    path
}

/// 执行安装器之前要先跑的准备命令（程序、参数，按顺序）；大多数安装方式没有。
/// pip 装进应用自有环境时，先建（或修复）这个环境，见 [`PY_ENV_CREATE_ARGS`]。
pub fn prepare_steps(mode: InstallMode, pip: &PipEnv) -> Vec<(PathBuf, Vec<String>)> {
    match (mode, pip) {
        (InstallMode::Pip, PipEnv::AppEnv { base_python, dir }) => {
            let mut args: Vec<String> = PY_ENV_CREATE_ARGS
                .iter()
                .map(|arg| (*arg).to_owned())
                .collect();
            args.push(dir.display().to_string());
            vec![(base_python.clone(), args)]
        }
        _ => Vec::new(),
    }
}

/// 这次安装自己的落点（已知时）：npm 全局是应用的 prefix，pip 装进应用自有环境时是环境里解释器所在的目录。
/// 安装后定位把它排在最前，不被用户 PATH 里的同名旧版本抢先；其他情况没有确定的落点，为 None。
pub fn own_dir(
    mode: InstallMode,
    program: &Path,
    npm_prefix_bin: &Path,
    pip: PipTarget,
) -> Option<PathBuf> {
    match (mode, pip) {
        (InstallMode::NpmGlobal, _) => Some(npm_prefix_bin.to_path_buf()),
        (InstallMode::Pip, PipTarget::AppEnv) => program.parent().map(Path::to_path_buf),
        _ => None,
    }
}
