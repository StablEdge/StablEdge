import { useTranslation } from "react-i18next";
import { ToneTag, type ToneTagTone } from "../../../shared/ui/ToneTag";

const FLAG_TONE: Readonly<Record<string, ToneTagTone>> = {
  read_only: "success",
  destructive: "warning",
  idempotent: "neutral",
  open_world: "info",
};

/**
 * 工具注解徽标（只读 / 破坏性 / 幂等 / 访问外部）。服务器自报的注解不可信，后面标「服务器自报」。
 * 文案在 skills 命名空间；对话内确认卡同样引用这里（ns 前缀写全）。
 */
export function McpAnnotationBadges({
  flags,
  selfReported,
}: {
  flags: readonly string[];
  selfReported: boolean;
}) {
  const { t } = useTranslation("skills");
  if (flags.length === 0) return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5" data-testid="mcp-annotation-badges">
      {flags.map((flag) => (
        <ToneTag key={flag} tone={FLAG_TONE[flag] ?? "neutral"}>
          {t(`mcp.annotation.${flag}`)}
        </ToneTag>
      ))}
      {selfReported && <span className="text-micro text-fg-subtle">{t("mcp.selfReported")}</span>}
    </span>
  );
}
