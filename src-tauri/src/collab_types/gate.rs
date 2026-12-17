//! 协作类接口的前置门槛：不在企业上下文、没实名、被限流。

/// 终端分别提示「先切换到企业」「先完成实名」「稍后再试」，都不当成登录失效。
/// 同事转发、内容审计通知、确认卡发送失败共用这一套（UB 侧的码名见 `collab::share::codes`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gate {
    NotEnterprise,
    RealNameRequired,
    RateLimited,
}
