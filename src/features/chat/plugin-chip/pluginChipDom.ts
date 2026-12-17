/**
 * 编辑区序列化与发送用的轻量入口：只依赖常量与纯函数，`serializeEditable` /
 * `capabilitySendOptions` 引它不会把 store、平台命令拖进序列化链路（同 `power-pack/ref/packDom`）。
 */
import type { ChipRefOptions, PluginChipRef } from "../../../entities/chat";
import { capabilityWire } from "../capability-mention/ref/capabilityRef";
import { PLUGIN_CHIP_DATA_ATTR } from "./constants";
import {
  dedupePluginChipRefs,
  parsePluginChipRef,
  pluginChipCapabilityKeys,
  serializePluginChipMarker,
} from "./pluginChipRef";

/** 元素是插件包裹时返回它的 marker（数据坏了返回空串，整块丢弃）；不是返回 null。 */
export function pluginChipMarkerOf(elem: Element): string | null {
  if (!elem.hasAttribute(PLUGIN_CHIP_DATA_ATTR)) return null;
  const ref = parsePluginChipRef(elem.getAttribute(PLUGIN_CHIP_DATA_ATTR) ?? "");
  return ref ? serializePluginChipMarker(ref) : "";
}

/** 编辑区里的插件包裹，按出现顺序去重。手打 / 粘贴成文本的 marker 不在其列。 */
export function extractPluginChipRefsFromEditable(el: HTMLElement): PluginChipRef[] {
  const refs = Array.from(el.querySelectorAll(`[${PLUGIN_CHIP_DATA_ATTR}]`)).flatMap((node) => {
    const ref = parsePluginChipRef(node.getAttribute(PLUGIN_CHIP_DATA_ATTR) ?? "");
    return ref ? [ref] : [];
  });
  return dedupePluginChipRefs(refs);
}

/**
 * 发送选项片段：编辑区有插件包裹时带上 `pluginChips`，并把包裹所属插件并进
 * `explicitCapabilities`（让这一轮点亮该插件，同插件小球）；没有时 `{}`。
 * `base` 是编辑区里「/」能力 chip 已算出的能力列表。
 */
export function pluginChipSendOptions(
  el: HTMLElement,
  base: ChipRefOptions["explicitCapabilities"],
): Pick<ChipRefOptions, "pluginChips" | "explicitCapabilities"> {
  const pluginChips = extractPluginChipRefsFromEditable(el);
  if (pluginChips.length === 0) return {};
  const explicitCapabilities = capabilityWire([
    ...(base ?? []),
    ...pluginChipCapabilityKeys(pluginChips),
  ]);
  return { pluginChips, ...(explicitCapabilities ? { explicitCapabilities } : {}) };
}
