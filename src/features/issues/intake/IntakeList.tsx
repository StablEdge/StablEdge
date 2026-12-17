import { useTranslation } from "react-i18next";
import type { IntakeItem } from "../../../generated/commands";
import { formatDateTime, getLocale } from "../../../i18n";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { ExternalActorTag } from "./ExternalActorTag";
import { usePeerThreadName } from "../../peer-inbox/usePeerThreadName";
import { ISSUE_I18N_NS } from "../constants";
import { sourceI18nId } from "../platformSource";
import { SUGGESTION_TONE } from "./constants";
import { intakeHeadline } from "./intakeLogic";
import { useIntakeActor } from "./useIntakeActor";

export interface IntakeListProps {
  items: readonly IntakeItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

const ROW_BASE_CLASS =
  "flex w-full flex-col gap-1 rounded-lg px-3 py-2 text-left transition-colors";
const ROW_ACTIVE_CLASS = "bg-surface-active";
const ROW_IDLE_CLASS = "hover:bg-surface-hover";

/**
 * 发起人：Agent 来源显示来源对话名（行本身是按钮，这里不再嵌可点的链接；跳转在详情里）；
 * 其余来源显示名字（同事来源查同事目录）或兜底文案，不显示裸 id。
 */
function IntakeActor({ item }: { item: IntakeItem }) {
  const origin = usePeerThreadName(item.agent?.originThreadId ?? null);
  const actor = useIntakeActor(item);
  return <>{item.agent ? origin.name : actor.name}</>;
}

/** 待接入列表：每行是来源 + 建议 + 标题，下面一行是发起人与时间。 */
export function IntakeList({ items, selectedId, onSelect }: IntakeListProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const locale = getLocale();
  if (items.length === 0) {
    return (
      <p className="px-3 py-6 text-center text-caption text-fg-muted">{t("issues.intake.empty")}</p>
    );
  }
  return (
    <ul className="space-y-0.5" data-testid="intake-list">
      {items.map((item) => (
        <li key={item.id}>
          <button
            type="button"
            aria-current={item.id === selectedId}
            onClick={() => onSelect(item.id)}
            className={`${ROW_BASE_CLASS} ${item.id === selectedId ? ROW_ACTIVE_CLASS : ROW_IDLE_CLASS}`}
          >
            <span className="flex min-w-0 items-center gap-2">
              <ToneTag tone="info">
                {t(`issues.intake.source.${sourceI18nId(item.source)}`)}
              </ToneTag>
              <ExternalActorTag subject={item} />
              {item.state !== "pending" && (
                <ToneTag tone="neutral">{t(`issues.intake.state.${item.state}`)}</ToneTag>
              )}
              {item.state === "pending" && !item.agent && (
                <ToneTag tone={SUGGESTION_TONE[item.suggestion]}>
                  {t(`issues.intake.suggestion.${item.suggestion}`)}
                </ToneTag>
              )}
              <span className="min-w-0 flex-1 truncate text-body text-fg">
                {intakeHeadline(item)}
              </span>
            </span>
            <span className="truncate text-micro tabular-nums text-fg-subtle">
              <IntakeActor item={item} /> · {formatDateTime(item.createdAt, locale)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
