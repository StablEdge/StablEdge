import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Smartphone } from "../../shared/ui/icons";
import { getLocale } from "../../i18n";
import { ChannelBrandIcon } from "./ChannelBrandIcon";
import { OFFERED_CHANNELS, chatScopeKey, directionKeys, type ChannelKind } from "./channelCatalog";
import { channelGroupsFor } from "./channelGroups";
import { RC_BRAND_CLASS, RC_BRAND_SELF_CLASS, RC_TILE_CLASS } from "./remoteControlStyles";

const TILE_ICON = 18;
const TILE_BOX = "h-8 w-8";

/** 规划中：只放文档里有的，灰掉不可点（稿 M8）。字形用首字母，不冒用品牌图。 */
export const PLANNED_CHANNELS = [
  { id: "email", glyph: "@" },
  { id: "teams", glyph: "T" },
  { id: "whatsapp", glyph: "W" },
  { id: "line", glyph: "L" },
] as const;

/**
 * 向导第 1 步：选渠道。点一下直接进下一步，没有「下一步」按钮。
 *
 * 「最快」只有自家手机端（主色浅底），其余渠道图标单色。
 *
 * 已经接过的渠道不灰掉：同一渠道可以接多个账号。飞书早先每台电脑只能连一个（旧连接器
 * 每进程一条长连接），该限制已随 Q148 取消，这里不再拦。
 */
export function WizardChannelPicker({
  onPick,
  onOpenMobile,
}: {
  onPick: (kind: ChannelKind) => void;
  onOpenMobile?: () => void;
}) {
  const { t } = useTranslation("kb");
  // 「常用 / 更多」按界面语言分（channelGroups.ts）；不在任何一组里的已提供渠道落到「通用」，
  // 不会因为漏配而消失。切换语言时 useTranslation 会触发重渲染，分组跟着变。
  const definitions = channelGroupsFor(getLocale());
  const grouped = new Set(definitions.flatMap((group) => group.kinds));
  const groups = definitions
    .map((group) => ({
      id: group.id,
      entries: OFFERED_CHANNELS.filter(
        (entry) =>
          group.kinds.includes(entry.kind) || (group.id === "general" && !grouped.has(entry.kind)),
      ),
    }))
    .filter((group) => group.entries.length > 0);

  return (
    <div className="space-y-4">
      {onOpenMobile && (
        <TileGroup title={t("channel.wizard.group.fastest")}>
          <button type="button" onClick={onOpenMobile} className={RC_TILE_CLASS}>
            <span className={`${RC_BRAND_SELF_CLASS} ${TILE_BOX}`}>
              <Smartphone size={TILE_ICON} />
            </span>
            <TileText name={t("channel.wizard.phoneName")} hint={t("channel.wizard.phoneHint")} />
          </button>
        </TileGroup>
      )}
      {groups.map((group) => (
        <TileGroup key={group.id} title={t(`channel.wizard.group.${group.id}`)}>
          {group.entries.map((entry) => {
            const usable = entry.provider !== null;
            const hint = entry.provider
              ? [
                  t(directionKeys(entry).label),
                  t(chatScopeKey(entry)),
                  entry.qrLogin ? t("channel.wizard.qrLogin") : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : t("channel.flow.pendingHint");
            return (
              <button
                key={entry.kind}
                type="button"
                disabled={!usable}
                onClick={() => onPick(entry.kind)}
                className={RC_TILE_CLASS}
              >
                <span className={`${RC_BRAND_CLASS} ${TILE_BOX}`}>
                  <ChannelBrandIcon kind={entry.kind} size={TILE_ICON} />
                </span>
                <TileText name={t(`channel.flow.${entry.kind}.name`)} hint={hint} />
              </button>
            );
          })}
        </TileGroup>
      ))}
      <TileGroup title={t("channel.wizard.group.planned")}>
        {PLANNED_CHANNELS.map((planned) => (
          <button key={planned.id} type="button" disabled className={RC_TILE_CLASS}>
            <span className={`${RC_BRAND_CLASS} ${TILE_BOX} font-mono text-caption font-semibold`}>
              {planned.glyph}
            </span>
            <TileText
              name={t(`channel.planned.${planned.id}`)}
              hint={t("channel.wizard.plannedHint")}
            />
          </button>
        ))}
      </TileGroup>
    </div>
  );
}

function TileGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h4 className="mb-2 text-caption font-medium text-fg-subtle">{title}</h4>
      <div className="grid grid-cols-3 gap-2">{children}</div>
    </section>
  );
}

function TileText({ name, hint }: { name: string; hint: string }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-body font-medium text-fg">{name}</span>
      <span className="block text-caption text-fg-muted">{hint}</span>
    </span>
  );
}
