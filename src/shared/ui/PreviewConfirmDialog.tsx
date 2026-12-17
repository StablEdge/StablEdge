import { useId, useState, type ReactNode } from "react";
import { AlertTriangle } from "./icons";
import { useYieldPluginWindowTopmost } from "../hooks/useYieldPluginWindowTopmost";
import { ModalShell } from "./ModalShell";
import {
  ACKNOWLEDGEMENT_TONE,
  acknowledgementsKey,
  normalizeAcknowledgements,
  type AcknowledgementEntry,
  type AcknowledgementTone,
  type NormalizedAcknowledgement,
} from "./previewAcknowledgement";

/** 勾选状态连同当时的确认项文案一起存；文案变了，旧的勾选一律不算。 */
interface AcknowledgedState {
  key: string;
  checked: ReadonlySet<number>;
}

const NONE_CHECKED: ReadonlySet<number> = new Set();

/** 默认的正文外框：自带限高与滚动，标题和按钮不随正文滚走。 */
const FRAMED_BODY_CLASS = "max-h-[55vh] overflow-auto rounded-xl border border-line bg-surface p-4";

const ACKNOWLEDGEMENT_BASE_CLASS =
  "mt-4 flex cursor-pointer items-start gap-2 rounded-lg p-3 text-caption text-fg";

const ACKNOWLEDGEMENT_TONE_CLASS: Record<AcknowledgementTone, string> = {
  [ACKNOWLEDGEMENT_TONE.WARNING]: "border border-warning/30 bg-warning/10",
  // 告知类不铺底色：深色下 surface-hover 太重，只靠描边与风险类区分。
  [ACKNOWLEDGEMENT_TONE.NOTICE]: "border border-line",
};

interface AcknowledgementRowProps {
  item: NormalizedAcknowledgement;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

function AcknowledgementRow({ item, checked, onCheckedChange }: AcknowledgementRowProps) {
  const id = useId();
  const textId = `${id}-text`;
  const detailId = `${id}-detail`;
  const hasDetails = item.details.length > 0;
  return (
    <label className={`${ACKNOWLEDGEMENT_BASE_CLASS} ${ACKNOWLEDGEMENT_TONE_CLASS[item.tone]}`}>
      <input
        type="checkbox"
        checked={checked}
        // 先取值：更新函数可能延后执行，那时受控复选框已被 React 还原成旧值，再读就是 false。
        onChange={(event) => onCheckedChange(event.target.checked)}
        // 说明只作描述：可访问名称仍是那一句话，调用方和测试按原文找得到。
        aria-labelledby={hasDetails ? textId : undefined}
        aria-describedby={hasDetails ? detailId : undefined}
        className="mt-0.5"
      />
      {item.tone === ACKNOWLEDGEMENT_TONE.WARNING && (
        <AlertTriangle size={16} className="shrink-0 text-warning" />
      )}
      {hasDetails ? (
        <span>
          <span id={textId}>{item.text}</span>
          <span id={detailId} className="mt-0.5 block space-y-1 text-caption text-fg-muted">
            {item.details.map((line) => (
              <span key={line} className="block">
                {line}
              </span>
            ))}
          </span>
        </span>
      ) : (
        <span>{item.text}</span>
      )}
    </label>
  );
}

export function PreviewConfirmDialog({
  title,
  description,
  children,
  cancelLabel,
  confirmLabel,
  secondaryConfirmLabel,
  acknowledgement,
  danger = false,
  confirming = false,
  confirmDisabled = false,
  framedBody = true,
  layerClassName,
  onCancel,
  onConfirm,
  onSecondaryConfirm,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  cancelLabel: string;
  confirmLabel: string;
  secondaryConfirmLabel?: string;
  /** 每一条都必须勾选后才能确认。字符串项按风险类显示。 */
  acknowledgement?: AcknowledgementEntry | AcknowledgementEntry[];
  danger?: boolean;
  confirming?: boolean;
  /** 主确认按钮不可用（如同一版本已安装）；取消仍可点。 */
  confirmDisabled?: boolean;
  /**
   * 为 false 时正文不套描边盒子，由弹窗自己的滚动区（`MODAL_BODY_CLASS`）滚动，标题和按钮
   * 仍始终可见。正文自带分组卡片的调用方（插件安装框）用它避免框里套框。
   */
  framedBody?: boolean;
  /** 从高层级全屏浮层里弹出时传更高的遮罩层级；不传用 `z-modal`。 */
  layerClassName?: string;
  onCancel: () => void;
  onConfirm: () => void;
  onSecondaryConfirm?: () => void;
}) {
  const acknowledgements = normalizeAcknowledgements(acknowledgement);
  const acknowledgementKey = acknowledgementsKey(acknowledgements);
  // 不用 effect 在文案变化时清空：挂载时那次 effect 可能晚于用户（或测试）的第一次勾选才执行，
  // 会把刚勾上的清掉。改为把 key 存进状态，渲染时 key 不符就当作一项都没勾。
  const [state, setState] = useState<AcknowledgedState>(() => ({
    key: acknowledgementKey,
    checked: NONE_CHECKED,
  }));
  const acknowledged = state.key === acknowledgementKey ? state.checked : NONE_CHECKED;
  useYieldPluginWindowTopmost();
  const blocked = acknowledged.size < acknowledgements.length;
  const setAcknowledged = (index: number, checked: boolean) =>
    setState((current) => {
      const next = new Set(current.key === acknowledgementKey ? current.checked : NONE_CHECKED);
      if (checked) next.add(index);
      else next.delete(index);
      return { key: acknowledgementKey, checked: next };
    });

  return (
    <ModalShell
      title={title}
      onClose={onCancel}
      maxWidthClass="max-w-2xl"
      layerClassName={layerClassName}
      footer={
        <>
          <button
            type="button"
            onClick={onCancel}
            disabled={confirming}
            className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          {secondaryConfirmLabel && onSecondaryConfirm && (
            <button
              type="button"
              onClick={onSecondaryConfirm}
              disabled={confirming || blocked}
              className="rounded-lg border border-line px-4 py-2 text-body font-medium text-fg transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {secondaryConfirmLabel}
            </button>
          )}
          <button
            type="button"
            onClick={onConfirm}
            disabled={confirming || blocked || confirmDisabled}
            className={`rounded-lg px-4 py-2 text-body font-medium text-on-accent transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              danger ? "bg-danger hover:opacity-90" : "bg-brand-500 hover:bg-brand-600"
            }`}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      {description && <p className="mb-4 text-body text-fg-muted">{description}</p>}
      {framedBody ? <div className={FRAMED_BODY_CLASS}>{children}</div> : children}
      {acknowledgements.map((item, index) => (
        <AcknowledgementRow
          key={item.text}
          item={item}
          checked={acknowledged.has(index)}
          onCheckedChange={(checked) => setAcknowledged(index, checked)}
        />
      ))}
    </ModalShell>
  );
}
