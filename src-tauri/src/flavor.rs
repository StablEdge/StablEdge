//! 构建形态（me 分支专有）：团队版（默认）与个人版 StablEdge Me（cargo feature `me`）。
//!
//! 两档可以装在同一台机器上同时运行，所以会落盘、占系统级名字的标识都从这里取，
//! 经 `product.rs` 转给业务代码。identifier、窗口标题与 deep-link 的注册属于 Tauri 配置，
//! 由 `tauri.me.conf.json` 覆盖，这里的值必须与那份配置一致（`check-me-flavor.mjs` 核对）。
//!
//! 业务代码不判断形态，只看 [`caps`] 里的能力位；形态到能力位的映射只在本文件。
//! 显示名只有 [`DISPLAY_NAME`] 一处：以后改名只改它，identifier、数据目录、钥匙串服务名、
//! deep-link 等不跟着变（总对齐稿 v0.3 §3.1）。

#[cfg(not(feature = "me"))]
mod values {
    pub const FLAVOR_NAME: &str = "release";
    #[allow(dead_code)] // D3 宿主探测接上（12-06）
    pub const APP_IDENTIFIER: &str = "com.agent-desktop.app";
    pub const DISPLAY_NAME: &str = "StablEdge";
    pub const DEEP_LINK_SCHEME: &str = "stabledge";
    pub const PLUGIN_OAUTH_CALLBACK_URI: &str = "stabledge://plugin-oauth/callback";
    /// 同事转发的应用内链接前缀（UB 存的就是这个形状，待办据此认出已加入的转发）。
    pub const SHARE_DEEPLINK_PREFIX: &str = "stabledge://share/";
    pub const KEYRING_SERVICE: &str = "stabedge";
    pub const WORKSPACE_MARKER_FILE: &str = ".sd";
    pub const PROJECT_DATA_DIR: &str = ".stabledge";
    pub const SIDECAR_BIN_STEM: &str = "agent-sidecar";
    pub const CONNECTOR_BIN_STEM: &str = "channel-connector";
    /// 其他形态的产品目录段：对本形态是硬保护，任何白名单都不得解除。
    /// 团队版为空，与 domode 一致（内部版另有 `OtherFlavorData`）。
    pub const OTHER_PRODUCT_DIRS: &[&str] = &[];
    /// 手机侧区分形态的标签：团队版不加，与 domode 一致。
    pub const MOBILE_LABEL: Option<&str> = None;
    /// 首次装上就启用的内置插件：团队版没有，内置插件一律由用户自己启用。
    pub const BUILTIN_PLUGINS_ENABLED_ON_INSTALL: &[&str] = &[];
}

#[cfg(feature = "me")]
mod values {
    pub const FLAVOR_NAME: &str = "me";
    #[allow(dead_code)]
    pub const APP_IDENTIFIER: &str = "com.stabledge.me";
    pub const DISPLAY_NAME: &str = "StablEdge Me";
    pub const DEEP_LINK_SCHEME: &str = "stabledge-me";
    pub const PLUGIN_OAUTH_CALLBACK_URI: &str = "stabledge-me://plugin-oauth/callback";
    /// Me 没有同事转发，待办里不会出现这种链接；只为与团队版同形。
    pub const SHARE_DEEPLINK_PREFIX: &str = "stabledge-me://share/";
    pub const KEYRING_SERVICE: &str = "stabledge-me";
    pub const WORKSPACE_MARKER_FILE: &str = ".sd-me";
    pub const PROJECT_DATA_DIR: &str = ".stabledge-me";
    pub const SIDECAR_BIN_STEM: &str = "agent-sidecar-me";
    pub const CONNECTOR_BIN_STEM: &str = "channel-connector-me";
    pub const OTHER_PRODUCT_DIRS: &[&str] = &["StablEdge", "StablEdge Internal"];
    /// 电脑名后缀「（StablEdge Me）」与通知标题前缀「StablEdge Me · 」（v0.3 §14.7）。
    pub const MOBILE_LABEL: Option<&str> = Some(DISPLAY_NAME);
    /// 首次装上就启用的内置插件（用户 12-16 定：只有电脑控制）。只启用，不授「本电脑模式」：
    /// 那一项等 Agent 第一次用到时弹卡，用户点允许才授予。用户停用、卸载过的不再自动启用。
    pub const BUILTIN_PLUGINS_ENABLED_ON_INSTALL: &[&str] = &["com.stabledge.pc-control"];
}

