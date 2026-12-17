/**
 * 能力引用包裹（命令式 DOM）与从编辑区提取结构化引用。
 *
 * 视觉照 UIUX 稿第 2 节：插件只画自己的图标（裁圆，不带文字）；MCP / CLI 是「类型图标 +
 * 名字」，MCP 工具名字前多一段灰色「服务器 ›」；不可用时 MCP / CLI 改虚线框 + 尾部状态小图标，
 * 插件圆球半透明去色 + 右下角角标。输入框与已发气泡画同一套 DOM（气泡侧见 `CapabilityPill`）。
 * 序列化只认 `data-cap-ref`，里面的子元素随状态重画不影响正文。
 */
import type { CapabilityRef, ChipRefOptions } from "../../../../entities/chat";
import { parseMcpToolName } from "../../../abilities/mcp/mcpView";
import { CHAT_CHIP_ATTR, type ChatChipKind } from "../../chips/chatChipMarker";
import {
  BADGE_ICON_STROKE_WIDTH,
  CAP_CHIP_ICON_CLASS,
  CAP_CLI_CHIP_CLASS,
  CAP_EDITABLE_CLASS,
  CAP_LABEL_CLASS,
  CAP_LABEL_MONO_CLASS,
  CAP_MCP_CHIP_CLASS,
  CAP_META_CLASS,
  CAP_META_SEPARATOR,
  CAP_META_SEPARATOR_CLASS,
  CAP_OFF_CHIP_CLASS,
  CAP_ORB_BADGE_ICON_CLASS,
  CAP_ORB_BADGE_OFF_CLASS,
  CAP_ORB_BADGE_WARN_CLASS,
  CAP_ORB_CLASS,
  CAP_ORB_FACE_OFF_CLASS,
  CAP_ORB_FALLBACK_CLASS,
  CAP_ORB_FALLBACK_ICON_CLASS,
  CAP_ORB_IMG_CLASS,
  CAP_ORB_RING_COMPOSER_CLASS,
  CAP_STATUS_ICON_CLASS,
  CAP_STATUS_ICON_WARN_CLASS,
  CAPABILITY_CHIP_STATE_ATTR,
  capabilityIconSvg,
  type CapabilityIconName,
} from "../chip/capabilityChipStyles";
import {
  capabilityKey,
  capabilityWire,
  dedupeCapabilityRefs,
  parseCapabilityRef,
  serializeCapabilityRef,
} from "./capabilityRef";
import {
  ensureCapabilitySnapshot,
  loadPluginIconUrl,
  pluginRecordHasIcon,
  useCapabilitySnapshotStore,
} from "../catalog/capabilitySnapshotStore";
import type { CapabilityStatus, CapabilityStatusLevel } from "../chip/capabilityStatus";
import { CAPABILITY_KIND, CAPABILITY_REF_DATA_ATTR } from "./constants";
import { extractPackRefsFromEditable } from "../../power-pack/ref/packChip";
import { pluginChipSendOptions } from "../../plugin-chip/pluginChipDom";

/** 种类 → 包裹标记（`data-chat-chip` 的值）。 */
export const CAPABILITY_CHIP_KIND: Record<CapabilityRef["kind"], ChatChipKind> = {
  plugin: "plugin",
  mcp_server: "mcp",
  mcp_tool: "mcp-tool",
  cli: "cli",
};

/** 包裹状态的最小形态（只关心画法）。 */
export type CapabilityChipState = Pick<CapabilityStatus, "level" | "icon">;
const OK_STATE: CapabilityChipState = { level: "ok", icon: null };

function stateToken(state: CapabilityChipState): string {
  return state.icon ? `${state.level}:${state.icon}` : state.level;
}

/** MCP 工具包裹的两段：服务器名 + 工具名；target 不是规范名时整段当名字。 */
export function mcpToolLabel(ref: CapabilityRef): { server: string | null; tool: string } {
  const parsed = parseMcpToolName(ref.target);
  return parsed ? { server: parsed.server, tool: parsed.tool } : { server: null, tool: ref.title };
}

/** 包裹根元素的 class（不含输入框附加 class）。 */
export function capabilityChipClass(ref: CapabilityRef, level: CapabilityStatusLevel): string {
  if (ref.kind === CAPABILITY_KIND.PLUGIN) return CAP_ORB_CLASS;
  if (level === "off") return CAP_OFF_CHIP_CLASS;
  return ref.kind === CAPABILITY_KIND.CLI ? CAP_CLI_CHIP_CLASS : CAP_MCP_CHIP_CLASS;
}

function span(className: string, text?: string): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function iconSpan(name: CapabilityIconName, className: string): HTMLSpanElement {
  const el = span(className);
  el.innerHTML = capabilityIconSvg(name, CAP_CHIP_ICON_CLASS);
  return el;
}

function pluginFace(pluginId: string, off: boolean): HTMLSpanElement {
  const face = span(`${CAP_ORB_FALLBACK_CLASS} ${off ? CAP_ORB_FACE_OFF_CLASS : ""}`);
  face.innerHTML = capabilityIconSvg("blocks", CAP_ORB_FALLBACK_ICON_CLASS);
  void ensureCapabilitySnapshot().then(async () => {
    const record = useCapabilitySnapshotStore
      .getState()
      .plugins.find((item) => item.plugin_id === pluginId);
    if (!record || !pluginRecordHasIcon(record)) return;
    const url = await loadPluginIconUrl(pluginId);
    if (!url || !face.isConnected) return;
    const img = document.createElement("img");
    img.src = url;
    img.alt = "";
    img.draggable = false;
    img.decoding = "async";
    img.className = `${CAP_ORB_IMG_CLASS} ${off ? CAP_ORB_FACE_OFF_CLASS : ""}`;
    face.replaceWith(img);
  });
  return face;
}

