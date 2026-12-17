/**
 * 插件包裹（命令式 DOM），照功力包 `packChip` 的写法：输入框、拖拽预览与已发气泡画同一套。
 *
 * 结构：宿主小标（插件图标缩小，插件去不掉，防冒充系统包裹；取不到用 lucide `Blocks`）+
 * 插件自定义图标（只用 `<img src=dataUrl>`，SVG 也只当图片，绝不内联）+ label；未签名加「未验证」。
 * 文字一律 textContent。序列化只认 {@link PLUGIN_CHIP_DATA_ATTR}，子元素随状态重画不影响正文。
 */
import type { PluginChipRef } from "../../../entities/chat";
import { tChat } from "../../../i18n/t";
import {
  CHIP_EDITABLE_CLASS,
  CHIP_LABEL_CLASS,
} from "../../../components/Chat/chatInput/chatInputClasses";
import { CHAT_CHIP_ATTR } from "../chips/chatChipMarker";
import { capabilityIconSvg } from "../capability-mention/chip/capabilityChipStyles";
import {
  ensureCapabilitySnapshot,
  loadPluginIconUrl,
  pluginRecordHasIcon,
  useCapabilitySnapshotStore,
} from "../capability-mention/catalog/capabilitySnapshotStore";
import {
  PLUGIN_CHIP_CLASS,
  PLUGIN_CHIP_DATA_ATTR,
  PLUGIN_CHIP_HOST_ICON_CLASS,
  PLUGIN_CHIP_HOST_IMG_CLASS,
  PLUGIN_CHIP_HOST_MARK_CLASS,
  PLUGIN_CHIP_HOST_MARK_FULL_CLASS,
  PLUGIN_CHIP_I18N,
  PLUGIN_CHIP_ICON_CLASS,
  PLUGIN_CHIP_ICON_OFF_CLASS,
  PLUGIN_CHIP_KIND,
  PLUGIN_CHIP_OFF_CLASS,
  PLUGIN_CHIP_STATE_ATTR,
  PLUGIN_CHIP_STATUS,
  PLUGIN_CHIP_UNVERIFIED_CLASS,
  type PluginChipStatus,
} from "./constants";
import type { PluginChatChip, PluginChatChipDecl } from "./hostTypes";
import { buildPluginChipRef, parsePluginChipRef, serializePluginChipRef } from "./pluginChipRef";
import { currentPluginChipStatus } from "./pluginChipStatus";
import { findPluginChipDecl } from "./pluginChipDecls";

/** 画包裹需要的展示字段（宿主返回值或回填时的引用 + 声明）。 */
export interface PluginChipFace {
  pluginId: string;
  label: string;
  iconDataUrl: string | null;
  verified: boolean;
}

function span(className: string, text?: string): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function image(src: string, className: string): HTMLImageElement {
  const img = document.createElement("img");
  img.src = src;
  img.alt = "";
  img.draggable = false;
  img.decoding = "async";
  img.className = className;
  return img;
}

/** 宿主小标：先画 Blocks，插件图标读到后换成 `<img>`（同 PluginIcon 的数据源）。 */
function hostMark(pluginId: string, full: boolean, off: boolean): HTMLSpanElement {
  const mark = span(full ? PLUGIN_CHIP_HOST_MARK_FULL_CLASS : PLUGIN_CHIP_HOST_MARK_CLASS);
  // 宿主自带的常量图形，不含任何插件数据。
  mark.innerHTML = capabilityIconSvg("blocks", PLUGIN_CHIP_HOST_ICON_CLASS);
  void ensureCapabilitySnapshot()
    .then(async () => {
      const record = useCapabilitySnapshotStore
        .getState()
        .plugins.find((item) => item.plugin_id === pluginId);
      if (!record || !pluginRecordHasIcon(record)) return;
      const url = await loadPluginIconUrl(pluginId);
      if (!url || !mark.isConnected) return;
      mark.replaceChildren(
        image(url, `${PLUGIN_CHIP_HOST_IMG_CLASS} ${off ? PLUGIN_CHIP_ICON_OFF_CLASS : ""}`),
      );
    })
    .catch(() => undefined);
  return mark;
}

