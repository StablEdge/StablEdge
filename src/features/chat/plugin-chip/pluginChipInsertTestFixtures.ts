/**
 * 插件包裹插入类单测（落点、附件联删、宿主请求、输入框定位、声明查询）共用的编辑区夹具与
 * 每例前后的状态复位（只被 *.test.* 引用）。宿主调用由各测试文件自己
 * `vi.mock("./pluginChipHost")`，这里引到的就是那份 mock。
 */
import { vi } from "vitest";
import {
  resetCapabilitySnapshot,
  resetPluginIconCache,
} from "../capability-mention/catalog/capabilitySnapshotStore";
import { PLUGIN_CHIP_DATA_ATTR, PLUGIN_CHIP_OWNER_ATTR } from "./constants";
import { invalidatePluginChipDecls } from "./pluginChipDecls";
import { listPluginChatChips, resolvePluginChip } from "./pluginChipHost";
import { seedPlugins, testPluginRecord } from "./pluginChipTestFixtures";

export const THREAD_ID = "thread-1";

export function editable(html = ""): HTMLDivElement {
  const el = document.createElement("div");
  el.setAttribute("contenteditable", "true");
  el.innerHTML = html;
  document.body.append(el);
  return el;
}

export function placeCaret(node: Node, offset: number): void {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/** 编辑区里 chip 的顺序：插件包裹记 label，附件 chip 记 `file:<owner>`。 */
export function chipOrder(el: HTMLElement): string[] {
  return Array.from(el.children).flatMap((node) => {
    if (node.hasAttribute(PLUGIN_CHIP_DATA_ATTR)) {
      return [node.querySelector("span:last-child")?.textContent ?? ""];
    }
    const owner = node.getAttribute(PLUGIN_CHIP_OWNER_ATTR);
    return owner === null ? [] : [`file:${owner}`];
  });
}

export function pluginChips(el: HTMLElement): HTMLElement[] {
  return Array.from(el.querySelectorAll<HTMLElement>(`[${PLUGIN_CHIP_DATA_ATTR}]`));
}

export function sinkSpies() {
  return { add: vi.fn(), removeOwned: vi.fn(), sync: vi.fn() };
}

/** 每例开始：预置插件快照、清声明缓存，宿主调用 mock 复位（列表默认返回空）。 */
export function resetPluginChipHostState(): void {
  seedPlugins([testPluginRecord()]);
  invalidatePluginChipDecls();
  vi.mocked(resolvePluginChip).mockReset();
  vi.mocked(listPluginChatChips).mockReset();
  vi.mocked(listPluginChatChips).mockResolvedValue([]);
}

/** 每例结束：依次跑登记的注销，清快照与图标缓存，清空 DOM 与选区。 */
export function cleanupPluginChipDom(cleanups: Array<() => void>): void {
  while (cleanups.length > 0) cleanups.pop()?.();
  resetCapabilitySnapshot();
  resetPluginIconCache();
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
}
