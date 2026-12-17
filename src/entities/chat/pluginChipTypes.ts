import type { CapabilityRefOptions } from "./coreTypes";

/** 插件对话包裹（0.4.6）的领域类型：输入框里的包裹引用，以及它在发送选项里的字段。 */

/**
 * 插件放进输入框的对话包裹（0.4.6）：marker `<plugin-chip:[label, pluginId, chipId, ref]>` 之外，
 * 标题与说明文字（text）记在用户段 metadata 的 `pluginChips` 里，撤回 / 编辑回填按它还原。
 */
export interface PluginChipRef {
  pluginId: string;
  chipId: string;
  label: string;
  ref: string | null;
  text: string | null;
  title: string;
  /** 放入时插件是否已签名：拿不到声明（加载前、插件停用 / 卸载后）时按它画「未验证」。 */
  verified?: boolean;
  /** 放入时的插件名：同上，拿不到声明时悬停卡用它。 */
  pluginName?: string;
  /** 随包裹放入的附件 storedPath：回填时按它把附件接回包裹，删包裹时一并删。 */
  files?: string[];
}

/**
 * 发送选项里输入框 chip 带出的全部引用：「/」能力、功力包（`CapabilityRefOptions`），
 * 加上插件包裹（`SendMessageOptions` 继承它）。
 */
export interface ChipRefOptions extends CapabilityRefOptions {
  /** 只来自输入框里的插件包裹 chip；手打 / 粘贴的 marker 不算。 */
  pluginChips?: PluginChipRef[];
}