/** 往 `container` 里画包裹内部。 */
export function fillPluginChip(
  container: HTMLElement,
  face: PluginChipFace,
  status: PluginChipStatus,
): void {
  const off = status !== PLUGIN_CHIP_STATUS.OK;
  container.replaceChildren(hostMark(face.pluginId, !face.iconDataUrl, off));
  if (face.iconDataUrl) {
    const cls = `${PLUGIN_CHIP_ICON_CLASS} ${off ? PLUGIN_CHIP_ICON_OFF_CLASS : ""}`;
    container.append(image(face.iconDataUrl, cls));
  }
  container.append(span(CHIP_LABEL_CLASS, face.label));
  if (!face.verified) {
    container.append(span(PLUGIN_CHIP_UNVERIFIED_CLASS, tChat(PLUGIN_CHIP_I18N.UNVERIFIED)));
  }
}

/** 包裹根元素的 class（不含输入框附加 class）：停用虚线灰；卸载保留文字、同样置灰。 */
export function pluginChipClass(status: PluginChipStatus): string {
  return status === PLUGIN_CHIP_STATUS.OK ? PLUGIN_CHIP_CLASS : PLUGIN_CHIP_OFF_CLASS;
}

function isResolved(chip: PluginChatChip | PluginChatChipDecl): chip is PluginChatChip {
  return "label" in chip;
}

/** 宿主返回值 / 声明 → 引用（声明没有 label / ref / text / 附件，用标题）。 */
export function pluginChipRefOf(chip: PluginChatChip | PluginChatChipDecl): PluginChipRef | null {
  const resolved = isResolved(chip) ? chip : null;
  return buildPluginChipRef({
    pluginId: chip.pluginId,
    chipId: chip.chipId,
    title: chip.title,
    label: resolved ? resolved.label : chip.title,
    ref: resolved?.ref ?? null,
    text: resolved?.text ?? null,
    verified: chip.verified,
    pluginName: chip.pluginName,
    files: resolved?.attachments.map((item) => item.storedPath) ?? null,
  });
}

/**
 * 按插件当前状态重画输入框里的包裹。不挂原生 title：标题、说明、状态都在悬停卡里
 * （`useComposerChipCard`），与气泡一致。
 */
export function applyPluginChipState(chip: HTMLElement, face: PluginChipFace): void {
  const ref = parsePluginChipRef(chip.getAttribute(PLUGIN_CHIP_DATA_ATTR) ?? "");
  if (!ref) return;
  const status = currentPluginChipStatus(ref.pluginId);
  chip.setAttribute(PLUGIN_CHIP_STATE_ATTR, status);
  chip.className = `${pluginChipClass(status)} ${CHIP_EDITABLE_CLASS}`;
  fillPluginChip(chip, face, status);
}

/** 由引用画输入框包裹。 */
export function createPluginChipFromRef(
  ref: PluginChipRef,
  face: Omit<PluginChipFace, "pluginId" | "label">,
): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(PLUGIN_CHIP_DATA_ATTR, serializePluginChipRef(ref));
  chip.setAttribute(CHAT_CHIP_ATTR, PLUGIN_CHIP_KIND);
  // 写属性而非 `.contentEditable`：落点归一按 `[contenteditable="false"]` 查，jsdom 不反射该属性。
  chip.setAttribute("contenteditable", "false");
  applyPluginChipState(chip, { ...face, pluginId: ref.pluginId, label: ref.label });
  return chip;
}

/**
 * 回填（撤回 / 编辑已发气泡）用：先按引用里放入时记下的「是否签名」画（没记按已签名，不误报），
 * 声明读到后按最新值补上自定义图标与「未验证」。插件已停用 / 卸载时列表里没有声明，保持引用画法。
 */
export function createPluginChipForRef(ref: PluginChipRef): HTMLSpanElement {
  const chip = createPluginChipFromRef(ref, { iconDataUrl: null, verified: ref.verified ?? true });
  void findPluginChipDecl(ref.pluginId, ref.chipId).then((decl) => {
    if (!decl) return;
    applyPluginChipState(chip, {
      pluginId: ref.pluginId,
      label: ref.label,
      iconDataUrl: decl.iconDataUrl,
      verified: decl.verified,
    });
  });
  return chip;
}

/** 拖拽预览 / 输入框用：和输入框里同款的包裹 DOM（宿主小标 + 插件图标 + label）。 */
export function createPluginChipElement(
  chip: PluginChatChip | PluginChatChipDecl,
): HTMLSpanElement {
  const ref = pluginChipRefOf(chip) ?? {
    pluginId: chip.pluginId,
    chipId: chip.chipId,
    label: chip.title,
    ref: null,
    text: null,
    title: chip.title,
  };
  return createPluginChipFromRef(ref, { iconDataUrl: chip.iconDataUrl, verified: chip.verified });
}
