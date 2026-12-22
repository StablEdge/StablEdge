import { useTranslation } from "react-i18next";

import { BrandMark } from "../../components/editor/BrandMark";
import { DISPLAY_NAME } from "../../platform/buildFlavor";
import { MAC_LID_TESTID } from "./constants";

/** 系统设置登录项里显示的应用名（Me 版是「StablEdge Me」，按旧名找不到）。 */
export const LID_LOGIN_ITEM_APP = DISPLAY_NAME;

/** 系统设置「允许在后台」里那一行的示意（自己画，不贴系统截图）：图标 + 名称 + 开关。 */
function LoginItemRowSketch({ app }: { app: string }) {
  return (
    <div
      aria-hidden="true"
      className="flex max-w-xs items-center gap-2.5 rounded-xl border border-line bg-surface px-3 py-2"
    >
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-brand text-on-accent">
        <BrandMark size={16} />
      </span>
      <span className="min-w-0 flex-1 truncate text-caption font-medium text-fg">{app}</span>
      <span className="relative h-5 w-9 shrink-0 rounded-full bg-brand-500">
        <span className="absolute right-0.5 top-0.5 h-4 w-4 rounded-full bg-on-accent shadow" />
      </span>
    </div>
  );
}

/**
 * 开关已开、后台助手还没在系统设置里被允许时，卡片里紧跟开关的一行「还差一步」：
 * 一行路径 + 一个「打开系统设置」按钮，中性底色，不用彩色描边提示条（12-17 用户定稿）。
 * `detailed`（授权向导里）再加登录项示意图和折叠的「找不到？」。允许后状态轮询变成生效，这一行随之消失。
 */
export function LidApprovalRow({
  onOpen,
  busy,
  detailed = false,
}: {
  onOpen: () => void;
  busy: boolean;
  detailed?: boolean;
}) {
  const { t } = useTranslation("settings");
  const app = LID_LOGIN_ITEM_APP;
  return (
    <div
      role="status"
      data-testid={MAC_LID_TESTID.APPROVAL}
      className="border-t border-line bg-surface-active/40 px-4 py-3.5"
    >
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-body font-medium text-fg">{t("macLid.approval.rowTitle", { app })}</p>
          <p className="mt-0.5 text-caption leading-relaxed text-fg-muted">
            <span className="font-medium text-fg-secondary">{t("macLid.approval.path")}</span>
            {" · "}
            {t("macLid.approval.password")}
          </p>
        </div>
        <button
          type="button"
          onClick={onOpen}
          disabled={busy}
          data-testid={MAC_LID_TESTID.APPROVAL_OPEN}
          className="shrink-0 rounded-lg bg-brand-500 px-3 py-1.5 text-caption font-medium text-on-accent transition-colors hover:bg-brand-600 disabled:opacity-50"
        >
          {t("macLid.approval.open")}
        </button>
      </div>
      {detailed ? (
        <>
          <div className="mt-2.5">
            <LoginItemRowSketch app={app} />
          </div>
          <details data-testid={MAC_LID_TESTID.APPROVAL_STUCK} className="mt-2 text-caption">
            <summary className="cursor-pointer select-none text-fg-link">
              {t("macLid.approval.stuckTitle")}
            </summary>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-relaxed text-fg-muted">
              <li>{t("macLid.approval.stuckScroll", { app })}</li>
              <li>{t("macLid.approval.stuckManual")}</li>
            </ul>
            <button
              type="button"
              onClick={onOpen}
              disabled={busy}
              data-testid={MAC_LID_TESTID.APPROVAL_REOPEN}
              className="mt-1 text-fg-link hover:underline disabled:opacity-50"
            >
              {t("macLid.approval.reopen")}
            </button>
          </details>
        </>
      ) : null}
    </div>
  );
}
