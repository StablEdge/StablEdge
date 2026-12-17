//! 数据根名下要保护的目录：Linux 上调用临时目录的基目录、产品目录保护要覆盖的那几处，以及沙箱的
//! 可写根不许落进去的那几处（比前一份在 Linux 上多一处整个本机应用目录）。

use std::path::PathBuf;

use super::{DataRoot, SANDBOX_TMP_DIR};

/// 文件凭据库的目录名（`security::keyring::backend`）：Windows 上无凭据集的登录会话（SSH / WinRM）
/// 存在本机应用目录下（[`DataRoot::credentials_dir`]），Linux 钥匙串不可用时存在数据根下。
pub(crate) const CREDENTIALS_DIR: &str = "credentials";

impl DataRoot {
    /// Linux 上 Skill 脚本每次调用的临时目录的基目录 `<本机应用目录>/sandbox-tmp`。放这里而不用系统
    /// 临时目录的原因、目录形状与清理见 `security::skill_script::call_temp`。Linux 上它在产品目录
    /// 保护里（[`Self::protected_app_data_roots`]）：Agent 的文件工具和终端不该从沙箱外面读写正在跑的
    /// 调用的临时文件。沙箱那一侧另有一道：工作区就是它或在它里面的调用不执行（`call_temp::keep_apart`），
    /// 工作区包住它的调用由执行层把它遮住（`sandbox/linux_protected.rs`）。
    /// 两道各管什么见 docs/data-lifecycle.md 的 1.3.4 节。
    pub fn sandbox_tmp_base(&self) -> Option<PathBuf> {
        self.local_app_dir().map(|dir| dir.join(SANDBOX_TMP_DIR))
    }

    /// 文件凭据库目录 `<本机应用目录>/credentials`。取不到系统本机数据目录时为 `None`。
    pub fn credentials_dir(&self) -> Option<PathBuf> {
        self.local_app_dir().map(|dir| dir.join(CREDENTIALS_DIR))
    }

    /// 这个数据根自己的受保护目录：数据根、Skill 快照基目录、文件凭据库目录（里面是仅靠文件 ACL
    /// 保护的凭据，Agent 的文件工具和 shell 不许碰），Linux 上再加调用临时目录的基目录（别的平台
    /// 不用这个目录，调用临时目录在系统临时目录里）。第一项固定是数据根。
    fn own_protected_roots(&self) -> Vec<PathBuf> {
        let mut roots = vec![self.config_dir.clone()];
        roots.extend(self.skill_snapshot_base());
        roots.extend(self.credentials_dir());
        if cfg!(target_os = "linux") {
            roots.extend(self.sandbox_tmp_base());
        }
        roots
    }

    /// 产品目录保护要覆盖的应用数据根：当前数据根的受保护目录（[`Self::own_protected_roots`]）；
    /// 覆盖生效时正式的那几处也照样保护。第一项固定是当前数据根（`ProductScope::app_data_root`
    /// 取第一项）。
    pub fn protected_app_data_roots(&self) -> Vec<PathBuf> {
        let mut roots = self.own_protected_roots();
        if self.e2e_base.is_some() {
            roots.extend(Self::system().own_protected_roots());
        }
        roots
    }

    /// 沙箱的可写根（对话的工作区）不许等于、不许落进去的应用数据类目录：产品目录保护那一份原样在前
    /// （[`Self::protected_app_data_roots`]），Linux 上末尾再加整个本机应用目录。
    ///
    /// 多的这一处只管沙箱，不进产品目录保护：本机应用目录下有 Agent 的文件工具要读的东西（辅助进程的
    /// 解包目录，内置 Skill 的文件在里面）。但工作区放在那里面时，脚本能改应用之后在沙箱外面加载的
    /// 文件，所以那样的调用不执行（`SANDBOX_WORKSPACE_PROTECTED`）。工作区包住本机应用目录（主目录当
    /// 工作区）的调用照常执行，整个目录由执行层遮住（`sandbox/linux_protected.rs`）。别的平台名单不变。
    pub fn sandbox_protected_app_data_roots(&self) -> Vec<PathBuf> {
        let mut roots = self.protected_app_data_roots();
        if cfg!(target_os = "linux") {
            roots.extend(self.local_app_dir());
        }
        roots
    }
}

#[cfg(test)]
mod tests;
