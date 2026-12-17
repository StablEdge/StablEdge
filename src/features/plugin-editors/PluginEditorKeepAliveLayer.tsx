/**
 * 插件编辑器的保活层：编辑器标签里的插件 iframe 常驻在这里，切走标签只隐藏、不卸载。
 *
 * 与插件工作区的 `PluginWorkspaceMountLayer` 同一个思路：iframe 换父节点就会重载，所以它们住在
 * 一层固定定位的浮层里，DOM 父节点自始至终不变；编辑器标签里只放占位槽（`PluginEditorSlot`），
 * 浮层按槽位矩形把对应面板摆到同一个位置。槽位不在（标签被切走）时面板 `display:none`，
 * 并加 `inert` / `aria-hidden`、iframe 移出 Tab 序——会话与页面状态都还在。
 *
 * 哪些实例在这里由保活登记决定（见 `pluginEditorKeepAlive` / `pluginEditorKeepAliveReconcile`）；
 * 登记项被移除时对应 `PluginEditorBody` 卸载，走原来的关会话流程。
 */
import { useRef } from "react";
import { useEditorStore } from "../../stores/editorStore";
import type { FileEditorTab } from "../../stores/editorTabs";
import { useFloatingSlotRect } from "../plugin-workspace/floatingSlotRect";
import { PluginEditorBody } from "./PluginEditorBody";
import {
  PLUGIN_EDITOR_LAYER_RAISED_Z_CLASS,
  PLUGIN_EDITOR_LAYER_Z_CLASS,
  PLUGIN_EDITOR_PANE_ATTR,
  PLUGIN_EDITOR_PANE_VISIBLE_ATTR,
  PLUGIN_EDITOR_PEEK_HOST_SELECTOR,
} from "./pluginEditorConstants";
import {
  activatePluginEditorSlotOwner,
  useHiddenFrameGuard,
  usePluginEditorSlot,
  useTabDragPassThrough,
} from "./pluginEditorFloatingPane";
import { usePluginEditorKeepAliveStore } from "./pluginEditorKeepAlive";
import { pluginTabOf, usePluginEditorKeepAliveReconcile } from "./pluginEditorKeepAliveReconcile";
import { listPluginEditorSlots, usePluginEditorSlotVersion } from "./pluginEditorSlotRegistry";

/** 面板 key：标签 id + 插件绑定，换插件 / 换编辑器即换一个新实例。 */
function paneKey(tab: FileEditorTab): string {
  const binding = tab.pluginEditor;
  return JSON.stringify([tab.id, binding?.pluginId ?? null, binding?.editorId ?? null]);
}

/** 有槽位落在对话临时预览窗里时，整层抬到预览窗之上（预览窗只在编辑器栏隐藏时出现）。 */
function useLayerZClass(): string {
  usePluginEditorSlotVersion();
  const inPeek = listPluginEditorSlots().some(
    ([, slot]) => slot.closest(PLUGIN_EDITOR_PEEK_HOST_SELECTOR) !== null,
  );
  return inPeek ? PLUGIN_EDITOR_LAYER_RAISED_Z_CLASS : PLUGIN_EDITOR_LAYER_Z_CLASS;
}

/** 所有保活中插件编辑器的常驻宿主；挂在对话工作区外壳上，随它一起存活。 */
export function PluginEditorKeepAliveLayer() {
  usePluginEditorKeepAliveReconcile();
  const entries = usePluginEditorKeepAliveStore((s) => s.entries);
  const tabs = useEditorStore((s) => s.tabs);
  const zClass = useLayerZClass();
  // 按登记插入顺序渲染：顺序稳定，React 不会因为重排去搬动 iframe 节点。
  const live = Object.keys(entries)
    .map((tabId) => pluginTabOf(tabs, tabId))
    .filter((tab): tab is FileEditorTab => tab !== null);
  if (live.length === 0) return null;
  return (
    <div
      className={`pointer-events-none fixed inset-0 ${zClass}`}
      data-plugin-editor-keep-alive-layer
    >
      {live.map((tab) => (
        <PluginEditorFloatingPane key={paneKey(tab)} tab={tab} />
      ))}
    </div>
  );
}

function PluginEditorFloatingPane({ tab }: { tab: FileEditorTab }) {
  const ref = useRef<HTMLDivElement>(null);
  const slot = usePluginEditorSlot(tab.id);
  const rect = useFloatingSlotRect(slot);
  // 槽位在、且有面积才算显示：所在编辑器栏被整体隐藏时槽位还登记着，但尺寸为 0。
  const displayed = !!rect && rect.width > 0 && rect.height > 0;
  useHiddenFrameGuard(ref, !displayed);
  useTabDragPassThrough(ref);
  const activate = () => activatePluginEditorSlotOwner(slot);
  const attrs = {
    [PLUGIN_EDITOR_PANE_ATTR]: tab.id,
    [PLUGIN_EDITOR_PANE_VISIBLE_ATTR]: String(displayed),
  };
  return (
    <div
      ref={ref}
      className="pointer-events-auto absolute flex flex-col overflow-hidden"
      style={
        displayed && rect
          ? {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              clipPath: rect.clip ?? undefined,
            }
          : { display: "none" }
      }
      inert={!displayed}
      aria-hidden={!displayed}
      onPointerDownCapture={activate}
      onFocusCapture={activate}
      {...attrs}
    >
      <PluginEditorBody tab={tab} />
    </div>
  );
}
