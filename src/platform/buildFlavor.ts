/**
 * 构建形态（me 分支专有）：`npm run build:me` / `dev:me` 注入 `VITE_STABLEDGE_FLAVOR=me`，
 * 与 Rust 侧 cargo feature `me` 成对出现；不注入时是团队版（与 domode 行为相同）。
 *
 * 业务代码只看 {@link BUILD_CAPS} 里的能力位，不写形态判断；能力位与
 * `src-tauri/src/flavor.rs` 的 `caps` 同名同值（`check-me-flavor.mjs` 核对）。
 * 能力位是编译期常量，关掉的入口在打包时会被 tree-shaking 去掉。
 */
export const IS_ME_BUILD = import.meta.env.VITE_STABLEDGE_FLAVOR === "me";

/** 用户可见的产品名，只此一处（与 flavor.rs 的 `DISPLAY_NAME` 一致）。 */
export const DISPLAY_NAME = IS_ME_BUILD ? "StablEdge Me" : "StablEdge";

/**
 * 图形包里命令行小程序的命令名（用户 12-16 定：团队版 `se`，Me 为 `seme`），文案里的 `{{cli}}` 用它填；
 * 与 `tui/src/flavor.rs` 的 `CLI_NAME` 同值。
 */
export const CLI_BIN = IS_ME_BUILD ? "seme" : "se";

export const BUILD_CAPS = Object.freeze({
  /** 账号登录（UB 登录、企业选择、换账号、退出登录）。 */
  ACCOUNT_LOGIN: !IS_ME_BUILD,
  /** UB 提供的服务（云知识库、同事、企业 Skill、任务同步、余额充值等）。 */
  UB_SERVICES: !IS_ME_BUILD,
  /** 经 DAB 网关调用模型（团队版的模型目录与额度）。 */
  DAB_GATEWAY: !IS_ME_BUILD,
  /** 本地模型核心（用户自带 Key 直连各家 API）。 */
  LOCAL_MODEL_CORE: IS_ME_BUILD,
  /** 本地用量与费用统计。 */
  LOCAL_USAGE_LEDGER: IS_ME_BUILD,
  /** 手机随行经我们的中转（两档都开）。 */
  MOBILE_RELAY: true,
  /** 手机随行默认打开（设置里没存过开关时）。 */
  MOBILE_DEFAULT_ON: IS_ME_BUILD,
  /** 桌面直连 APNs 的内部自测通道。 */
  MOBILE_DIRECT_APNS: !IS_ME_BUILD,
  /** 终端版登录桥。 */
  TUI_BRIDGE: !IS_ME_BUILD,
  /** 左栏「Agent 团队」入口（运行时还没接入，Me 隐藏）。 */
  AGENT_TEAM: !IS_ME_BUILD,
  /** 插件接入卡上直接「允许并接入」；团队版仍去设置里授权本电脑模式。 */
  PLUGIN_INLINE_GRANT: IS_ME_BUILD,
});
