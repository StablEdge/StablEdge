import { AlertTriangle } from "../../shared/ui/icons";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import {
  OFFICE_CHOICE_TONE,
  useOfficeChoiceStore,
  type OfficeChoiceRequest,
  type OfficeChoiceTone,
} from "./officeChoice";
import {
  OFFICE_DIALOG_CANCEL_CLASS,
  OFFICE_DIALOG_DANGER_CLASS,
  OFFICE_DIALOG_PRIMARY_CLASS,
} from "./officeDialogStyles";

const TONE_CLASS: Record<OfficeChoiceTone, string> = {
  [OFFICE_CHOICE_TONE.CANCEL]: OFFICE_DIALOG_CANCEL_CLASS,
  [OFFICE_CHOICE_TONE.DANGER]: OFFICE_DIALOG_DANGER_CLASS,
  [OFFICE_CHOICE_TONE.PRIMARY]: OFFICE_DIALOG_PRIMARY_CLASS,
};

/**
 * Office 选择框的界面（和未保存确认框同一套弹窗、按钮样式）：警告图标 + 标题、一段说明、按钮一排。
 * 焦点默认在第一个 `cancel` 色按钮上，Enter 就是它；关窗和 Esc 按 `cancelId`。
 * 调用方一般不直接用，经 `askOfficeChoice` 由下面的 Host 弹；保存冲突框（OfficeSaveConflictDialogHost）也用它画。
 */
export function OfficeChoiceDialog<T extends string>({
  request,
  onChoose,
}: {
  request: OfficeChoiceRequest<T>;
  onChoose: (id: T) => void;
}) {
  const cancel = () => onChoose(request.cancelId);
  const focusId = request.options.find((option) => option.tone === OFFICE_CHOICE_TONE.CANCEL)?.id;
  const closeLabel =
    request.options.find((option) => option.id === request.cancelId)?.label ?? request.title;
  return (
    <AppModal variant="compact" onClose={cancel}>
      <AppModalHeader
        title={request.title}
        icon={<AlertTriangle size={16} className="text-warning" />}
        closeLabel={closeLabel}
      />
      <AppModalBody>
        <p className="break-all text-body text-fg-secondary">{request.message}</p>
      </AppModalBody>
      <AppModalFooter>
        {request.options.map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => onChoose(option.id)}
            autoFocus={option.id === focusId}
            className={TONE_CLASS[option.tone]}
          >
            {option.label}
          </button>
        ))}
      </AppModalFooter>
    </AppModal>
  );
}

/** `askOfficeChoice` 的弹窗；主窗口只挂一份（MainWindowDialogHosts）。 */
export function OfficeChoiceDialogHost() {
  const pending = useOfficeChoiceStore((s) => s.pending);
  const choose = useOfficeChoiceStore((s) => s.choose);
  if (!pending) return null;
  return <OfficeChoiceDialog request={pending.request} onChoose={choose} />;
}
