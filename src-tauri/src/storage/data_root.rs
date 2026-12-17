//! 宿主数据根的唯一解析入口。
//!
//! 正式数据根是 `<系统配置目录>/StablEdge`（Windows 为 `%APPDATA%\StablEdge`）。e2e 测试
//! 通过 [`E2E_DATA_DIR_ENV`] 把它换到一个临时目录（布局见 [`DataRoot::e2e`]），避免登录时
//! 改写正式版的 active identity 与系统凭据库。覆盖只在以下条件**全部**满足时生效：
//!
//! 1. debug 构建（`cfg(debug_assertions)`）；
//! 2. 编译期构建渠道（`STABLEDGE_BUILD_CHANNEL`）不是 release；
//! 3. 渠道是 dev（未设置即 dev），或运行时带了 e2e 标记 [`E2E_MARKER_ENV`]`=1`。
//!
//! 不满足时变量被**忽略**并记 [`codes::E2E_DATA_DIR_REJECTED`]：正式包里任何人设这个变量都
//! 不能把用户数据改道，也不会因此打不开应用。满足条件但值不可用时拒绝启动
//! （[`codes::E2E_DATA_DIR_INVALID`]），避免 e2e 悄悄回落到正式数据根。
//!
//! 日志、`tenants/`、crash、浏览器 profile、sidecar 的 `STABLEDGE_LOG_DIR` 与 `user_root`
//! 全部从 [`config_dir`] 派生；keyring 服务名与默认知识库 / 项目主目录也随覆盖切换。

pub mod codes;
#[cfg(unix)]
mod private_root;
pub(crate) mod protected_roots;
#[cfg(unix)]
pub use private_root::secure_current as secure_root;

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use stabledge_storage_locator::DATA_DIR_NAME;

/// e2e 数据根覆盖变量：值为 e2e 临时目录（绝对路径，上级目录必须存在）。
pub const E2E_DATA_DIR_ENV: &str = "STABLEDGE_E2E_DATA_DIR";
/// e2e 运行时标记（e2e/helpers/env.mjs 注入，与 sidecar fake 通道同一开关）。
pub const E2E_MARKER_ENV: &str = "STABLEDGE_E2E_FAKE_LLM";
/// e2e 标记的开启值。
pub const E2E_MARKER_ON: &str = "1";
/// dev / release 渠道取值（与 scripts/release-channel.mjs 一致）。
pub const CHANNEL_DEV: &str = "dev";
pub const CHANNEL_RELEASE: &str = "release";
/// 正式 keyring 服务名（Windows 凭据目标为 `<user>.stabedge`）。
pub const KEYRING_SERVICE: &str = crate::product::KEYRING_SERVICE;
/// e2e keyring 服务名：凭据目标以 `.stabedge-e2e` 结尾，e2e 结束时按此后缀清理。
pub const E2E_KEYRING_SERVICE: &str = "stabedge-e2e";
/// e2e 临时目录下充当用户主目录的子目录（知识库、项目主目录的默认位置）。
pub const E2E_HOME_DIR: &str = "home";
/// e2e 临时目录下充当系统本机数据目录（`%LOCALAPPDATA%`）的子目录，见 [`DataRoot::local_app_dir`]。
pub const E2E_LOCAL_DIR: &str = "local";
/// Skill 运行快照缓存（Q-94）在本机应用目录下的目录名。名字取短，给 Skill 内相对路径多留余量。
pub const SKILL_SNAPSHOT_DIR: &str = "ss";
/// Linux 上 Skill 脚本每次调用的临时目录在本机应用目录下的目录名，见 [`DataRoot::sandbox_tmp_base`]。
pub const SANDBOX_TMP_DIR: &str = "sandbox-tmp";
/// Linux 上 sidecar、渠道连接器解包目录的基目录名，见 [`DataRoot::unpack_tmp_base`]。
pub const UNPACK_TMP_DIR: &str = "unpack-tmp";

/// 编译期构建渠道；release.mjs 打包时设置，dev 构建通常为空。诊断环境信息也读它。
pub const BUILD_CHANNEL: Option<&str> = option_env!("STABLEDGE_BUILD_CHANNEL");

/// 判定覆盖是否允许的输入，拆出来便于单测。
#[derive(Debug, Clone, Copy)]
pub struct OverrideGate<'a> {
    pub debug_build: bool,
    pub build_channel: Option<&'a str>,
    pub e2e_marker: Option<&'a str>,
}

