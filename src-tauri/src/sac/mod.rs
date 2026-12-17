//! Windows 智能应用控制（Smart App Control，SAC）状态：只读注册表，进程内只读一次。
//!
//! SAC 开着时，没有可信签名的 `.pyd` / `.dll` / `.node` 加载会被拦，用户机器上用 pip / npm / uvx
//! 现装的扩展模块都在此列。宿主据此：
//! - 经 [`SAC_STATE_ENV`] 告诉 sidecar，让提示词别再引导 Agent 现装；
//! - 在会现装第三方包的安装审批卡上加风险码 [`RISK_SAC_BLOCKS_NEW_MODULES`]。
//!
//! 只读、不改：SAC 一旦关掉，不重装 Windows 就打不开，任何地方都不能引导用户关掉它。

pub mod codes;
pub mod runtime_gate;

use std::sync::OnceLock;

/// 传给 sidecar 的环境变量名；值须与 `python/app/runtime/sac.py::SAC_STATE_ENV` 一致。
pub const SAC_STATE_ENV: &str = "STABLEDGE_SAC_STATE";

/// 安装审批卡风险码：SAC 开着，现装的扩展模块会被拦。值与 sidecar
/// `python/app/install_approval/constants.py`、前端 `install-approval/constants.ts` 一致。
pub const RISK_SAC_BLOCKS_NEW_MODULES: &str = "sac_blocks_new_modules";

/// `VerifiedAndReputablePolicyState` 的取值（DWORD）。只有读注册表的 Windows 和取值映射的单测用得到。
#[cfg(any(windows, test))]
const POLICY_STATE_OFF: u32 = 0;
#[cfg(any(windows, test))]
const POLICY_STATE_ON: u32 = 1;
#[cfg(any(windows, test))]
const POLICY_STATE_EVALUATION: u32 = 2;

// 非 Windows 上只会构造 `NotApplicable`，其余取值留着是为了和 sidecar 的取值表一一对应。
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SacState {
    Off,
    On,
    /// 评估模式：暂不拦截，系统观察一段时间后可能自动打开或关闭。
    Evaluation,
    /// 有这个值，但不是已知取值。
    Unknown,
    /// 非 Windows，或这台 Windows 没有 SAC（注册表里没有这个值）。
    NotApplicable,
}

impl SacState {
    /// 传给 sidecar 的取值；须与 `python/app/runtime/sac.py` 的 `SAC_STATE_*` 一致。
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::On => "on",
            Self::Evaluation => "evaluation",
            Self::Unknown => "unknown",
            Self::NotApplicable => "not_applicable",
        }
    }

    /// 注册表原值 → 状态；`None` 表示没有这个值或读不到。
    #[cfg(any(windows, test))]
    pub const fn from_raw(raw: Option<u32>) -> Self {
        match raw {
            None => Self::NotApplicable,
            Some(POLICY_STATE_OFF) => Self::Off,
            Some(POLICY_STATE_ON) => Self::On,
            Some(POLICY_STATE_EVALUATION) => Self::Evaluation,
            Some(_) => Self::Unknown,
        }
    }

    /// 现装的、没有我们签名的扩展模块会不会被拦。评估模式暂不拦截。
    pub const fn blocks_new_modules(self) -> bool {
        matches!(self, Self::On)
    }
}

/// 当前状态；首次调用读注册表，之后用缓存（SAC 状态改变要重启系统才生效）。
pub fn current() -> SacState {
    // 单测里固定为不适用：审批卡风险码等断言不随构建机的 SAC 设置变化；注册表读取另有直测。
    if cfg!(test) {
        return SacState::NotApplicable;
    }
    static STATE: OnceLock<SacState> = OnceLock::new();
    *STATE.get_or_init(|| {
        let state = detect();
        tracing::info!(sac_state = state.as_str(), "smart app control state");
        state
    })
}

/// 会现装第三方包的安装，在给定状态下要加的风险码。
pub fn install_risk_for(state: SacState) -> Option<&'static str> {
    state
        .blocks_new_modules()
        .then_some(RISK_SAC_BLOCKS_NEW_MODULES)
}

