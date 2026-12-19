//! 本地 stdio MCP 的可执行文件搜索环境（PATH / PATHEXT）。启动计划（[`super::launch::plan`]
//! 经 [`SearchPath::child_env`] 拿到的子进程 PATH）、启动指纹（[`super::launch::fingerprint_for`]）、
//! 确认卡（`service_view::trust_card`）三处只用这一份，保证「卡上显示的 = 指纹算的 = 实际启动的」。
//!
//! PATH 组成：宿主 PATH 在前，应用自有的 npm 全局 prefix（`runtime/npm-global`，cli_install 的落点）其次，
//! 随包运行时（内置 python / node / git）追加在最后，只取实际存在的目录；由
//! [`compose_search_path`] 拼出，与 CLI 检测、cli_install 找安装器同一函数。顺序和终端相反（终端是内置在前），原因：
//! - MCP 配置是用户照自己机器写的，系统里本来找得到的命令（用户自装的 node / python 等）解析结果
//!   必须和以前一样：已信任服务器的启动指纹不会因为升级而变，依赖系统 Python 包的服务器也不会被
//!   换成内置解释器；
//! - 内置运行时只给原本找不到命令的机器兜底，例如没装 Node 的电脑上的 `npx`。

use super::super::constants_launch::{ENV_PATH, ENV_PATHEXT};
use super::launch::resolve_executable;
use crate::runtime_path::{compose_search_path, host_path_var};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SearchPath {
    /// 宿主 PATH + npm 全局 prefix + 随包运行时目录；都没有时为 `None`。
    pub path: Option<String>,
    /// 宿主 PATHEXT（`None` 时按默认扩展名）。
    pub pathext: Option<String>,
}

impl SearchPath {
    /// 当前进程环境 + 随包运行时。`resource_dir` 拿不到（如部分测试环境）时只用宿主 PATH。
    /// 宿主 PATH 取 [`host_path_var`]：macOS 合并了登录 shell 的 PATH（mac 分支保护清单 §55）。
    pub fn for_host(resource_dir: Option<&Path>, user_root: &Path) -> Self {
        Self::compose(
            resource_dir,
            user_root,
            host_path_var().and_then(|path| path.into_string().ok()),
            std::env::var(ENV_PATHEXT).ok(),
        )
    }

    /// 由给定的宿主 PATH / PATHEXT 组装（测试注入伪造的 resource 目录也走这里）。
    pub fn compose(
        resource_dir: Option<&Path>,
        user_root: &Path,
        host_path: Option<String>,
        pathext: Option<String>,
    ) -> Self {
        let path = compose_search_path(
            host_path.as_deref().map(OsStr::new),
            user_root,
            resource_dir,
        )
        .into_string()
        .ok()
        .filter(|joined| !joined.is_empty());
        Self { path, pathext }
    }

    /// 按本搜索环境定位命令（确认卡与启动指纹用）。
    pub fn resolve(&self, command: &str) -> Option<PathBuf> {
        resolve_executable(command, self.path.as_deref(), self.pathext.as_deref())
    }

    /// 交给启动计划的宿主环境：PATH（键名大小写不敏感）换成本搜索 PATH，其余变量原样；
    /// 哪些变量能传给子进程仍由 [`super::launch::inherited_env`] 的放行名单决定。
    pub fn child_env(&self, host: impl Iterator<Item = (String, String)>) -> Vec<(String, String)> {
        let mut env: Vec<(String, String)> = host
            .filter(|(key, _)| !key.eq_ignore_ascii_case(ENV_PATH))
            .collect();
        if let Some(path) = &self.path {
            env.push((ENV_PATH.to_owned(), path.clone()));
        }
        env
    }
}

#[cfg(test)]
#[path = "search_path_tests.rs"]
pub(crate) mod tests;
