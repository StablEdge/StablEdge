import { useTranslation } from "react-i18next";
import {
  Check,
  Folder,
  FolderOpen,
  MessageSquare,
  ShieldCheck,
  SlidersHorizontal,
  type LucideIcon,
} from "../../../shared/ui/icons";
import type { StartupBrand } from "./brand";

interface AsideChip {
  key: string;
  icon: LucideIcon;
  /** 三张卡错开一点，像随手叠起来的一摞。 */
  offset: string;
}

const CHIPS: readonly AsideChip[] = [
  { key: "startup.aside.conversations", icon: MessageSquare, offset: "" },
  { key: "startup.aside.projects", icon: Folder, offset: "translate-x-5" },
  { key: "startup.aside.settings", icon: SlidersHorizontal, offset: "translate-x-2" },
];

/**
 * 启动失败页左栏（方案 B）：品牌、「对话 / 项目 / 设置都在」的插画、安心区和「打开数据目录」。
 * 安心信息整体放在这里，右栏只讲问题和操作。插画用 div 加已登记的 lucide 图标拼，不引图片资源。
 */
export function StartupFailureAside({
  brand,
  version,
  onOpenDataDir,
  openDataDirError,
}: {
  brand: StartupBrand;
  version: string | null;
  onOpenDataDir: () => void;
  openDataDirError: string | null;
}) {
  const { t } = useTranslation("diagnostics");

  return (
    <aside className="flex min-h-0 flex-col bg-chat-block px-10 pb-9 pt-7">
      <div className="flex items-center gap-2.5">
        {brand.logoSrc ? (
          <img src={brand.logoSrc} alt="" className="h-7 w-7 shrink-0 object-contain" />
        ) : null}
        <span className="text-body-lg font-semibold text-fg">{brand.name}</span>
        {version ? <span className="text-caption text-fg-subtle">{`v${version}`}</span> : null}
      </div>

      <div aria-hidden="true" className="flex flex-1 items-center justify-center py-6">
        <div className="relative w-60">
          {CHIPS.map(({ key, icon: Icon, offset }) => (
            <div
              key={key}
              className={`mb-2.5 grid h-14 grid-cols-[2rem_1fr_1rem] items-center gap-3 rounded-xl bg-chat-inset px-3.5 ring-1 ring-line-hairline ${offset}`}
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-soft text-brand">
                <Icon size={16} />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-body font-medium text-fg-secondary">
                  {t(key)}
                </span>
                <span className="mt-1.5 block h-1 w-2/3 rounded-full bg-line-hairline" />
              </span>
              <Check size={16} strokeWidth={2.5} className="text-success" />
            </div>
          ))}
          <span className="absolute -bottom-5 -right-10 flex h-12 w-12 items-center justify-center rounded-full bg-chat-inset text-success ring-1 ring-line-hairline">
            <ShieldCheck size={24} strokeWidth={1.75} />
          </span>
        </div>
      </div>

      <div>
        <h2 className="text-subtitle font-semibold text-fg">{t("startup.dataSafeTitle")}</h2>
        <p className="mt-1 text-caption leading-relaxed text-fg-muted">{t("startup.dataSafe")}</p>
        <p className="text-caption leading-relaxed text-fg-muted">
          {t("startup.details.dataDirNote")}
        </p>
        <button
          type="button"
          onClick={onOpenDataDir}
          className="mt-3 inline-flex items-center gap-1.5 rounded-chat-control text-caption text-brand transition-colors hover:text-brand-hover"
        >
          <FolderOpen size={14} />
          {t("startup.action.openDataDir")}
        </button>
        {openDataDirError ? (
          <p role="alert" className="mt-2 text-caption text-danger">
            {t("startup.action.openDataDirFailed", { error: openDataDirError })}
          </p>
        ) : null}
      </div>
    </aside>
  );
}
