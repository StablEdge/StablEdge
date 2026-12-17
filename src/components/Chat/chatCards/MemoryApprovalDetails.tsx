import { useTranslation } from "react-i18next";
import {
  MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE,
  MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE,
} from "../../../generated/memoryProtocol";
import type { MemoryApprovalPayload } from "./memoryApprovalPayload";

/**
 * 记忆写入确认卡的正文：种类、范围、标题、内容摘要，写成深刻记忆时附该范围额度。
 * Q-286：同一条还有别的卡在等（合卡）、与已有条目相近、额度与查重读不到时各加一行提示。
 */
export function MemoryApprovalDetails({
  payload,
  groupSize,
}: {
  payload: MemoryApprovalPayload;
  groupSize?: number;
}) {
  const { t } = useTranslation("chat");
  const kindLabel = (kind: string) => t(`permission.memory.kind.${kind}`);
  const { kind: to, currentKind: from } = payload;
  const resulting = to ?? from;
  const kindText =
    payload.action === "update" && from && to && from !== to
      ? `${kindLabel(from)} → ${kindLabel(to)}`
      : resulting
        ? kindLabel(resulting)
        : "";

  return (
    <div
      className="grid gap-1 px-4 py-2 text-caption text-fg-subtle"
      data-testid="memory-approval-details"
    >
      {kindText && (
        <div>
          {t("permission.memory.kindLabel")}: <span className="text-fg-secondary">{kindText}</span>
        </div>
      )}
      {payload.scope && (
        <div>
          {t("permission.memory.scopeLabel")}:{" "}
          <span className="text-fg-secondary">{t(`permission.memory.scope.${payload.scope}`)}</span>
        </div>
      )}
      {resulting === "experience" && payload.title && (
        <div>
          {t("permission.memory.titleLabel")}:{" "}
          <span className="text-fg-secondary">{payload.title}</span>
        </div>
      )}
      {payload.action !== "forget" && payload.summary && (
        <div className="whitespace-pre-wrap break-words">
          {t("permission.memory.textLabel", { chars: payload.textChars })}:{" "}
          <span className="text-fg-secondary">
            {payload.summary}
            {payload.summaryTruncated ? "…" : ""}
          </span>
        </div>
      )}
      {payload.action !== "forget" && payload.tags.length > 0 && (
        <div>
          {t("permission.memory.tagsLabel")}:{" "}
          <span className="text-fg-secondary">
            {payload.tags.map((tag) => `#${tag}`).join(" ")}
          </span>
        </div>
      )}
      {payload.deepUsage && (
        <div data-testid="memory-approval-usage">
          {t("permission.memory.deepUsage", {
            entries: payload.deepUsage.entries,
            entriesMax: MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE,
            chars: payload.deepUsage.chars.toLocaleString(),
            charsMax: MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE.toLocaleString(),
          })}
        </div>
      )}
      {payload.similarTo && (
        <div data-testid="memory-approval-similar">
          {t("permission.memory.similarHint", {
            title: payload.similarTo.title || payload.similarTo.id,
          })}
        </div>
      )}
      {payload.contextUnavailable && (
        <div data-testid="memory-approval-context-unavailable">
          {t("permission.memory.contextUnavailable")}
        </div>
      )}
      {groupSize !== undefined && groupSize > 1 && (
        <div data-testid="memory-approval-group">
          {t("permission.memory.groupHint", { others: groupSize - 1 })}
        </div>
      )}
    </div>
  );
}