/// 把 SAC 状态写进 sidecar 子进程环境。
pub fn apply_to_command(cmd: &mut tokio::process::Command) {
    cmd.env(SAC_STATE_ENV, current().as_str());
}

#[cfg(windows)]
fn detect() -> SacState {
    SacState::from_raw(win::read_policy_state())
}

#[cfg(not(windows))]
fn detect() -> SacState {
    SacState::NotApplicable
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD,
    };

    const POLICY_SUBKEY: &str = r"SYSTEM\CurrentControlSet\Control\CI\Policy";
    const POLICY_VALUE: &str = "VerifiedAndReputablePolicyState";

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// 读 DWORD；没有这个值或读失败为 `None`。
    pub(super) fn read_policy_state() -> Option<u32> {
        let (subkey, value) = (wide(POLICY_SUBKEY), wide(POLICY_VALUE));
        let mut data: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        // SAFETY: 两个字符串以 NUL 结尾且在调用期间存活；data 正好 4 字节，size 如实给出。
        let status = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                subkey.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                (&mut data as *mut u32).cast(),
                &mut size,
            )
        };
        (status == ERROR_SUCCESS).then_some(data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_values_map_to_states() {
        assert_eq!(SacState::from_raw(Some(0)), SacState::Off);
        assert_eq!(SacState::from_raw(Some(1)), SacState::On);
        assert_eq!(SacState::from_raw(Some(2)), SacState::Evaluation);
        assert_eq!(SacState::from_raw(Some(7)), SacState::Unknown);
        assert_eq!(SacState::from_raw(None), SacState::NotApplicable);
    }

    #[test]
    fn only_on_blocks_new_modules() {
        let states = [
            SacState::Off,
            SacState::On,
            SacState::Evaluation,
            SacState::Unknown,
            SacState::NotApplicable,
        ];
        let blocking: Vec<_> = states
            .into_iter()
            .filter(|s| s.blocks_new_modules())
            .collect();
        assert_eq!(blocking, vec![SacState::On]);
        assert_eq!(
            install_risk_for(SacState::On),
            Some(RISK_SAC_BLOCKS_NEW_MODULES)
        );
        assert_eq!(install_risk_for(SacState::Evaluation), None);
        assert_eq!(install_risk_for(SacState::NotApplicable), None);
    }

    #[test]
    fn wire_values_match_sidecar_contract() {
        assert_eq!(SAC_STATE_ENV, "STABLEDGE_SAC_STATE");
        let wire: Vec<_> = [
            SacState::Off,
            SacState::On,
            SacState::Evaluation,
            SacState::Unknown,
            SacState::NotApplicable,
        ]
        .map(SacState::as_str)
        .to_vec();
        assert_eq!(
            wire,
            ["off", "on", "evaluation", "unknown", "not_applicable"]
        );
    }

    #[test]
    fn sidecar_command_carries_the_cached_state() {
        let mut cmd = tokio::process::Command::new("sidecar");
        apply_to_command(&mut cmd);
        let value = cmd
            .as_std()
            .get_envs()
            .find(|(key, _)| *key == SAC_STATE_ENV)
            .and_then(|(_, value)| value)
            .map(|value| value.to_string_lossy().into_owned());
        assert_eq!(value.as_deref(), Some(SacState::NotApplicable.as_str()));
    }

    #[test]
    fn tests_see_a_fixed_state() {
        assert_eq!(current(), SacState::NotApplicable);
        assert_eq!(install_risk_for(current()), None);
    }

    #[cfg(not(windows))]
    #[test]
    fn non_windows_is_not_applicable() {
        assert_eq!(detect(), SacState::NotApplicable);
    }

    #[cfg(windows)]
    #[test]
    fn windows_registry_read_maps_like_from_raw() {
        // 构建机的 SAC 状态不固定，只核对真读注册表不出错、且与取值映射一致。
        assert_eq!(detect(), SacState::from_raw(win::read_policy_state()));
    }
}
