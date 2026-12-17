// 示例卡「查看」浮层 API 的数据类型（0.4.6）。从 workspace.ts 按职责拆出，workspace.ts 原名重导出。

/** 示例卡来源的取值，契约测试拿它和 schema 的 `source.enum` 比对。 */
export const STARTER_VIEW_CARD_SOURCES = ["static", "dynamic"] as const;

/** @since 0.4.6 示例卡来源：清单里写死的静态卡，或 `starter.list` 返回的动态卡。 */
export type StarterViewCardSource = (typeof STARTER_VIEW_CARD_SOURCES)[number];

/**
 * @since 0.4.6 查看浮层的上下文：宿主经 `bridge.ready` 的 `initial_context.starter_view` 下发。
 *
 * 手写类型，字段与 `plugin/protocol/v2/workspace-bridge.schema.json` 的 `$defs/starterViewContext`
 * 对齐，字段清单见 {@link STARTER_VIEW_CONTEXT_KEYS}；两边改了任何一边，契约测试都会失败。
 */
export interface StarterViewContext {
  /** 点开的那张卡的 id。 */
  card_id: string;
  source: StarterViewCardSource;
  /** 清单 `view.ref`（动态卡为刷新后的最新值）；没写时为 `null`。 */
  ref: string | null;
  /** 页面应使用的语言。 */
  locale: string;
}

/** {@link StarterViewContext} 的字段清单，契约测试拿它和 schema 比对。 */
export const STARTER_VIEW_CONTEXT_KEYS = [
  "card_id",
  "source",
  "ref",
  "locale",
] as const satisfies readonly (keyof StarterViewContext)[];

/** `starterView.apply()` 可能返回的动作，契约测试拿它和 schema 的 `action.enum` 比对。 */
export const STARTER_VIEW_APPLY_ACTIONS = ["fill", "send", "invoke", "insert"] as const;

/** @since 0.4.6 `starterView.apply()` 的结果：宿主实际执行的卡片动作。 */
export interface PluginStarterViewApplyResult {
  action: (typeof STARTER_VIEW_APPLY_ACTIONS)[number];
}

// 浮层 API 接口 PluginStarterViewApi 定义在 workspace.ts：plugin-creator 文档检查只从那里展开 SDK 成员。
