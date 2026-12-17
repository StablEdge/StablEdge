/**
 * 插件发起的用户消息（Q459 契约 §6 `plugin_origin`）：气泡上方右侧标一行
 * 「由插件「名称」发起」，样式沿用 SubagentSteerFrame 的来源说明。
 *
 * 来源取自用户段 metadata 的 `pluginOrigin`；没有时原样渲染 children，结构与以前完全一致。
 * 名称取已启用插件列表里的展示名；插件已停用 / 卸载（不在列表里）时显示 pluginId。
 * 名称前放插件图标帮助一眼认出来源；图标按宿主记录的 pluginId 取，插件不在列表里、没声明图标或加载失败时
 * 由 PluginIcon 退回通用插件图标。
 * 点插件示例卡发出的消息记在 `starterOrigin`，同一行改标「来自插件「名称」」；插件已不在列表里时
 * 用发送时记下的插件名。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { META_PLUGIN_ORIGIN, META_STARTER_ORIGIN } from "../../../entities/chat/pluginOrigin";
import { getLocale } from "../../../i18n";
import { PluginIcon } from "../../knowledge-plugins/PluginIcon";
import { useSegmentMetadataField } from "../../peer-inbox/peerMessages";
import { CHAT_ORIGIN_LABEL_GAP_CLASS } from "../render-window/chatSpacing";
import { pluginLabel } from "../../plugin-workspace/pluginWorkspaceLabels";
import { usePluginWorkspaceStore } from "../../plugin-workspace/pluginWorkspaceStore";
import { pluginOriginIdOf, starterOriginNameOf } from "./pluginOriginId";

/** 来源行是 text-micro，图标略高于字高才看得清。 */
const PLUGIN_ORIGIN_ICON_PX = 14;

export interface PluginOriginFrameProps {
  threadId: string | null | undefined;
  segmentId: string | undefined;
  children: ReactNode;
}

export function PluginOriginFrame({ threadId, segmentId, children }: PluginOriginFrameProps) {
  const { t } = useTranslation("chat");
  const pluginOrigin = useSegmentMetadataField(threadId, segmentId, META_PLUGIN_ORIGIN);
  const starterOrigin = useSegmentMetadataField(threadId, segmentId, META_STARTER_ORIGIN);
  const fromCard = pluginOriginIdOf(pluginOrigin) === null;
  const pluginId = pluginOriginIdOf(fromCard ? starterOrigin : pluginOrigin);
  const definition = usePluginWorkspaceStore((state) =>
    pluginId ? state.available.find((candidate) => candidate.pluginId === pluginId) : undefined,
  );
  if (!pluginId) return <>{children}</>;
  const fallbackName = (fromCard && starterOriginNameOf(starterOrigin)) || pluginId;
  const name = definition ? pluginLabel(definition, getLocale()) : fallbackName;
  const labelKey = fromCard ? "message.origin.pluginCard" : "message.origin.plugin";
  return (
    <div data-testid="plugin-origin" className={`flex flex-col ${CHAT_ORIGIN_LABEL_GAP_CLASS}`}>
      <span className="inline-flex items-center gap-1 self-end text-micro text-fg-subtle">
        <PluginIcon
          pluginId={pluginId}
          hasIcon={definition?.hasIcon ?? false}
          sizePx={PLUGIN_ORIGIN_ICON_PX}
        />
        <span>{t(labelKey, { name })}</span>
      </span>
      {children}
    </div>
  );
}
