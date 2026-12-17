import { useTranslation } from "react-i18next";
import { Search } from "../../../shared/ui/icons";

/** 模型名搜索框：服务商页的模型清单和「刷新模型列表」的新模型面板共用。 */
export function MeModelSearchBox({
  value,
  onChange,
  testId,
  className = "max-w-xs",
}: {
  value: string;
  onChange: (value: string) => void;
  testId: string;
  /** 宽度：默认最宽 xs；选模型工具栏里传 `flex-1` 占满剩余宽度。 */
  className?: string;
}) {
  const { t } = useTranslation("settings");
  return (
    <label
      className={`flex h-8 ${className} items-center gap-2 rounded-lg bg-chat-inset px-2.5 text-fg-subtle`}
    >
      <Search size={14} className="shrink-0" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t("meCore.provider.modelSearch")}
        aria-label={t("meCore.provider.modelSearch")}
        // 原生清空「×」是系统蓝，不合灰阶规矩，藏掉。
        className="min-w-0 flex-1 bg-transparent text-caption text-fg outline-none placeholder:text-fg-subtle [&::-webkit-search-cancel-button]:hidden"
        data-testid={testId}
      />
    </label>
  );
}
