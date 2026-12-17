import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronUp, Quote, Send } from "../../../shared/ui/icons";
import { DropdownShell } from "../../../shared/ui/overlay";
import { Switch } from "../../../shared/ui/Switch";
import { insertIntoComposer } from "../../chat/composerInsert";
import { useComposerTargets } from "../../chat/composerTargets";
import { sendToThread } from "../../chat/sendToThread";
import { isAwaitingReply, type MarkdownAnnotation } from "./annotationFormat";
import { serializeAnnotationMarker, type AnnotationReference } from "./annotationReference";
import {
  SEND_MODES,
  SEND_SCOPES,
  useAnnotationSendStore,
  type AnnotationSendMode,
  type AnnotationSendScope,
} from "./annotationSendStore";
import { SEND_FEEDBACK_MS } from "./constants";
import { SegmentedChoice } from "../../../shared/ui/SegmentedChoice";
import {
  ANNOTATION_FAB_CLASS as FAB_CLASS,
  pickComposerTarget as pickTarget,
} from "../selection-toolbar/annotationSendParts";

export interface AnnotationSendBarProps {
  annotations: readonly MarkdownAnnotation[];
  /** 挑选模式下选中的标注 id，按选中先后。 */
  picked: readonly string[];
  onSent: () => void;
  /** 不能发送的原因（如文件有未保存修改）；为 null 时可以发。 */
  blockedReason: string | null;
  toReference: (ids: readonly string[]) => AnnotationReference | null;
}

type Feedback = "sent" | "queued" | "referenced" | "failed";

function labelKey(mode: AnnotationSendMode, scope: AnnotationSendScope, pendingOnly: boolean) {
  if (scope === "pick") return `annotations.send.${mode}.picked`;
  return `annotations.send.${mode}.${pendingOnly ? "pending" : "all"}`;
}

/**
 * 预览底部正中的「发给 AI」分体按钮：左边执行，右边 ▴ 上拉设置（发送方式 / 范围 / 目标对话）。
 * 发出去的是 `<annotations:{...}>` 引用，只带路径和行号，Agent 自己按行号读文件。
 */
export function AnnotationSendBar({
  annotations,
  picked,
  onSent,
  blockedReason,
  toReference,
}: AnnotationSendBarProps) {
  const { t } = useTranslation("editor");
  const { mode, scope, pendingOnly, setMode, setScope, setPendingOnly } = useAnnotationSendStore();
  const targets = useComposerTargets();
  const [chosenThread, setChosenThread] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    },
    [],
  );

  const target = pickTarget(targets, chosenThread);
  const ids =
    scope === "pick"
      ? picked
      : annotations.filter((item) => !pendingOnly || isAwaitingReply(item)).map((item) => item.id);
  const reason = !target
    ? t("annotations.send.noTarget")
    : (blockedReason ?? (ids.length === 0 ? t(`annotations.send.empty.${scope}`) : null));

  const flash = (next: Feedback) => {
    setFeedback(next);
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = window.setTimeout(() => setFeedback(null), SEND_FEEDBACK_MS);
  };
  const run = () => {
    if (!target || reason) return;
    const ref = toReference(ids);
    if (!ref) {
      flash("failed");
      return;
    }
    if (mode === "send") {
      flash(sendToThread(target.threadId, serializeAnnotationMarker(ref)));
    } else {
      flash(
        insertIntoComposer(target.threadId, [{ kind: "annotationRef", ref }])
          ? "referenced"
          : "failed",
      );
    }
    onSent();
  };

  const label = feedback
    ? t(`annotations.send.feedback.${feedback}`)
    : t(labelKey(mode, scope, pendingOnly), { count: ids.length });
  const Icon = mode === "send" ? Send : Quote;

  return (
    // 平时半透明，免得挡住正文；悬停、键盘聚焦、设置展开或刚发送完时完全显示。
    <div
      className={`absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 overflow-hidden rounded-full shadow-lg transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100 ${
        settingsOpen || feedback ? "opacity-100" : "opacity-30"
      }`}
      data-testid="annotation-send-bar"
    >
      <button
        type="button"
        className={FAB_CLASS}
        disabled={Boolean(reason)}
        title={reason ?? undefined}
        onClick={run}
        data-testid="annotation-send"
      >
        <Icon size={15} aria-hidden="true" />
        <span>{label}</span>
        {targets.length > 1 && target && !feedback && (
          <span className="text-micro opacity-80">
            {t("annotations.send.toPane", { pane: target.pane })}
          </span>
        )}
      </button>
      <DropdownShell
        open={settingsOpen}
        role="dialog"
        onOpenChange={setSettingsOpen}
        placement="top"
        className="w-[30rem] rounded-xl border border-line bg-surface p-3 text-caption shadow-lg"
        floatingProps={{ "data-testid": "annotation-send-settings" }}
        trigger={({ ref, getReferenceProps }) => (
          <button
            ref={ref}
            type="button"
            {...getReferenceProps()}
            aria-label={t("annotations.send.settings")}
            title={t("annotations.send.settings")}
            className={`${FAB_CLASS} border-l border-brand-600 !px-2.5`}
          >
            <ChevronUp
              size={14}
              aria-hidden="true"
              className={`transition-transform ${settingsOpen ? "rotate-180" : ""}`}
            />
          </button>
        )}
      >
        <div className="flex flex-col divide-y divide-line">
          <SettingRow
            label={t("annotations.send.modeLabel")}
            hint={t(`annotations.send.modeHint.${mode}`)}
          >
            <SegmentedChoice
              value={mode}
              options={SEND_MODES.map((value) => ({
                value,
                label: t(`annotations.send.mode.${value}`),
              }))}
              onChange={setMode}
            />
          </SettingRow>
          <SettingRow
            label={t("annotations.send.scopeLabel")}
            hint={
              scope === "all" ? (
                <label className="flex items-center gap-2">
                  <Switch
                    size="sm"
                    checked={pendingOnly}
                    onChange={setPendingOnly}
                    ariaLabel={t("annotations.send.pendingOnly")}
                  />
                  {t("annotations.send.pendingOnly")}
                </label>
              ) : (
                t("annotations.send.pickHint")
              )
            }
          >
            <SegmentedChoice
              value={scope}
              options={SEND_SCOPES.map((value) => ({
                value,
                label: t(`annotations.send.scope.${value}`),
              }))}
              onChange={setScope}
            />
          </SettingRow>
          {targets.length > 1 && target && (
            <SettingRow
              label={t("annotations.send.targetLabel")}
              hint={t("annotations.send.targetHint")}
            >
              <SegmentedChoice
                value={target.threadId}
                options={targets.map((item) => ({
                  value: item.threadId,
                  label: t("annotations.send.paneOption", { pane: item.pane, title: item.title }),
                }))}
                onChange={setChosenThread}
              />
            </SettingRow>
          )}
        </div>
      </DropdownShell>
    </div>
  );
}

interface SettingRowProps {
  label: string;
  hint: ReactNode;
  children: ReactNode;
}

function SettingRow(props: SettingRowProps) {
  return (
    <div className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
      <span className="w-16 shrink-0 text-fg-subtle">{props.label}</span>
      <div className="min-w-0">{props.children}</div>
      <span className="ml-auto shrink-0 text-micro text-fg-subtle">{props.hint}</span>
    </div>
  );
}
