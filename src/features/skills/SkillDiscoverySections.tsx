import { CheckCircle2, Library, Loader2, Plus, Store, TrendingUp, X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { ThirdpartyProviderStatus, ThirdpartySkillItem } from "../../generated/commands";
import type { MarketplaceResult } from "../../components/Skills/skillTypes";
import {
  MarketplaceSkillCard,
  ThirdpartySkillCard,
} from "../../components/Skills/SkillCatalogCard";
import {
  ABILITY_CATALOG_GRID_CLASS,
  ABILITY_CATALOG_STALE_CLASS,
  AbilityCatalogEmpty,
  AbilityCatalogLoading,
  AbilityCatalogSearch,
} from "./AbilityCatalogPrimitives";
import { ThirdpartyForgeNotice } from "./ThirdpartyForgeNotice";
import type { ThirdpartyForgeHint } from "./thirdpartyForgeHint";

export function MarketplaceSection({
  compact,
  search,
  loading,
  offline,
  result,
  installingUid,
  uninstallingUid,
  installedUids,
  onSearchChange,
  onLoad,
  onInstall,
  onUninstall,
}: {
  compact: boolean;
  search: string;
  loading: boolean;
  offline: boolean;
  result: MarketplaceResult | null;
  installingUid: string | null;
  uninstallingUid: string | null;
  installedUids: Set<string>;
  onSearchChange: (value: string) => void;
  onLoad: (page: number) => void;
  onInstall: (uid: string) => void;
  onUninstall: (uid: string) => void;
}) {
  const { t } = useTranslation("skills");
  return (
    <>
      {!compact && (
        <AbilityCatalogSearch
          value={search}
          onChange={onSearchChange}
          onSubmit={() => onLoad(1)}
          placeholder={t("marketplace.searchPlaceholder")}
        />
      )}
      {loading && !(result && result.items.length > 0) ? (
        <AbilityCatalogLoading />
      ) : result && result.items.length > 0 ? (
        <>
          <div
            className={`${ABILITY_CATALOG_GRID_CLASS}${loading ? ` ${ABILITY_CATALOG_STALE_CLASS}` : ""}`}
            aria-busy={loading}
          >
            {result.items.map((item) => (
              <MarketplaceSkillCard
                key={item.uid}
                item={item}
                onInstall={onInstall}
                onUninstall={onUninstall}
                installing={installingUid === item.uid}
                uninstalling={uninstallingUid === item.uid}
                installedUids={installedUids}
              />
            ))}
          </div>
          {result.pages > 1 && (
            <div className="flex items-center justify-center gap-2 pt-2">
              {Array.from({ length: result.pages }, (_, index) => index + 1).map((page) => (
                <button
                  key={page}
                  type="button"
                  onClick={() => onLoad(page)}
                  className={`rounded-md px-3 py-1 text-caption transition-colors ${
                    page === result.page
                      ? "bg-surface-active text-fg shadow-sm"
                      : "text-fg-muted hover:bg-surface-hover hover:text-fg"
                  }`}
                >
                  {page}
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <AbilityCatalogEmpty
          icon={<Store size={48} strokeWidth={1.5} />}
          title={t(offline ? "marketplace.emptyOffline" : "marketplace.empty")}
        />
      )}
    </>
  );
}

export function ThirdpartySection({
  compact,
  provider,
  providerBusy,
  search,
  searching,
  results,
  error,
  forgeHint = null,
  done,
  installingName,
  uninstallingName,
  installedNames,
  onSearchChange,
  onSearch,
  onProviderInstall,
  onProviderUninstall,
  onInstall,
  onUninstall,
  findInstalledName,
}: {
  compact: boolean;
  provider: ThirdpartyProviderStatus | null;
  providerBusy: boolean;
  search: string;
  searching: boolean;
  results: ThirdpartySkillItem[];
  error: string | null;
  forgeHint?: ThirdpartyForgeHint | null;
  done: string | null;
  installingName: string | null;
  uninstallingName: string | null;
  installedNames: Set<string>;
  onSearchChange: (value: string) => void;
  onSearch: (value: string) => void;
  onProviderInstall: () => void;
  onProviderUninstall: () => void;
  onInstall: (item: ThirdpartySkillItem) => void;
  onUninstall: (item: ThirdpartySkillItem) => void;
  findInstalledName: (item: ThirdpartySkillItem) => string | undefined;
}) {
  const { t } = useTranslation("skills");
  const providerRow = (
    <div className="flex items-start justify-between gap-4">
      <p className="text-caption text-fg-muted">{t("thirdparty.provider.hint")}</p>
      {provider?.installed ? (
        <button
          type="button"
          onClick={onProviderUninstall}
          disabled={providerBusy}
          className="flex shrink-0 items-center gap-1.5 rounded-lg bg-surface-active px-3 py-1.5 text-body text-fg-secondary hover:bg-surface-hover disabled:opacity-50"
        >
          {providerBusy ? <Loader2 size={14} className="animate-spin" /> : <X size={14} />}
          {t("thirdparty.provider.uninstall")}
        </button>
      ) : provider !== null ? (
        <button
          type="button"
          onClick={onProviderInstall}
          disabled={providerBusy}
          className="flex shrink-0 items-center gap-1.5 rounded-lg bg-brand-500 px-3 py-1.5 text-body text-on-accent disabled:opacity-50"
        >
          {providerBusy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
          {t("thirdparty.provider.install")}
        </button>
      ) : null}
    </div>
  );

  return (
    <>
      {!compact && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-body font-medium text-fg-secondary">
            <Library size={16} /> {t("tab.thirdparty")}
          </div>
          {providerRow}
        </div>
      )}
      {!compact && provider?.installed && (
        <AbilityCatalogSearch
          value={search}
          onChange={(value) => {
            onSearchChange(value);
            if (!value.trim()) onSearch("");
          }}
          onSubmit={onSearch}
          placeholder={t("thirdparty.searchPlaceholder")}
        />
      )}
      {forgeHint ? (
        <ThirdpartyForgeNotice hint={forgeHint} detail={error} />
      ) : (
        error && <p className="text-caption text-danger">{error}</p>
      )}
      {done && (
        <p className="flex items-center gap-1.5 text-caption text-success">
          <CheckCircle2 size={14} /> {t("thirdparty.installed", { name: done })}
        </p>
      )}
      {provider?.installed ? (
        searching && results.length === 0 ? (
          <AbilityCatalogLoading />
        ) : results.length > 0 ? (
          <div className="space-y-3">
            {search.trim().length < 2 && (
              <div className="flex items-center gap-2 text-caption text-fg-muted">
                <TrendingUp size={14} /> {t("thirdparty.recommended")}
              </div>
            )}
            <div
              className={`${ABILITY_CATALOG_GRID_CLASS}${searching ? ` ${ABILITY_CATALOG_STALE_CLASS}` : ""}`}
              aria-busy={searching}
            >
              {results.map((item) => {
                const name = item.id || item.name;
                const installed =
                  installedNames.has(item.name.toLowerCase()) ||
                  installedNames.has(name.toLowerCase());
                return (
                  <ThirdpartySkillCard
                    key={`${item.source}:${name}`}
                    item={item}
                    installed={installed}
                    installing={installingName === name}
                    uninstalling={uninstallingName === findInstalledName(item)}
                    onInstall={onInstall}
                    onUninstall={() => onUninstall(item)}
                  />
                );
              })}
            </div>
          </div>
        ) : (
          <EmptyThirdparty title={t("thirdparty.empty.title")} hint={t("thirdparty.empty.hint")} />
        )
      ) : (
        <div className="space-y-4">
          <EmptyThirdparty
            title={t("thirdparty.disabled.title")}
            hint={t("thirdparty.disabled.hint")}
          />
          {providerRow}
        </div>
      )}
    </>
  );
}

function EmptyThirdparty({ title, hint }: { title: string; hint: string }) {
  return (
    <AbilityCatalogEmpty icon={<Library size={48} strokeWidth={1.5} />} title={title} hint={hint} />
  );
}
