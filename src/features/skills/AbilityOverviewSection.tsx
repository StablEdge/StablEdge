import { LayoutGrid, Library, Store, TrendingUp } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  MarketplaceSkillCard,
  ThirdpartySkillCard,
} from "../../components/Skills/SkillCatalogCard";
import { ABILITY_CATALOG_GRID_CLASS, AbilityCatalogLoading } from "./AbilityCatalogPrimitives";
import type { MarketplaceSkills } from "./useMarketplaceSkills";
import type { ThirdpartySkills } from "./useThirdpartySkills";

const OVERVIEW_DOMAIN_BADGE =
  "shrink-0 rounded-md bg-surface-active px-2 py-0.5 text-caption font-medium text-fg-muted";

/** 能力中心「全部」总览：Skill 市场与第三方推荐各成一段，都没有时给空态。 */
export function AbilityOverviewSection({
  marketplace: mp,
  thirdparty: tp,
}: {
  marketplace: MarketplaceSkills;
  thirdparty: ThirdpartySkills;
}) {
  const { t } = useTranslation("skills");
  const marketplace = mp.marketplace;

  if (
    (mp.loading || tp.searching) &&
    !(marketplace && marketplace.items.length > 0) &&
    tp.results.length === 0
  ) {
    return <AbilityCatalogLoading />;
  }

  if (
    !(marketplace && marketplace.items.length > 0) &&
    !(tp.provider?.installed && tp.results.length > 0)
  ) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-fg-subtle space-y-2">
        <LayoutGrid size={48} strokeWidth={1.5} />
        <p className="text-body">{t("ability.all.empty.title")}</p>
        <p className="text-caption">{t("ability.all.empty.hint")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {marketplace && marketplace.items.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-body font-medium text-fg-secondary">
            <span className={OVERVIEW_DOMAIN_BADGE}>{t("ability.tab.skills")}</span>
            <span className="flex items-center gap-2">
              <Store size={16} /> {t("tab.marketplace")}
            </span>
            <span className="text-caption font-normal text-fg-muted">
              {t("marketplace.subtitle")}
            </span>
          </div>
          <div className={ABILITY_CATALOG_GRID_CLASS}>
            {marketplace.items.map((item) => (
              <MarketplaceSkillCard
                key={item.uid}
                item={item}
                onInstall={mp.install}
                onUninstall={mp.requestUninstall}
                installing={mp.installing === item.uid}
                uninstalling={mp.uninstalling === item.uid}
                installedUids={mp.installedUids}
              />
            ))}
          </div>
        </section>
      )}
      {tp.provider?.installed && tp.results.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-body font-medium text-fg-secondary">
            <span className={OVERVIEW_DOMAIN_BADGE}>{t("ability.tab.skills")}</span>
            <span className="flex items-center gap-2">
              <Library size={16} /> {t("tab.thirdparty")}
            </span>
            <span className="flex items-center gap-1 text-caption font-normal text-fg-muted">
              <TrendingUp size={14} /> {t("thirdparty.recommended")}
            </span>
          </div>
          <div className={ABILITY_CATALOG_GRID_CLASS}>
            {tp.results.map((item) => {
              const skillName = item.id || item.name;
              const installed =
                tp.installedNames.has(item.name.toLowerCase()) ||
                tp.installedNames.has(skillName.toLowerCase());
              return (
                <ThirdpartySkillCard
                  key={`${item.source}:${skillName}`}
                  item={item}
                  installed={installed}
                  installing={tp.installing === skillName}
                  uninstalling={tp.uninstalling === tp.findInstalledName(item)}
                  onInstall={tp.install}
                  onUninstall={() => tp.requestUninstall(item)}
                />
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
