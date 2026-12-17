import { Library, Store } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { AbilityCatalogSearch } from "./AbilityCatalogPrimitives";
import type { SkillTab } from "./AbilityCenterNavigation";
import { MarketplaceSection, ThirdpartySection } from "./SkillDiscoverySections";
import type { MarketplaceSkills } from "./useMarketplaceSkills";
import type { ThirdpartySkills } from "./useThirdpartySkills";
import { BUILD_CAPS } from "../../platform/buildFlavor";

/** 能力中心的技能域：「全部」共用一个搜索框，Skill 市场与第三方库各自成段。 */
export function AbilitySkillCatalog({
  skillTab,
  allSearch,
  onAllSearchChange,
  onAllSearchSubmit,
  showMarketplace,
  showThirdparty,
  offline,
  marketplace: mp,
  thirdparty: tp,
}: {
  skillTab: SkillTab;
  allSearch: string;
  onAllSearchChange: (value: string) => void;
  onAllSearchSubmit: (value: string) => void;
  showMarketplace: boolean;
  showThirdparty: boolean;
  offline: boolean;
  marketplace: MarketplaceSkills;
  thirdparty: ThirdpartySkills;
}) {
  const { t } = useTranslation("skills");
  const compact = skillTab === "all";
  return (
    <div className={compact ? "space-y-8" : "space-y-4"}>
      {compact && (
        <div className="space-y-3">
          <AbilityCatalogSearch
            value={allSearch}
            onChange={onAllSearchChange}
            onSubmit={onAllSearchSubmit}
            placeholder={t("search.allPlaceholder")}
          />
        </div>
      )}
      {/* Skill 市场在 UB 上：没有 UB 服务的形态不显示这一段。 */}
      {showMarketplace && BUILD_CAPS.UB_SERVICES && (
        <section className="space-y-4">
          {compact && (
            <div className="flex items-center gap-2 text-body font-medium text-fg-secondary">
              <Store size={16} /> {t("tab.marketplace")}
            </div>
          )}
          <MarketplaceSection
            compact={compact}
            search={mp.search}
            loading={mp.loading}
            offline={offline}
            result={mp.marketplace}
            installingUid={mp.installing}
            uninstallingUid={mp.uninstalling}
            installedUids={mp.installedUids}
            onSearchChange={mp.setSearch}
            onLoad={(page) => void mp.load(page)}
            onInstall={(uid) => void mp.install(uid)}
            onUninstall={mp.requestUninstall}
          />
        </section>
      )}
      {showThirdparty && (
        <section className="space-y-4">
          {compact && (
            <div className="flex items-center gap-2 text-body font-medium text-fg-secondary">
              <Library size={16} /> {t("tab.thirdparty")}
            </div>
          )}
          <ThirdpartySection
            compact={compact}
            provider={tp.provider}
            providerBusy={tp.providerBusy}
            search={compact ? allSearch : tp.search}
            searching={tp.searching}
            results={tp.results}
            error={tp.error}
            forgeHint={tp.forgeHint}
            done={tp.done}
            installingName={tp.installing}
            uninstallingName={tp.uninstalling}
            installedNames={tp.installedNames}
            onSearchChange={tp.setSearch}
            onSearch={(value) => void tp.runSearch(value)}
            onProviderInstall={() => void tp.installProvider()}
            onProviderUninstall={() => void tp.uninstallProvider()}
            onInstall={(item) => void tp.install(item)}
            onUninstall={tp.requestUninstall}
            findInstalledName={tp.findInstalledName}
          />
        </section>
      )}
    </div>
  );
}
