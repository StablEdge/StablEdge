import { useEffect, useState } from "react";
import { UserRound } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import { useEditorStore } from "../../stores/editorStore";
import { useBrowserIdentityStore } from "../../stores/browserIdentityStore";
import {
  browserIdentityDisplayName,
  DEFAULT_BROWSER_IDENTITY_COLOR,
  DEFAULT_BROWSER_IDENTITY_ID,
} from "./browserIdentityConstants";

/**
 * 浏览器工具条的身份切换入口：显示当前标签所属身份，点击弹出身份列表——
 * 选择另一个身份会把**当前 URL** 用该身份新开一个标签（已 hot 的标签不能
 * 动态换身份，见 `BrowserEditorTab.identityId` 注释），而不是原地切换。
 */
export function BrowserIdentityPicker({ url, identityId }: { url: string; identityId: string }) {
  const { t } = useTranslation("editor");
  const identities = useBrowserIdentityStore((s) => s.identities);
  const load = useBrowserIdentityStore((s) => s.load);
  const openBrowserTab = useEditorStore((s) => s.openBrowserTab);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    void load(t("browser.identity.defaultName"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = identities.find((i) => i.id === identityId);
  const currentColor = current?.colorTag ?? DEFAULT_BROWSER_IDENTITY_COLOR;
  const defaultLabel = t("browser.identity.defaultName");
  const currentName = current
    ? browserIdentityDisplayName(current, defaultLabel)
    : identityId === DEFAULT_BROWSER_IDENTITY_ID
      ? defaultLabel
      : identityId;

  return (
    <DropdownShell
      open={open}
      onOpenChange={setOpen}
      offset={4}
      role="menu"
      className="z-[100] min-w-[10rem] overflow-hidden rounded-lg border border-line bg-surface-elevated py-1 shadow-lg"
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps()}
          ref={ref}
          type="button"
          title={t("browser.identity.current", { name: currentName })}
          className="flex shrink-0 items-center gap-1 rounded px-1.5 h-7 text-caption text-fg-muted hover:bg-surface-row-hover transition-colors"
        >
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: currentColor }}
          />
          <UserRound size={12} className="shrink-0" />
        </button>
      )}
    >
      <div className="px-3 py-1 text-micro text-fg-subtle">{t("browser.identity.switchTo")}</div>
      {identities.map((identity) => (
        <button
          key={identity.id}
          type="button"
          onClick={() => {
            setOpen(false);
            if (identity.id === identityId) return;
            openBrowserTab({ url, forceNew: true, identityId: identity.id });
          }}
          className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-body transition-colors hover:bg-surface-hover ${
            identity.id === identityId ? "font-medium text-fg" : "text-fg-secondary"
          }`}
        >
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: identity.colorTag }}
          />
          <span className="truncate">{browserIdentityDisplayName(identity, defaultLabel)}</span>
        </button>
      ))}
      <div className="my-1 border-t border-line" />
      <div className="px-3 py-1 text-micro text-fg-subtle">{t("browser.identity.manageHint")}</div>
    </DropdownShell>
  );
}
