/**
 * 向导第一步「选平台」：按总览页的三段分组列磁贴，点一下直接进下一步。
 *
 * 为某项能力来的（比如任务同步）只列目录里有这项能力的平台；还没有适配器的灰着不可点，
 * 标「暂不支持」，并写明它现在能连来做什么。当前版本不提供的同样灰着。
 */
import { useTranslation } from "react-i18next";
import type {
  ConnectCapabilityKind,
  ConnectPlatformId,
  ConnectPlatformView,
} from "../../../generated/commands";
import { StatusTag } from "../../../shared/ui/StatusTag";
import { RC_BRAND_CLASS, RC_TILE_CLASS } from "../../remote-control/remoteControlStyles";
import {
  catalogKinds,
  HUB_CATEGORIES,
  HUB_I18N_NAMESPACES,
  platformNameKey,
} from "../connectHubModel";
import { HubPlatformIcon } from "../ConnectHubParts";
import { useHubList } from "../useHubList";
import { wizardChoices, type WizardChoice } from "./connectWizardModel";

const TILE_BOX = "h-8 w-8";

export function ConnectWizardPlatformStep({
  platforms,
  capability,
  onPick,
}: {
  platforms: readonly ConnectPlatformView[];
  capability: ConnectCapabilityKind | undefined;
  onPick: (platform: ConnectPlatformId) => void;
}) {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const choices = wizardChoices(platforms, capability);
  const list = useHubList();
  const kindNames = (kinds: readonly ConnectCapabilityKind[]) =>
    list(kinds.map((kind) => t(`connectHub.capability.${kind}`)));

  /** 磁贴第二行：能连的写连上后能做什么；不能连的写为什么、现在能做什么。 */
  const hintOf = (choice: WizardChoice): string => {
    if (choice.standing === "unavailable") return t("connectHub.standing.unavailableHint");
    if (choice.standing === "ready") {
      const view = platforms.find((item) => item.platform === choice.platform);
      return view ? kindNames(catalogKinds(view).supported) : "";
    }
    if (!capability) return t("connectHub.wizard.platform.notYet");
    const wanted = t(`connectHub.capability.${capability}`);
    return choice.otherKinds.length > 0
      ? t("connectHub.wizard.platform.notYetButOther", {
          capability: wanted,
          list: kindNames(choice.otherKinds),
        })
      : t("connectHub.wizard.platform.notYetFor", { capability: wanted });
  };

  return (
    <div data-testid="connect-wizard-platforms" className="space-y-4">
      {HUB_CATEGORIES.map((category) => {
        const group = choices.filter((choice) => choice.category === category);
        if (group.length === 0) return null;
        return (
          <section key={category}>
            <h4 className="mb-2 text-caption font-medium text-fg-subtle">
              {t(`connectHub.category.${category}`)}
            </h4>
            <div className="grid grid-cols-2 gap-2">
              {group.map((choice) => (
                <button
                  key={choice.platform}
                  type="button"
                  data-testid="connect-wizard-platform"
                  data-platform={choice.platform}
                  data-standing={choice.standing}
                  disabled={choice.standing !== "ready"}
                  onClick={() => onPick(choice.platform)}
                  className={RC_TILE_CLASS}
                >
                  <span className={`${RC_BRAND_CLASS} ${TILE_BOX}`}>
                    <HubPlatformIcon platform={choice.platform} category={choice.category} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-body font-medium text-fg">
                        {t(platformNameKey(choice.platform))}
                      </span>
                      {choice.standing === "unsupported" ? (
                        <StatusTag tone="off">{t("connectHub.standing.unsupported")}</StatusTag>
                      ) : choice.standing === "unavailable" ? (
                        <StatusTag tone="off">{t("connectHub.standing.unavailable")}</StatusTag>
                      ) : null}
                    </span>
                    <span className="block text-caption text-fg-muted">{hintOf(choice)}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