impl OverrideGate<'_> {
    /// 不允许覆盖时返回原因；允许时 `None`。
    pub fn rejection(&self) -> Option<&'static str> {
        if !self.debug_build {
            return Some("release 构建不接受数据根覆盖");
        }
        let channel = self
            .build_channel
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(CHANNEL_DEV);
        if channel == CHANNEL_RELEASE {
            return Some("release 渠道不接受数据根覆盖");
        }
        if channel != CHANNEL_DEV && self.e2e_marker != Some(E2E_MARKER_ON) {
            return Some("非 dev 渠道且未带 e2e 标记，不接受数据根覆盖");
        }
        None
    }
}

/// 覆盖变量的解析结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolution {
    /// 未设置变量：正式数据根。
    Default,
    /// 覆盖生效：e2e 临时目录。
    Override(PathBuf),
    /// 设了变量但构建不允许：忽略，正式数据根。
    Rejected(&'static str),
    /// 允许覆盖但值不可用：拒绝启动。
    Invalid(String),
}

/// 按门槛与变量原值解析。release 构建下不校验值，一律忽略。
pub fn resolve(gate: OverrideGate<'_>, raw: Option<&OsStr>) -> Resolution {
    let Some(raw) = raw else {
        return Resolution::Default;
    };
    if let Some(reason) = gate.rejection() {
        return Resolution::Rejected(reason);
    }
    match validate_base(Path::new(raw)) {
        Ok(base) => Resolution::Override(base),
        Err(detail) => Resolution::Invalid(detail),
    }
}

fn validate_base(path: &Path) -> Result<PathBuf, String> {
    if path.as_os_str().to_string_lossy().trim().is_empty() {
        return Err(format!("{E2E_DATA_DIR_ENV} 为空"));
    }
    if !path.is_absolute() {
        return Err(format!(
            "{E2E_DATA_DIR_ENV} 必须是绝对路径：{}",
            path.display()
        ));
    }
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .ok_or_else(|| format!("{E2E_DATA_DIR_ENV} 不能是文件系统根：{}", path.display()))?;
    if !parent.is_dir() {
        return Err(format!(
            "{E2E_DATA_DIR_ENV} 的上级目录不存在：{}",
            parent.display()
        ));
    }
    if path.exists() && !path.is_dir() {
        return Err(format!(
            "{E2E_DATA_DIR_ENV} 指向的不是目录：{}",
            path.display()
        ));
    }
    Ok(path.to_path_buf())
}

/// 进程内生效的数据根与随之切换的派生项。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DataRoot {
    /// 数据根（`tenants/`、`logs/`、`system.db` 等都在这里）。
    pub config_dir: PathBuf,
    /// 默认知识库 / 项目主目录的父目录；取不到时为 `None`。
    pub user_home: Option<PathBuf>,
    pub keyring_service: &'static str,
    /// 覆盖生效时的 e2e 临时目录。
    pub e2e_base: Option<PathBuf>,
    /// 变量被忽略的原因（启动日志就绪后补记）。
    pub rejected: Option<&'static str>,
}

impl DataRoot {
    /// 正式数据根。
    pub fn system() -> Self {
        Self {
            config_dir: stabledge_storage_locator::default_config_dir(),
            user_home: dirs::home_dir(),
            keyring_service: KEYRING_SERVICE,
            e2e_base: None,
            rejected: None,
        }
    }

    /// e2e 布局：`<base>/StablEdge` 作数据根（与正式布局同名，落在产品目录保护内），
    /// `<base>/home` 作用户主目录（知识库在保护根之外，Agent 照常可读写）。
    pub fn e2e(base: &Path) -> Self {
        Self {
            config_dir: base.join(DATA_DIR_NAME),
            user_home: Some(base.join(E2E_HOME_DIR)),
            keyring_service: E2E_KEYRING_SERVICE,
            e2e_base: Some(base.to_path_buf()),
            rejected: None,
        }
    }

    /// 由解析结果构造；`Invalid` 返回错误详情。
    pub fn from_resolution(resolution: Resolution) -> Result<Self, String> {
        match resolution {
            Resolution::Default => Ok(Self::system()),
            Resolution::Override(base) => Ok(Self::e2e(&base)),
            Resolution::Rejected(reason) => Ok(Self {
                rejected: Some(reason),
                ..Self::system()
            }),
            Resolution::Invalid(detail) => Err(detail),
        }
    }

