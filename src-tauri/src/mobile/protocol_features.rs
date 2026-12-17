//! `auth.ok` / `pair.accepted` 里的 `features`（docs/手机随行配对方案.md §6），由 `protocol` 转出。
//! 实际下发的是按能力位收窄后的 `flavor_view::phone_features()`。
use serde::Serialize;

/// 分批加载的缺省页大小（§6.26）：目录每页几条、正文每批几轮。手机可以不传 `limit`。
#[derive(Debug, Clone, Copy, Serialize)]
pub struct TurnPagesLimits {
    pub outline: usize,
    pub turns: usize,
}

/// `auth.ok` 里的 `features`：手机据此决定显示哪些功能，旧版桌面没有这个字段。
#[derive(Debug, Clone, Copy, Serialize)]
pub struct Features {
    /// 知识库只读请求与云盘下载（§6.18）。
    pub kb: bool,
    /// 云知识库（与 `kb` 同值，手机按它隐藏知识库标签页，总对齐稿 v0.3 §14.4）。
    pub cloud_knowledge: bool,
    /// 手机调整对话安全档（docs/mode/手机安全档契约.md）。恒为 true；开关关闭不在这里表达。
    pub thread_safety: bool,
    /// 密钥类卡片可在手机上填写（§6.22）；手机也要在 `caps` 里声明 `secret_input` 才生效。
    pub secret_input: bool,
    /// 转发 / 派待办确认卡可在手机上确认（同事三线接口 §6）；手机也要声明 `colleague_confirm`。
    pub colleague_confirm: bool,
    /// 收件箱（§6.23）：待办与渠道等批准的列表、接入 / 拒绝待办、放行 / 忽略和 `inbox.changed` 计数。
    pub inbox: bool,
    /// 手机终端（§6.24）：看输出、输入一行、终止。
    pub terminal: bool,
    /// 手机新建待办（§6.25）：`todo.form` / `todo.create`。
    pub todo_create: bool,
    /// 对话明细分批加载（§6.26）：`conversation.outline` / `conversation.turns` / `conversation.turn`，
    /// `conversation.open` 带 `paged: true` 才进分页模式。
    pub turn_pages: bool,
    pub turn_pages_limits: TurnPagesLimits,
}

pub const FEATURES: Features = Features {
    kb: true,
    cloud_knowledge: true,
    thread_safety: true,
    secret_input: true,
    colleague_confirm: true,
    inbox: true,
    terminal: true,
    todo_create: true,
    turn_pages: true,
    turn_pages_limits: TurnPagesLimits {
        outline: 20,
        turns: 3,
    },
};
