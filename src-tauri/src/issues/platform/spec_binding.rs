//! 平台规格里「绑定」的数据形状：绑到什么对象上、绑定选项键、开发调试凭证选项（`spec` 的子模块，
//! 从 `spec.rs` 拆出以守行数线；`spec` 原名再导出）。

/// 绑定到什么对象上。`Repo` / `Project` / `Chat` 方案里没有，按现有平台补，待确认。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetKind {
    Me,
    Tasklist,
    Team,
    Repo,
    Project,
    Chat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BindingSpec {
    pub target_kind: TargetKind,
    /// 绑定选项键（如飞书项目的工作项类型）。
    pub binding_options: &'static [&'static str],
    /// 绑定里表示「开发调试凭证」的选项；`None` 表示这个平台没有。
    pub token_option: Option<TokenOptionSpec>,
}

/// 开发调试凭证选项：开着时绑定选项里 `key = dev_value`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TokenOptionSpec {
    pub key: &'static str,
    pub dev_value: &'static str,
}