/**
 * 往 `container` 里画包裹内部（图标、名字、状态图标）。输入框包裹的 container 就是包裹本身；
 * 气泡里是 ChatChip 里的一个 `display: contents` 容器。
 */
export function fillCapabilityChip(
  container: HTMLElement,
  ref: CapabilityRef,
  state: CapabilityChipState,
  ringClass: string,
): void {
  container.replaceChildren();
  if (ref.kind === CAPABILITY_KIND.PLUGIN) {
    container.append(pluginFace(ref.target, state.level === "off"));
    if (state.level !== "ok") {
      const badge = span(
        `${state.level === "warn" ? CAP_ORB_BADGE_WARN_CLASS : CAP_ORB_BADGE_OFF_CLASS} ${ringClass}`,
      );
      badge.innerHTML = capabilityIconSvg(
        "bang",
        CAP_ORB_BADGE_ICON_CLASS,
        BADGE_ICON_STROKE_WIDTH,
      );
      container.append(badge);
    }
    return;
  }
  if (ref.kind === CAPABILITY_KIND.CLI) {
    container.append(iconSpan("terminal", CAP_STATUS_ICON_CLASS));
    container.append(span(CAP_LABEL_MONO_CLASS, ref.title));
  } else if (ref.kind === CAPABILITY_KIND.MCP_TOOL) {
    const { server, tool } = mcpToolLabel(ref);
    container.append(iconSpan("server", CAP_STATUS_ICON_CLASS));
    if (server) {
      container.append(span(CAP_META_CLASS, server));
      container.append(span(CAP_META_SEPARATOR_CLASS, CAP_META_SEPARATOR));
    }
    container.append(span(CAP_LABEL_MONO_CLASS, tool));
  } else {
    container.append(iconSpan("server", CAP_STATUS_ICON_CLASS));
    container.append(span(CAP_LABEL_CLASS, ref.title));
  }
  if (state.icon) {
    container.append(
      iconSpan(
        state.icon,
        state.level === "warn" ? CAP_STATUS_ICON_WARN_CLASS : CAP_STATUS_ICON_CLASS,
      ),
    );
  }
}

/** 输入框包裹：按状态重画（状态没变时什么都不做）；返回是否重画了。 */
export function applyCapabilityChipState(chip: HTMLElement, state: CapabilityChipState): boolean {
  const token = stateToken(state);
  if (chip.getAttribute(CAPABILITY_CHIP_STATE_ATTR) === token) return false;
  const ref = parseCapabilityRef(chip.getAttribute(CAPABILITY_REF_DATA_ATTR) ?? "");
  if (!ref) return false;
  chip.setAttribute(CAPABILITY_CHIP_STATE_ATTR, token);
  chip.className = `${capabilityChipClass(ref, state.level)} ${CAP_EDITABLE_CLASS}`;
  fillCapabilityChip(chip, ref, state, CAP_ORB_RING_COMPOSER_CLASS);
  return true;
}

export function createCapabilityChip(
  ref: CapabilityRef,
  state: CapabilityChipState = OK_STATE,
): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(CAPABILITY_REF_DATA_ATTR, serializeCapabilityRef(ref));
  chip.setAttribute(CHAT_CHIP_ATTR, CAPABILITY_CHIP_KIND[ref.kind]);
  chip.contentEditable = "false";
  // 插件圆球没有文字，读屏靠 aria-label；名字与状态看悬停卡。
  if (ref.kind === CAPABILITY_KIND.PLUGIN) {
    chip.setAttribute("role", "img");
    chip.setAttribute("aria-label", ref.title);
  }
  applyCapabilityChipState(chip, state);
  return chip;
}

/** 编辑区里的结构化能力 chip，按出现顺序去重。手打 / 粘贴成文本的 marker 不在其列。 */
export function extractCapabilityRefsFromEditable(el: HTMLElement): CapabilityRef[] {
  const refs = Array.from(el.querySelectorAll(`[${CAPABILITY_REF_DATA_ATTR}]`)).flatMap((node) => {
    const ref = parseCapabilityRef(node.getAttribute(CAPABILITY_REF_DATA_ATTR) ?? "");
    return ref ? [ref] : [];
  });
  return dedupeCapabilityRefs(refs);
}

/** 发送选项片段：编辑区有能力 / 功力包 chip 时带上对应字段，都没有时 `{}`。 */
export function capabilitySendOptions(el: HTMLElement): ChipRefOptions {
  const explicitCapabilities = capabilityWire(extractCapabilityRefsFromEditable(el));
  const explicitPacks = extractPackRefsFromEditable(el);
  return {
    ...(explicitCapabilities ? { explicitCapabilities } : {}),
    ...(explicitPacks.length > 0 ? { explicitPacks } : {}),
    // 插件包裹：带上 pluginChips，并把所属插件并进 explicitCapabilities（点亮该插件）。
    ...pluginChipSendOptions(el, explicitCapabilities),
  };
}

/** 编辑区里能力 chip 的身份键（`ChipHints.capabilities`）。 */
export function extractCapabilityKeysFromEditable(el: HTMLElement): string[] {
  return extractCapabilityRefsFromEditable(el).map(capabilityKey);
}
