import { useTranslation } from "react-i18next";
import {
  resolveDescription,
  resolvePluginDisplayName,
  resolvePluginType,
} from "../../entities/knowledge-plugin/i18n";
import { formatPluginTypeLabel } from "../../entities/knowledge-plugin/permissionLabels";
import type { PluginManifest } from "../../generated/commands";
import { PluginIcon } from "./PluginIcon";

/** 身份区图标边长（px），比列表里的图标槽大一档。 */
const IDENTITY_ICON_PX = 40;

/**
 * `PluginIcon` 按 plugin_id 向宿主取已安装插件的图标；安装前包还没落盘，取不到包里的图标，
 * 所以安装预览固定用它的占位图标，不为此另开宿主命令。
 */
const ICON_READABLE_BEFORE_INSTALL = false;

const VERSION_PREFIX = "v";

function MetaDot() {
  return (
    <span aria-hidden className="mx-1.5 text-fg-subtle">
      ·
    </span>
  );
}

export interface PluginInstallIdentityProps {
  manifest: PluginManifest;
}

/** 安装审阅框顶部的身份区：图标、展示名、发布者 · 版本 · 分类 · 签名状态、简介、plugin_id。 */
export function PluginInstallIdentity({ manifest }: PluginInstallIdentityProps) {
  const { t, i18n } = useTranslation("kb");
  const locale = i18n.language;
  const description = resolveDescription(manifest, locale);
  const signed = Boolean(manifest.signature);
  return (
    <div>
      <div className="flex items-start gap-3">
        <PluginIcon
          pluginId={manifest.plugin_id}
          hasIcon={ICON_READABLE_BEFORE_INSTALL}
          sizePx={IDENTITY_ICON_PX}
        />
        <div className="min-w-0">
          <p className="break-words text-body font-medium text-fg">
            {resolvePluginDisplayName(manifest, locale)}
          </p>
          <p className="mt-0.5 text-caption text-fg-muted">
            {manifest.publisher}
            <MetaDot />
            {VERSION_PREFIX}
            {manifest.version}
            <MetaDot />
            {formatPluginTypeLabel(resolvePluginType(manifest), t)}
            <MetaDot />
            <span className={signed ? "text-fg-subtle" : "text-warning"}>
              {t(signed ? "plugins.install.signed" : "plugins.install.unsigned")}
            </span>
          </p>
        </div>
      </div>
      {description && <p className="mt-3 text-caption text-fg-secondary">{description}</p>}
      <p className="mt-1 break-all font-mono text-micro text-fg-subtle">{manifest.plugin_id}</p>
    </div>
  );
}