pub use values::{
    APP_IDENTIFIER, BUILTIN_PLUGINS_ENABLED_ON_INSTALL, CONNECTOR_BIN_STEM, DEEP_LINK_SCHEME,
    DISPLAY_NAME, FLAVOR_NAME, KEYRING_SERVICE, MOBILE_LABEL, OTHER_PRODUCT_DIRS,
    PLUGIN_OAUTH_CALLBACK_URI, PROJECT_DATA_DIR, SHARE_DEEPLINK_PREFIX, SIDECAR_BIN_STEM,
    WORKSPACE_MARKER_FILE,
};

// 编译期拼名字用的字面量宏（`concat!` 只收字面量）：Linux 包布局（`linux_package_layout`）和辅助程序
// 文件名（`sidecar::bin_names`）从这里取，别处不写形态字面量。和上面 values 块在编译期对照（见下）。
/// 辅助程序的通用名，各形态相同；形态差别在冻结后缀和 Linux 包名前缀。
macro_rules! helper_base {
    (sidecar) => {
        "agent-sidecar"
    };
    (connector) => {
        "channel-connector"
    };
}
/// `frozen_suffix`：冻结出来的辅助程序名比通用名多的后缀（python/build.py 按形态起名）；
/// `linux_package`：Linux 正式包的包名。
#[cfg(not(feature = "me"))]
macro_rules! flavor_literal {
    (frozen_suffix) => {
        ""
    };
    (linux_package) => {
        "stabledge"
    };
}
#[cfg(feature = "me")]
macro_rules! flavor_literal {
    (frozen_suffix) => {
        "-me"
    };
    (linux_package) => {
        "stabledge-me"
    };
}
pub(crate) use {flavor_literal, helper_base};

/// 两个字符串逐字节相等（`const` 里不能用 `==` 比 `&str`）。
const fn same_str(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

// 字面量宏拼出来的词干必须就是 values 块里的常量：编译期核对，改一边漏另一边直接编不过。
const _: () = assert!(same_str(
    SIDECAR_BIN_STEM,
    concat!(helper_base!(sidecar), flavor_literal!(frozen_suffix))
));
const _: () = assert!(same_str(
    CONNECTOR_BIN_STEM,
    concat!(helper_base!(connector), flavor_literal!(frozen_suffix))
));

/// `<config_dir>` 与 `~` 之下的产品目录段名，与存储定位 crate 同源（它随 `me` feature 连带切换）。
pub const PRODUCT_DIR: &str = stabledge_storage_locator::DATA_DIR_NAME;

/// 各形态的项目标记与私有数据目录：同一个项目可能被不同形态先后打开，
/// 文件监听忽略与 Agent 访问拦截必须同时覆盖其他形态的条目。
pub const ALL_PROJECT_PRIVATE_ENTRIES: [&str; 6] = [
    ".sd",
    ".stabledge",
    ".sd-internal",
    ".stabledge-internal",
    ".sd-me",
    ".stabledge-me",
];

/// 能力位：业务代码只看这里，不写形态判断。
// 各位由 D2 / D3 / D14 / D15 逐个接上，接齐前允许暂未使用（12-06）。
#[allow(dead_code)]
pub mod caps {
    const IS_ME: bool = cfg!(feature = "me");

    /// 账号登录（UB 登录、企业选择、换账号）。
    pub const ACCOUNT_LOGIN: bool = !IS_ME;
    /// UB 提供的服务（云知识库、同事确认、企业 Skill、订阅与计费等）。
    pub const UB_SERVICES: bool = !IS_ME;
    /// 经 DAB 网关调用模型（团队版的模型目录与租约）。
    pub const DAB_GATEWAY: bool = !IS_ME;
    /// 本地模型核心（model-hub 导出的 core，用户自带 Key 直连各家 API）。
    pub const LOCAL_MODEL_CORE: bool = IS_ME;
    /// 本地用量与费用统计（核心 `usage_record`）。
    pub const LOCAL_USAGE_LEDGER: bool = IS_ME;
    /// 手机随行经我们的中转（两档都开）。
    pub const MOBILE_RELAY: bool = true;
    /// 手机随行默认打开：`companion.json` 没有 `beta_enabled` 时按开（用户 12-06 定 Me 默认开）。
    pub const MOBILE_DEFAULT_ON: bool = IS_ME;
    /// 桌面直连 APNs 的内部自测通道。
    pub const MOBILE_DIRECT_APNS: bool = !IS_ME;
    /// 终端版登录桥（Me 第一版不随包）。
    pub const TUI_BRIDGE: bool = !IS_ME;
    /// 左栏「Agent 团队」入口（运行时还没接入，用户 12-16 定 Me 隐藏）。
    pub const AGENT_TEAM: bool = !IS_ME;
    /// 插件接入卡上直接「允许并接入」（授予本电脑模式再接入）；团队版仍去设置里授权。
    pub const PLUGIN_INLINE_GRANT: bool = IS_ME;
}

#[cfg(test)]
#[path = "flavor_tests.rs"]
mod tests;
