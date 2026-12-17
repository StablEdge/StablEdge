/**
 * `ChipHints`：发送时由 chip 产生的技能名 / 提及名 / 能力引用 / 插件包裹，
 * 以及它们与 metadata、草稿 JSON 之间的互转（纯数据，不碰 DOM）。
 *
 * 从 `hydrateEditable.ts` 下沉出来的叶子模块：草稿存储（`features/chat/draft`）只要这些
 * 纯函数，若经 `chatInput` 桶或 `hydrateEditable` 取，会把 chip 工厂、片段引用 chip、
 * 原对话定位一路拖进来，再回到 `chatStore`，形成模块环。本文件不得 import chip 工厂、
 * `hydrateEditable`、`chatInput` 桶或任何 store。
 */
import type { PluginChipRef } from "../../../entities/chat";
import { META_EXPLICIT_CAPABILITIES } from "../../../features/chat/capability-mention/ref/constants";
import {
  capabilityKey,
  capabilityKeysFromUnknown,
} from "../../../features/chat/capability-mention/ref/capabilityRef";
import { META_EXPLICIT_PACKS } from "../../../features/chat/power-pack/constants";
import { packHintKey, packRefsFromUnknown } from "../../../features/chat/power-pack/ref/packRef";
import { META_PLUGIN_CHIPS } from "../../../features/chat/plugin-chip/constants";
import { pluginChipRefsFromUnknown } from "../../../features/chat/plugin-chip/pluginChipRef";

/** 用户片段 metadata 里记录发送时 chip 的键（与 `sendMessage` 写入一致）。 */
export const META_EXPLICIT_SKILLS = "explicitSkills";
export const META_MENTION_USERS = "mentionUsers";

/** 发送时由 chip 产生的技能名 / 提及名；只有列在这里的 `#name` / `@name` 才还原成 chip。 */
export interface ChipHints {
  skills?: readonly string[];
  mentions?: readonly string[];
  /**
   * 能力引用的 `kind:target`（功力包是 `pack:<id>`）；只有列在这里的 `<plugin:...>`、
   * `<pack:...>` 等 marker 才还原成 chip。
   */
  capabilities?: readonly string[];
  /** 发送时的插件包裹：只有列在这里的 `<plugin-chip:...>` 才还原成 chip，并补回标题与 text。 */
  pluginChips?: readonly PluginChipRef[];
}

/** 能力引用是后加的字段：只在非空时带上，旧调用方看到的 hints 形状不变。 */
export function withCapabilities(hints: ChipHints, capabilities: string[]): ChipHints {
  return capabilities.length > 0 ? { ...hints, capabilities } : hints;
}

/** 插件包裹同理：只在非空时带上。 */
export function withPluginChips(hints: ChipHints, pluginChips: PluginChipRef[]): ChipHints {
  return pluginChips.length > 0 ? { ...hints, pluginChips } : hints;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
}

export function chipHintsFromMetadata(metadata: Record<string, unknown> | undefined): ChipHints {
  const hints = withCapabilities(
    {
      skills: stringList(metadata?.[META_EXPLICIT_SKILLS]),
      mentions: stringList(metadata?.[META_MENTION_USERS]),
    },
    [
      ...capabilityKeysFromUnknown(metadata?.[META_EXPLICIT_CAPABILITIES]).map(capabilityKey),
      ...packRefsFromUnknown(metadata?.[META_EXPLICIT_PACKS]).map(packHintKey),
    ],
  );
  return withPluginChips(hints, pluginChipRefsFromUnknown(metadata?.[META_PLUGIN_CHIPS]));
}

/** 草稿 / 剪贴板里存的 `ChipHints` JSON；外部数据先当 unknown 校验。 */
export function chipHintsFromUnknown(value: unknown): ChipHints {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const hints = withCapabilities(
    { skills: stringList(record.skills), mentions: stringList(record.mentions) },
    stringList(record.capabilities),
  );
  return withPluginChips(hints, pluginChipRefsFromUnknown(record.pluginChips));
}

/** 只保留非空列表，落盘 / 写剪贴板时不带空字段。 */
export function compactChipHints(hints: ChipHints | undefined): ChipHints | undefined {
  const skills = hints?.skills?.length ? [...hints.skills] : undefined;
  const mentions = hints?.mentions?.length ? [...hints.mentions] : undefined;
  const capabilities = hints?.capabilities?.length ? [...hints.capabilities] : undefined;
  const pluginChips = hints?.pluginChips?.length ? [...hints.pluginChips] : undefined;
  if (!skills && !mentions && !capabilities && !pluginChips) return undefined;
  return {
    ...(skills ? { skills } : {}),
    ...(mentions ? { mentions } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(pluginChips ? { pluginChips } : {}),
  };
}
