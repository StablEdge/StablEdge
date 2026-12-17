import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import type { PluginWindowWebKindName } from "../../entities/knowledge-plugin/constants";
import {
  summarizeInstallLocations,
  type PluginInstallLocationSummary,
} from "./installLocationSummary";
import {
  FRAMELESS_TRANSPARENT_RISK_KEY,
  isWebWindowRisk,
  SENSITIVE_RISK_KEY,
} from "./installPermissionRisk";
import { STARTER_CARDS_LABEL_KEY, starterCardsLine } from "./starterCardsLine";

const LIST_SEPARATOR = "、";

/** 有主窗口：点插件入口以独立窗口打开（安装页与详情页共用）。 */
export const PLUGIN_LAUNCH_WINDOW_HINT_KEY = "plugins.install.locations.windowLaunch";

const LOCATION_GROUP = {
  SIDEBAR: "sidebar",
  TOPBAR: "topbar",
  PAGE: "page",
  PROFILE: "profile",
  WINDOW: "window",
  WEB_WINDOW: "webWindow",
  EDITOR: "editor",
  STARTER: "starter",
} as const;

type LocationGroupKey = (typeof LOCATION_GROUP)[keyof typeof LOCATION_GROUP];

type LocationGroup = { key: LocationGroupKey; label: string; items: string[]; note?: string };

const WEB_WINDOW_ITEM_KEY: Record<PluginWindowWebKindName, string> = {
  web_allowlist: "plugins.install.locations.webWindowItem",
  web_any: "plugins.install.locations.webAnyWindowItem",
};

const NO_LISTED_PERMISSIONS: ReadonlySet<string> = new Set();

type Translate = (key: string, options?: Record<string, unknown>) => string;

function locationGroups(summary: PluginInstallLocationSummary, t: Translate): LocationGroup[] {
  const groups: LocationGroup[] = [
    {
      key: LOCATION_GROUP.SIDEBAR,
      label: t("plugins.install.locations.sidebar"),
      items: summary.sidebar,
    },
    {
      key: LOCATION_GROUP.TOPBAR,
      label: t("plugins.install.locations.topbar"),
      items: summary.topbar,
    },
    { key: LOCATION_GROUP.PAGE, label: t("plugins.install.locations.page"), items: summary.pages },
    {
      key: LOCATION_GROUP.PROFILE,
      label: t("plugins.install.locations.profile"),
      items: summary.profileItems,
    },
    {
      key: LOCATION_GROUP.WINDOW,
      label: t("plugins.install.locations.window"),
      items: summary.windows
        .filter((window) => !window.web)
        .map((window) =>
          t("plugins.install.locations.windowItem", {
            title: window.title,
            chrome: t(`plugins.install.locations.windowChrome.${window.chrome}`),
          }),
        ),
      note: summary.launchesWindow ? t(PLUGIN_LAUNCH_WINDOW_HINT_KEY) : undefined,
    },
    {
      key: LOCATION_GROUP.WEB_WINDOW,
      label: t("plugins.install.locations.webWindow"),
      items: summary.windows.flatMap((window) =>
        window.web
          ? [
              t(WEB_WINDOW_ITEM_KEY[window.web.kind], {
                title: window.title,
                domain: window.web.registrableDomain,
                host: window.web.host,
                allowed: window.web.allowedDomains.join(LIST_SEPARATOR),
              }),
            ]
          : [],
      ),
      note: t("plugins.install.locations.webWindowAnchor"),
    },
    {
      key: LOCATION_GROUP.EDITOR,
      label: t("plugins.install.locations.editor"),
      items: summary.editors.map((editor) =>
        t("plugins.install.locations.editorItem", {
          title: editor.title,
          extensions: editor.extensions.map((extension) => `.${extension}`).join(" "),
        }),
      ),
    },
    {
      key: LOCATION_GROUP.STARTER,
      label: t(STARTER_CARDS_LABEL_KEY),
      items: summary.starterCards ? [starterCardsLine(summary.starterCards, t)] : [],
    },
  ];
  return groups.filter((group) => group.items.length > 0);
}

interface PlacedRisks {
  byGroup: Map<LocationGroupKey, string[]>;
  tail: string[];
}

/**
 * 权限列表里没有对应行的风险放到这里：无边框透明挂「窗口」行，网页窗口两项挂「网页窗口」行，
 * 对应的行不存在或其他风险一律放在区块末尾。一条都不丢。
 */
function placeRisks(
  summary: PluginInstallLocationSummary,
  groups: readonly LocationGroup[],
  listedPermissions: ReadonlySet<string>,
  t: Translate,
): PlacedRisks {
  const present = new Set(groups.map((group) => group.key));
  const placed: PlacedRisks = { byGroup: new Map(), tail: [] };
  const place = (target: LocationGroupKey | null, text: string) => {
    if (target && present.has(target)) {
      placed.byGroup.set(target, [...(placed.byGroup.get(target) ?? []), text]);
    } else {
      placed.tail.push(text);
    }
  };
  for (const permission of summary.sensitivePermissions) {
    if (listedPermissions.has(permission)) continue;
    const target = isWebWindowRisk(permission) ? LOCATION_GROUP.WEB_WINDOW : null;
    place(target, t(SENSITIVE_RISK_KEY[permission]));
  }
  if (summary.framelessTransparent) {
    place(LOCATION_GROUP.WINDOW, t(FRAMELESS_TRANSPARENT_RISK_KEY));
  }
  return placed;
}

export interface PluginInstallLocationsProps {
  manifest: unknown;
  /**
   * 权限列表里已经逐行列出的权限：它们的风险说明显示在权限行下面，这里不再重复。
   * 不传时（单独使用）所有风险都在这里显示。
   */
  listedPermissions?: ReadonlySet<string>;
}

/** 安装页「这个插件会出现在……」：键 | 值两列，外加权限列表顾不到的风险说明。 */
export function PluginInstallLocations({
  manifest,
  listedPermissions = NO_LISTED_PERMISSIONS,
}: PluginInstallLocationsProps) {
  const { t } = useTranslation("kb");
  const summary = summarizeInstallLocations(manifest);
  const groups = locationGroups(summary, t);
  const risks = placeRisks(summary, groups, listedPermissions, t);
  if (groups.length === 0 && risks.tail.length === 0) return null;
  // 每行值下面的小字：先是这一行的说明，再是挂到这一行的风险。
  const rows = groups.map((group) => ({
    ...group,
    lines: [...(group.note ? [group.note] : []), ...(risks.byGroup.get(group.key) ?? [])],
  }));
  const title = t("plugins.install.locations.title");
  return (
    <section aria-label={title} className="text-caption">
      <p className="mb-2 text-fg-muted">{title}</p>
      {rows.length > 0 && (
        <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-2">
          {rows.map((group) => (
            <Fragment key={group.key}>
              <dt className="text-fg-muted">{group.label}</dt>
              <dd className="min-w-0 text-fg">
                {group.items.join(LIST_SEPARATOR)}
                {group.key === LOCATION_GROUP.EDITOR && (
                  <span className="ml-1 text-fg-subtle">
                    {t("plugins.install.locations.editorNextVersion")}
                  </span>
                )}
                {group.lines.map((line) => (
                  <span key={line} className="mt-0.5 block text-fg-muted">
                    {line}
                  </span>
                ))}
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
      {risks.tail.length > 0 && (
        <ul className="mt-2 space-y-1 text-fg-muted">
          {risks.tail.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
