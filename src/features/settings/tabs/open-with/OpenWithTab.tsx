import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw, Search } from "../../../../shared/ui/icons";
import type { OpenCategory } from "../../../../components/editor/fileTypes";
import { getModKeyLabel } from "../../../../i18n/modKey";
import { DangerConfirmDialog } from "../../../../shared/ui/DangerConfirmDialog";
import {
  filterCatalog,
  handlerProbeExtForCategory,
  normalizeExtQuery,
  overrideCount,
} from "../../../open-with/openWithCatalog";
import { openHandlerPicker } from "../../../open-with/handlerPickerStore";
import {
  resetOpenWithPrefs,
  saveCategoryDefault,
  saveExtSetting,
  useOpenWithPrefs,
} from "../../../open-with/openWithPrefs";
import {
  SettingsActionButton,
  SettingsDropdown,
  SettingsSection,
  SettingsStatusLine,
  SettingsTabLayout,
} from "../../ui/SettingsRows";
import {
  SettingsCollapsibleGroup,
  SettingsCollapsibleItem,
} from "../../ui/SettingsCollapsibleGroup";
import {
  SETTINGS_DANGER_BUTTON_CLASS,
  SETTINGS_FIELD_CONTROL_CLASS,
} from "../../ui/settingsStyles";
import { FileTreeSettingsSection } from "./FileTreeSettingsSection";
import { HtmlPreviewSettingsSection } from "./HtmlPreviewSettingsSection";
import {
  PICK_OTHER_APP,
  useExternalEditors,
  useOpenWithOptions,
  type CategoryValue,
  type ExtValue,
} from "./useOpenWithOptions";

/** 大类行说明里预览的扩展名个数。 */
const EXT_PREVIEW_COUNT = 6;

/**
 * 打开方式：每个大类一行下拉，展开后按扩展名细调；顶部按扩展名搜索，底部全部恢复默认。
 * 改动立即写入本机偏好，各入口下次点击即按新设置打开。之后是 HTML 预览和文件树两节。
 */
export function OpenWithTab() {
  const { t } = useTranslation("settings");
  const prefs = useOpenWithPrefs();
  const editors = useExternalEditors();
  const options = useOpenWithOptions(prefs, editors);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<OpenCategory>>(new Set());
  const [status, setStatus] = useState<string | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);

  const searching = normalizeExtQuery(query) !== "";
  const catalog = filterCatalog(query);
  const customizedCount = Object.keys(prefs.categories).length + Object.keys(prefs.exts).length;
  const customized = customizedCount > 0;

  const toggle = (category: OpenCategory) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });

  const changeCategory = (category: OpenCategory, name: string, value: CategoryValue) => {
    if (value !== PICK_OTHER_APP) {
      saveCategoryDefault(category, value);
      return;
    }
    const ext = handlerProbeExtForCategory(category);
    if (!ext) return;
    const title = t("openWith.pickerTitleCategory", { name });
    openHandlerPicker({ mode: "setting", ext, target: { category }, title });
  };

  const changeExt = (ext: string, value: ExtValue) => {
    if (value !== PICK_OTHER_APP) {
      saveExtSetting(ext, value);
      return;
    }
    const title = t("openWith.pickerTitleExt", { ext });
    openHandlerPicker({ mode: "setting", ext, target: { ext }, title });
  };

  const resetAll = () => {
    resetOpenWithPrefs();
    setConfirmingReset(false);
    setStatus(t("openWith.resetDone"));
  };

  return (
    <SettingsTabLayout>
      {/* 页名已是「打开方式」，第一节不再挂同义的「默认打开方式」（12-01）。 */}
      <SettingsSection description={t("openWith.descriptionMod", { mod: getModKeyLabel() })}>
        <div className="px-4 py-3">
          <label className={`${SETTINGS_FIELD_CONTROL_CLASS} gap-2`}>
            <Search size={14} className="shrink-0 text-fg-muted" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("openWith.searchPlaceholder")}
              aria-label={t("openWith.searchPlaceholder")}
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-body text-fg outline-none"
            />
          </label>
        </div>
        {catalog.length === 0 ? (
          <p className="px-4 py-3 text-caption text-fg-muted">
            {t("openWith.noMatch", { query: query.trim() })}
          </p>
        ) : (
          catalog.map(({ category, exts }) => {
            const name = t(`openWith.category.${category}`);
            const isOpen = searching || expanded.has(category);
            const count = overrideCount(prefs, category);
            return (
              <SettingsCollapsibleGroup
                key={category}
                title={name}
                description={exts
                  .slice(0, EXT_PREVIEW_COUNT)
                  .map((ext) => `.${ext}`)
                  .join("  ")}
                summary={count > 0 ? t("openWith.overrides", { count }) : undefined}
                expanded={isOpen}
                onToggle={() => toggle(category)}
                toggleLabel={t(isOpen ? "openWith.collapse" : "openWith.expand", { name })}
                control={
                  <SettingsDropdown
                    value={options.categoryValue(category)}
                    options={options.categoryOptions(category)}
                    onChange={(value) => changeCategory(category, name, value)}
                    ariaLabel={name}
                  />
                }
              >
                {exts.map((ext) => (
                  <SettingsCollapsibleItem
                    key={ext}
                    label={`.${ext}`}
                    control={
                      <SettingsDropdown
                        value={options.extValue(ext)}
                        options={options.extOptions(ext)}
                        onChange={(value) => changeExt(ext, value)}
                        ariaLabel={`.${ext}`}
                      />
                    }
                  />
                ))}
              </SettingsCollapsibleGroup>
            );
          })
        )}
      </SettingsSection>
      <p className="px-1 text-caption text-fg-subtle">{t("openWith.dangerousHint")}</p>
      <div className="flex items-center justify-end gap-3">
        <SettingsStatusLine message={status} />
        <SettingsActionButton
          className={SETTINGS_DANGER_BUTTON_CLASS}
          onClick={() => setConfirmingReset(true)}
          disabled={!customized}
        >
          <RotateCcw size={13} />
          {t("openWith.resetAll")}
        </SettingsActionButton>
      </div>
      <HtmlPreviewSettingsSection />
      <FileTreeSettingsSection />
      {confirmingReset && (
        <DangerConfirmDialog
          title={t("openWith.resetConfirm.title")}
          body={t("openWith.resetConfirm.message", { count: customizedCount })}
          confirmLabel={t("openWith.resetConfirm.action")}
          onConfirm={resetAll}
          onCancel={() => setConfirmingReset(false)}
        />
      )}
    </SettingsTabLayout>
  );
}
