/**
 * 知识库页的模式页签。云端与文本知识库在 UB 上：没有 UB 服务的形态（StablEdge Me）
 * 只有本地知识库，不出页签，也不响应「定位到云盘」。
 */
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { useCloudLocateMode } from "../../features/knowledge-base/cloud-link/useCloudLocate";
import type { KBMode } from "./kbTypes";

export const KB_DEFAULT_MODE: KBMode = BUILD_CAPS.UB_SERVICES ? "cloud" : "local";

const KB_TAB_ORDER: readonly KBMode[] = ["cloud", "text", "local"];

const ignoreCloudLocate = () => {};

export function useKbCloudLocate(setMode: (mode: KBMode) => void): void {
  useCloudLocateMode(BUILD_CAPS.UB_SERVICES ? setMode : ignoreCloudLocate);
}

export function kbModeTabs(
  value: KBMode,
  onChange: (mode: KBMode) => void,
  labels: Record<KBMode, string>,
) {
  if (!BUILD_CAPS.UB_SERVICES) return undefined;
  return { items: KB_TAB_ORDER.map((id) => ({ id, label: labels[id] })), value, onChange };
}