    /// 本机（不漫游）应用目录：`<系统本机数据目录>/<DATA_DIR_NAME>`，Windows 上是
    /// `%LOCALAPPDATA%\StablEdge`。目录名与数据根取同一个常量，内部版随渠道改名，两个形态互不共用。
    /// e2e 覆盖生效时为 `<base>/local/<DATA_DIR_NAME>`，不碰正式目录。
    pub fn local_app_dir(&self) -> Option<PathBuf> {
        match &self.e2e_base {
            Some(base) => Some(base.join(E2E_LOCAL_DIR).join(DATA_DIR_NAME)),
            None => dirs::data_local_dir().map(|dir| dir.join(DATA_DIR_NAME)),
        }
    }

    /// Skill 运行快照缓存的基目录 `<本机应用目录>/ss`（Q-94）。它在 user_root 之外，
    /// 按账号再分一层，见 `security::skill_script::snapshot_cache::location`。
    pub fn skill_snapshot_base(&self) -> Option<PathBuf> {
        self.local_app_dir().map(|dir| dir.join(SKILL_SNAPSHOT_DIR))
    }

    /// Linux 上 sidecar、渠道连接器每次启动的解包目录的基目录 `<本机应用目录>/unpack-tmp`，见
    /// `security::skill_script::call_temp::unpack`。不进产品目录保护：内置 Skill 的文件在里面。
    pub fn unpack_tmp_base(&self) -> Option<PathBuf> {
        self.local_app_dir().map(|dir| dir.join(UNPACK_TMP_DIR))
    }
}

static CURRENT: OnceLock<DataRoot> = OnceLock::new();

/// 进程内数据根（首次调用时解析并缓存）。值不可用时写 stderr 并以
/// [`codes::E2E_DATA_DIR_INVALID_EXIT_CODE`] 退出：此时日志目录本身还没定，只能走 stderr。
pub fn current() -> &'static DataRoot {
    CURRENT.get_or_init(|| {
        let marker = std::env::var(E2E_MARKER_ENV).ok();
        let gate = OverrideGate {
            debug_build: cfg!(debug_assertions),
            build_channel: BUILD_CHANNEL,
            e2e_marker: marker.as_deref(),
        };
        let raw = std::env::var_os(E2E_DATA_DIR_ENV);
        match DataRoot::from_resolution(resolve(gate, raw.as_deref())) {
            Ok(root) => root,
            Err(detail) => {
                eprintln!("[{}] {detail}", codes::E2E_DATA_DIR_INVALID);
                std::process::exit(codes::E2E_DATA_DIR_INVALID_EXIT_CODE);
            }
        }
    })
}

/// 把本进程的数据根固定为 `base` 下的隔离布局（同 [`DataRoot::e2e`]），只给终端版
/// `--self-check` 用：不读任何环境变量，发行构建也生效；必须在第一次 [`current`] 之前调用，
/// 已经定下数据根时返回错误。
pub fn install_isolated(base: &Path) -> Result<(), String> {
    let base = validate_base(base)?;
    CURRENT
        .set(DataRoot::e2e(&base))
        .map_err(|_| "数据根已经确定，不能再改为隔离目录".to_owned())
}

/// 数据根目录。
pub fn config_dir() -> PathBuf {
    current().config_dir.clone()
}

/// 用户主目录（默认知识库 / 项目主目录的父目录）。
pub fn user_home_dir() -> Option<PathBuf> {
    current().user_home.clone()
}

/// keyring 服务名。
pub fn keyring_service() -> &'static str {
    current().keyring_service
}

/// Skill 运行快照缓存的基目录；系统本机数据目录取不到时为 `None`（调用方 fail-closed）。
pub fn skill_snapshot_base() -> Option<PathBuf> {
    current().skill_snapshot_base()
}

/// Linux 上 Skill 脚本调用临时目录的基目录；系统本机数据目录取不到时为 `None`（调用方 fail-closed）。
pub fn sandbox_tmp_base() -> Option<PathBuf> {
    current().sandbox_tmp_base()
}

/// Linux 上辅助进程解包目录的基目录；系统本机数据目录取不到时为 `None`（调用方退回系统临时目录）。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn unpack_tmp_base() -> Option<PathBuf> {
    current().unpack_tmp_base()
}

/// 宿主日志就绪后记录本次数据根的来源（覆盖生效 / 变量被忽略）。
pub fn log_resolution() {
    #[cfg(unix)]
    private_root::log_outcome();
    let root = current();
    if let Some(reason) = root.rejected {
        tracing::warn!(
            code = codes::E2E_DATA_DIR_REJECTED,
            env = E2E_DATA_DIR_ENV,
            reason,
            "data root override ignored"
        );
    } else if let Some(base) = &root.e2e_base {
        tracing::info!(env = E2E_DATA_DIR_ENV, base = %base.display(), "e2e data root override active");
    }
}

#[cfg(test)]
mod tests;
