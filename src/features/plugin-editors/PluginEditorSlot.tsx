/**
 * 编辑器标签里的插件占位槽：只占位，不养 iframe。
 *
 * 插件标签被显示时 `EditorBody` 渲染它；它把自己这块 DOM 登记到槽位表并进保活登记，
 * 常驻的 `PluginEditorBody` 住在保活层（`PluginEditorKeepAliveLayer`）里，照着槽位矩形摆位。
 * 切走时槽位卸载、实例只隐藏；切回来槽位重新登记，原来的 iframe 与会话原样显示。
 */
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileEditorTab } from "../../stores/editorStore";
import { PluginEditorFailed } from "./PluginEditorBody";
import { findCandidate } from "./pluginEditorCatalog";
import { PLUGIN_EDITOR_SLOT_ATTR } from "./pluginEditorConstants";
import { flushDeferredPluginReload } from "./pluginEditorDiskWatch";
import {
  hidePluginEditorKeepAlive,
  showPluginEditorKeepAlive,
  usePluginEditorKeepAliveStore,
} from "./pluginEditorKeepAlive";
import { clearPluginEditorSlot, setPluginEditorSlot } from "./pluginEditorSlotRegistry";
import { ensurePluginEditorCandidates, usePluginEditorCandidates } from "./pluginEditorStore";

export function PluginEditorSlot({ tab }: { tab: FileEditorTab }) {
  const { t } = useTranslation("common");
  ensurePluginEditorCandidates();
  const candidates = usePluginEditorCandidates((s) => s.candidates);
  const loaded = usePluginEditorCandidates((s) => s.loaded);
  const keptAlive = usePluginEditorKeepAliveStore((s) => tab.id in s.entries);
  const binding = tab.pluginEditor;
  const available = !!binding && !!findCandidate(candidates, binding.pluginId, binding.editorId);
  // 插件已停用 / 卸载：不登记槽位、不开新会话；已开且有未保存修改的实例照常显示（不丢修改）。
  const unavailable = loaded && !available && !(keptAlive && tab.dirty);
  // 用 state 而非内联 callback ref：内联函数每次 render 换身份，登记表会跟着抖。
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  // 脏标记只在显示那一刻读：它变化不该让槽位注销重登。
  const dirtyRef = useRef(tab.dirty);
  dirtyRef.current = tab.dirty;

  useLayoutEffect(() => {
    if (!node) return;
    setPluginEditorSlot(tab.id, node);
    showPluginEditorKeepAlive(tab.id);
    flushDeferredPluginReload(tab.path, dirtyRef.current);
    return () => {
      clearPluginEditorSlot(tab.id, node);
      hidePluginEditorKeepAlive(tab.id);
    };
  }, [node, tab.id, tab.path]);

  if (unavailable) {
    return <PluginEditorFailed path={tab.path} reason={t("pluginEditor.body.unavailable")} />;
  }
  const slotAttrs = { [PLUGIN_EDITOR_SLOT_ATTR]: tab.id };
  return <div ref={setNode} className="h-full w-full" {...slotAttrs} />;
}
