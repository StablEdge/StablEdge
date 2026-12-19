use super::protected::{ContainedProtected, ProtectedRoots};
use super::SandboxError;
use std::path::PathBuf;

/// 脚本超时上限，取自 `protocol/skill-script-v1` 生成的契约常量（Sidecar 的网关超时据此相加得出）。
pub const SANDBOX_MAX_TIMEOUT_SECS: u64 =
    crate::security::skill_script::generated_contract::SKILL_SCRIPT_MAX_TIMEOUT_SECONDS as u64;
pub const SANDBOX_MAX_OUTPUT_BYTES: usize = 32_768;
pub const SANDBOX_DEFAULT_MEMORY_BYTES: usize = 512 * 1024 * 1024;
pub const SANDBOX_DEFAULT_CPU_PERCENT: u32 = 50;
/// 一次调用（或一个长驻 Worker）里所有进程加起来最多用多少内存：每进程上限的这么多倍，再加
/// [`SANDBOX_GROUP_MEMORY_HEADROOM_BYTES`]。只由 [`group_memory_bytes`] 用，各平台不各算各的。
// 这一轮只有 Linux 后端调，别的平台上没人用；Windows 接上后去掉这三处 `cfg_attr`。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub const SANDBOX_GROUP_MEMORY_MULTIPLIER: u64 = 4;
/// 整组上限里再加的余量：沙箱自己的几个进程和页缓存的零头。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub const SANDBOX_GROUP_MEMORY_HEADROOM_BYTES: u64 = 64 * 1024 * 1024;

/// 整组内存上限（字节）：每进程上限 × 倍数 ＋ 余量。永远由每进程上限推出来，调用方不单独给，
/// 所以不会出现「整组比单个还小」的组合。大到溢出时停在 `u64::MAX`，不 panic。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn group_memory_bytes(per_process_bytes: u64) -> u64 {
    per_process_bytes
        .saturating_mul(SANDBOX_GROUP_MEMORY_MULTIPLIER)
        .saturating_add(SANDBOX_GROUP_MEMORY_HEADROOM_BYTES)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeKind {
    Python,
    Node,
    TypeScript,
    Bash,
    /// 预留：原生二进制脚本。目前没有任何入口会推断出该运行时
    /// （`skill_script::runtime` 只按扩展名 / 名字映射到上面四种），
    /// 沙箱侧对它统一返回 `UnsupportedRuntime`。等原生脚本落地时删掉此 allow。
    #[allow(dead_code)]
    Native,
}

#[derive(Debug, Clone)]
pub enum NetworkPolicy {
    /// 完全断网：不申请 WFP lease、不授 InternetClient。Skill 脚本每次调用都走代理，生产路径
    /// 已不再构造它；保留给不依赖 WFP 服务的 AppContainer 冒烟测试与策略形状测试。
    #[cfg_attr(not(test), allow(dead_code))]
    Deny,
    /// 本次调用的 CONNECT 代理：任意 https 网站（包括内网、任意端口）。WFP 另放行脚本主动连本机回环
    /// 任意 TCP 端口（只放出站，不放监听/接受）；macOS 后端仍只放行代理端口。
    /// 不再携带域名名单。变体名沿用旧名：macOS 后端按 `{ proxy_port, .. }` 匹配，改名会让它编不过。
    HttpsProxyAllowlist {
        proxy_port: u16,
        proxy_token: String,
        on_lease_unavailable: LeaseUnavailable,
    },
}

/// Windows 拿不到 WFP lease（服务未安装、助手版本过旧、调试构建未开前台助手）时怎么办。
/// 其余 WFP 安装失败一律报错，不受此项影响。Linux 上每次都有网，不读这一项（`linux_args.rs`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeaseUnavailable {
    /// Skill 声明过 network_hosts：明确要联网，断网跑只会悄悄失败，所以报错引导安装或修复。
    Fail,
    /// 未声明：降级为断网继续跑（与改动前不联网脚本的行为一致），并在 stderr 留短码提示。
    RunOffline,
}

#[derive(Debug, Clone)]
pub struct SandboxPolicy {
    pub readonly_roots: Vec<PathBuf>,
    pub executable_roots: Vec<PathBuf>,
    pub writable_roots: Vec<PathBuf>,
    pub temp_root: PathBuf,
    pub network: NetworkPolicy,
    pub runtime: RuntimeKind,
    pub timeout_secs: u64,
    pub max_output_bytes: usize,
    pub memory_bytes: usize,
    pub cpu_percent: u32,
}

impl SandboxPolicy {
    /// 执行前的唯一校验入口：先查策略形状，再查可写根是否等于或落在受保护目录里（见
    /// [`ProtectedRoots`]）。返回各可写根包住的受保护目录，平台后端必须把它们遮挡在可写范围外。
    pub fn validate(
        &self,
        protected: &ProtectedRoots,
    ) -> Result<Vec<ContainedProtected>, SandboxError> {
        self.validate_shape().map_err(SandboxError::Policy)?;
        if self
            .writable_roots
            .iter()
            .any(|root| protected.rejects(root))
        {
            return Err(SandboxError::WorkspaceProtected);
        }
        Ok(self
            .writable_roots
            .iter()
            .flat_map(|root| protected.contained_in(root))
            .collect())
    }

    fn validate_shape(&self) -> Result<(), &'static str> {
        if self.readonly_roots.is_empty() {
            return Err("SANDBOX_READONLY_ROOT_REQUIRED");
        }
        if self.executable_roots.is_empty() {
            return Err("SANDBOX_EXECUTABLE_ROOT_REQUIRED");
        }
        if self.writable_roots.is_empty() {
            return Err("SANDBOX_WRITABLE_ROOT_REQUIRED");
        }
        if self.timeout_secs == 0 || self.timeout_secs > SANDBOX_MAX_TIMEOUT_SECS {
            return Err("SANDBOX_TIMEOUT_INVALID");
        }
        if self.max_output_bytes == 0 {
            return Err("SANDBOX_OUTPUT_LIMIT_INVALID");
        }
        if self.memory_bytes == 0 || self.cpu_percent == 0 || self.cpu_percent > 100 {
            return Err("SANDBOX_RESOURCE_LIMIT_INVALID");
        }
        match &self.network {
            NetworkPolicy::Deny => {}
            NetworkPolicy::HttpsProxyAllowlist {
                proxy_port,
                proxy_token,
                ..
            } => {
                if *proxy_port == 0 || proxy_token.is_empty() {
                    return Err("SANDBOX_PROXY_POLICY_INVALID");
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "policy_tests.rs"]
mod tests;
