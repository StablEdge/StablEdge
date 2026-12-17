/**
 * 发送时写进用户段的 metadata：档位、方案上下文，以及撤回 / 编辑回填和气泡渲染要读的
 * 结构化引用（技能、「/」能力、系统来源、来信、问题表回答、图片）。只写有值的键。
 * 长文本转存后的模型正文不在这里：它受 definitionVisibility 守护，只在发送路径（sendActions）里写。
 */
import type {
  ChatSegment,
  ChipRefOptions,
  ImageAttachment,
  SendMessageOptions,
  UiChatMode,
} from "../../entities/chat/types";
import { capabilityMetadata } from "../../features/chat/capability-mention/ref/capabilityRef";
import { pluginOriginMetadata, starterOriginMetadata } from "../../entities/chat/pluginOrigin";
import { packMetadata } from "../../features/chat/power-pack/ref/packRef";
import { pluginChipMetadata } from "../../features/chat/plugin-chip/pluginChipRef";

/**
 * 发送选项里的能力引用三项（「/」能力、功力包、插件包裹）：与下面的 metadata 同源，原样交给
 * `dispatchAgentMessage`（插件包裹在那里映射成请求的 `plugin_chips`，错误条重试也靠它原样重跑）。
 */
export function capabilityRefOptionsOf(options: SendMessageOptions): ChipRefOptions {
  const { explicitCapabilities, explicitPacks, pluginChips } = options;
  return { explicitCapabilities, explicitPacks, pluginChips };
}

/** 组装用户段 metadata；`chatMode` 已按发送默认值补齐，图片已规范化。 */
export function userSegmentMetadata(
  options: SendMessageOptions,
  chatMode: UiChatMode,
  imageAttachments: ImageAttachment[],
): NonNullable<ChatSegment["metadata"]> {
  const { explicitSkills, systemOrigin, peerMessages, questionAnswers } = options;
  return {
    chatMode,
    planContext: options.planContext,
    // 撤回 / 编辑回填时据此把 `#name` / `@name` / 「/」能力还原成 chip（见 hydrateEditable）。
    ...(explicitSkills?.length ? { explicitSkills } : {}),
    ...capabilityMetadata(options.explicitCapabilities),
    ...packMetadata(options.explicitPacks),
    // 插件包裹：标题与说明文字随消息记下，撤回 / 编辑回填按它还原。
    ...pluginChipMetadata(options.pluginChips),
    ...(systemOrigin ? { systemOrigin } : {}),
    ...(peerMessages?.length ? { peerMessages } : {}),
    ...(questionAnswers?.length ? { questionAnswers } : {}),
    ...(imageAttachments.length > 0 ? { imageAttachments } : {}),
    // 插件发起的一轮：界面据此显示来源（正文不再加前缀，契约 §3.1 规则 5）。
    ...pluginOriginMetadata(options.pluginOrigin),
    // 点插件示例卡发出的一轮：界面标「来自插件 X」。
    ...starterOriginMetadata(options.starterOrigin),
  };
}
