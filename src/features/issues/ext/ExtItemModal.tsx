/**
 * 外部审批详情弹窗（S09–S17）：同一种详情弹窗壳（`DetailModalShell`），左栏内容、右栏决定面板。
 * 待接受里的外部审批 / 合并请求，以及「显示全部」子段里宿主收起的外部行，点开都到这里
 *（路由见 `useExtModalItem`，`IntakeItemModal` 里挂一行）。详情没读到前先用列表行里的字段画。
 * 「接受为待办」（Q9-A）换成原有的 `IntakeDetail` 接入表单，不复制接入逻辑。
 */
import { ExternalLink } from "../../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { extKindKey, extOf, isDecisionKind, isExtItem } from "../../../entities/issues/extSource";
import type { ExtItemDetail, IntakeItem } from "../../../generated/commands";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { ISSUE_I18N_NS } from "../constants";
import { IntakeDetail } from "../intake/IntakeDetail";
import { useIntakeStore } from "../intake/intakeStore";
import { issueErrorDetail } from "../issueLogic";
import { DetailModalShell } from "../list/DetailModalShell";
import { useExtVoidedStore } from "../list/extVoidedStore";
import { sourceI18nId } from "../platformSource";
import { ExtDecidePanel } from "./ExtDecidePanel";
import { ExtItemContent } from "./ExtItemContent";
import { openExtUrl } from "./openExtUrl";
import { useExtItem } from "./useExtItem";

const K = "issues.ext";
const LINK_BUTTON_CLASS =
  "flex h-8 items-center gap-1 rounded-lg px-2 text-caption text-info transition-colors hover:bg-surface-hover";
const LINK_ICON_SIZE = 14;

/**
 * 选中的这条要不要用外部详情：待接受里的外部审批 / 合并请求，或只在「显示全部」子段里的外部行。
 * 外部任务 / issue 仍走原有的待接入详情。
 */
export function useExtModalItem(selectedId: string | null): IntakeItem | null {
  const items = useIntakeStore((state) => state.listing?.items);
  const voided = useExtVoidedStore((state) => state.items);
  if (!selectedId) return null;
  const listed = items?.find((item) => item.id === selectedId);
  if (listed) return isDecisionKind(extOf(listed)?.kind) ? listed : null;
  const extra = voided.find((item) => item.id === selectedId);
  return extra && isExtItem(extra) ? extra : null;
}

/** 详情还没读到时，用列表行里已有的字段先画左栏。 */
function fallbackDetail(item: IntakeItem): ExtItemDetail {
  const ext = extOf(item);
  return {
    source: item.source,
    kind: ext?.kind ?? "",
    title: item.title,
    from: ext?.from ?? null,
    dueAt: ext?.dueAt ?? null,
    rawStatus: "",
    externalId: item.externalThreadId,
    displayRef: null,
    receivedAt: item.createdAt,
    url: item.link || null,
    decidable: ext?.decidable ?? false,
    body: item.text || null,
    latestDecision: null,
  };
}

export interface ExtItemModalProps {
  item: IntakeItem;
  /** 接受为待办成功后：关弹窗并打开新建的任务。 */
  onAccepted: (issueId: string) => void;
}

export function ExtItemModal({ item, onAccepted }: ExtItemModalProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const controller = useExtItem({ intakeId: item.id });
  const [local, setLocal] = useState(false);
  const close = () => useIntakeStore.getState().select(null);
  const detail = controller.detail ?? fallbackDetail(item);
  const listed = useIntakeStore((state) => state.listing?.items.some((row) => row.id === item.id));
  const canLocal = item.state === "pending" && Boolean(listed);
  const url = detail.url;
  return (
    <DetailModalShell
      kind="intake"
      title={t(`issues.intake.source.${sourceI18nId(item.source)}`)}
      titleAside={
        isDecisionKind(detail.kind) && (
          <ToneTag tone="info">{t(`${K}.kind.${extKindKey(detail.kind)}`)}</ToneTag>
        )
      }
      headerActions={
        url && (
          <button type="button" className={LINK_BUTTON_CLASS} onClick={() => openExtUrl(url)}>
            <ExternalLink size={LINK_ICON_SIZE} aria-hidden />
            {t(`${K}.detail.openOnPlatform`)}
          </button>
        )
      }
      onClose={close}
    >
      {local ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <IntakeDetail
            key={item.id}
            item={item}
            onAccepted={(issueId) => {
              close();
              onAccepted(issueId);
            }}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1" data-testid="ext-item-modal">
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
            <ExtItemContent detail={detail} />
          </div>
          <aside className="flex min-h-0 w-[21.25rem] shrink-0 flex-col overflow-y-auto border-l border-line bg-surface-elevated">
            {controller.loadError && !controller.detail ? (
              <div className="p-5">
                <InlineAlert tone="danger">{issueErrorDetail(controller.loadError)}</InlineAlert>
              </div>
            ) : (
              <ExtDecidePanel
                detail={detail}
                controller={controller}
                onLocalAccept={canLocal ? () => setLocal(true) : undefined}
              />
            )}
            <p className="mt-auto px-5 pb-4 text-caption text-fg-subtle">
              {t(`${K}.detail.auditNote`)}
            </p>
          </aside>
        </div>
      )}
    </DetailModalShell>
  );
}
