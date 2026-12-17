/**
 * 插件包裹单测共用的夹具（只被 *.test.* 引用）：插件记录、宿主返回值、快照预置。
 */
import type { PluginRecord } from "../../../generated/commands";
import { PLUGIN_STATUS_ENABLED } from "../capability-mention/ref/constants";
import { useCapabilitySnapshotStore } from "../capability-mention/catalog/capabilitySnapshotStore";
import type { PluginChatChip, PluginChatChipAttachment, PluginChatChipDecl } from "./hostTypes";

export const TEST_PLUGIN_ID = "dev.example.plugin";
export const TEST_CHIP_ID = "report";

export function testPluginRecord(id: string = TEST_PLUGIN_ID, status = PLUGIN_STATUS_ENABLED) {
  return {
    plugin_id: id,
    status,
    version: "1.0.0",
    manifest: { name: id, display_name: "示例插件", version: "1.0.0" },
  } as unknown as PluginRecord;
}

/** 预置「已读过」的插件快照，避免 ensureCapabilitySnapshot 发宿主请求。 */
export function seedPlugins(plugins: PluginRecord[]): void {
  useCapabilitySnapshotStore.setState({ plugins, loadedAt: Date.now() });
}

export function testAttachment(id: string): PluginChatChipAttachment {
  return { id, name: `${id}.txt`, size: 3, storedPath: `C:/att/${id}.txt`, thumbnailDataUrl: null };
}

export function testChip(overrides: Partial<PluginChatChip> = {}): PluginChatChip {
  return {
    pluginId: TEST_PLUGIN_ID,
    pluginName: "示例插件",
    verified: true,
    publisher: null,
    chipId: TEST_CHIP_ID,
    title: "月度报告",
    description: "本月数据",
    iconDataUrl: null,
    label: "月报",
    ref: "doc-1",
    text: "上下文正文",
    attachments: [],
    open: { kind: "workspace", id: "main" },
    ...overrides,
  };
}

export function testDecl(overrides: Partial<PluginChatChipDecl> = {}): PluginChatChipDecl {
  return {
    pluginId: TEST_PLUGIN_ID,
    pluginName: "示例插件",
    verified: true,
    publisher: null,
    chipId: TEST_CHIP_ID,
    title: "月度报告",
    description: "本月数据",
    iconDataUrl: null,
    open: { kind: "workspace", id: "main" },
    ...overrides,
  };
}

/** 等微任务与 MutationObserver 回调跑完。 */
export function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
