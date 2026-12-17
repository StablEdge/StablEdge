/**
 * 点待接入行打开的弹窗：和任务同一种详情弹窗壳（`DetailModalShell`），正文是原有的
 * `IntakeDetail`（发起人、建议、接入 / 拒绝、回执），不复制接入逻辑。
 */
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import { IntakeDetail } from "../intake/IntakeDetail";
import { useIntakeStore } from "../intake/intakeStore";
import { ExtItemModal, useExtModalItem } from "../ext/ExtItemModal";
import { DetailModalShell } from "./DetailModalShell";

export interface IntakeItemModalProps {
  /** 接入成功后：关弹窗并打开新建的任务。 */
  onAccepted: (issueId: string) => void;
}

/** 当前选中的待接入（`intakeStore.selectedId`）；没选中或已不在列表里时不渲染。 */
export function IntakeItemModal({ onAccepted }: IntakeItemModalProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const selectedId = useIntakeStore((state) => state.selectedId);
  const items = useIntakeStore((state) => state.listing?.items);
  const selected = selectedId ? items?.find((item) => item.id === selectedId) : undefined;
  const ext = useExtModalItem(selectedId); // 外部审批 / 合并请求与宿主收起的行走外部详情
  if (ext) return <ExtItemModal key={ext.id} item={ext} onAccepted={onAccepted} />;
  if (!selected) return null;
  const close = () => useIntakeStore.getState().select(null);
  return (
    <DetailModalShell
      kind="intake"
      title={t("issues.list.intakeTitle")}
      description={t("issues.list.groupHint.intake")}
      onClose={close}
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <IntakeDetail
          key={selected.id}
          item={selected}
          onAccepted={(issueId) => {
            close();
            onAccepted(issueId);
          }}
        />
      </div>
    </DetailModalShell>
  );
}
