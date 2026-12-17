//! 智能应用控制（SAC）相关错误码。登记见 `docs/error-codes.md` §61；前端常量 `src/platform/sacErrorCodes.ts`。

/// 现装的扩展模块加载被 SAC 拦下。只由 sidecar 产出（识别命令输出里的拦截特征），宿主登记以便对照；
/// sidecar 常量在 `python/app/runtime/sac.py`。
#[allow(dead_code)]
pub const SAC_MODULE_BLOCKED: &str = "SAC_MODULE_BLOCKED";

/// SAC 开着，插件声明的 AI 运行时（要在本机现装 Python 环境与第三方扩展模块）拒绝安装。
pub const SAC_RUNTIME_INSTALL_BLOCKED: &str = "SAC_RUNTIME_INSTALL_BLOCKED";
/// 随错误码返回的说明（面向开发与日志）；给用户看的文案由前端按错误码取 i18n。
pub const SAC_RUNTIME_INSTALL_BLOCKED_MESSAGE: &str =
    "Smart App Control is on: runtimes installed on this machine cannot load. \
     Do not turn Smart App Control off; it cannot be turned back on without reinstalling Windows.";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_share_the_sac_family_prefix() {
        for code in [SAC_MODULE_BLOCKED, SAC_RUNTIME_INSTALL_BLOCKED] {
            assert!(code.starts_with("SAC_"), "{code}");
        }
    }
}
