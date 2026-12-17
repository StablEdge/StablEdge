import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueCreateInput, IssueType, Tier } from "../../generated/commands";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { FIELD_SELECT_CLASS, FIELD_TEXT_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { Switch } from "../../shared/ui/Switch";
import { useChatStore } from "../../stores/chatStore";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../settings/ui/settingsStyles";
import { AssigneePanel } from "./assignee/AssigneePanel";
import { activeWorkspaceOf, newThreadTarget } from "./assignee/assigneePanelLogic";
import { ReviewerPopover } from "./assignee/ReviewerPopover";
import { DueDatePopover } from "./assignee/DueDatePopover";
import { assigneeIncomplete, pickedAssigneeKind, type AssigneeValue } from "./assigneeValue";
import { ColleagueCreateNotices, type KeptIssue } from "./colleague/ColleagueCreateNotices";
import { PICKED_ASSIGNEE_KIND } from "./colleague/constants";
import {
  createThenDispatch,
  dispatchToColleague,
  outboundLinksError,
} from "./colleague/createDispatch";
import {
  DEFAULT_ASSIGNEE_CHOICE,
  DEFAULT_PRIORITY,
  DEFAULT_REVIEWER,
  ISSUE_I18N_NS,
} from "./constants";
import { alreadyConvertedIssueId, type IssueDraft } from "./issueDraft";
import { priorityLabelKey } from "./issuePriority";
import { IssueLinkItem } from "./IssueLinkItem";
import { issueErrorDetail, issueErrorKey, offeredTiers } from "./issueLogic";
import { useIssuesStore } from "./issuesStore";
import { IssueTypeSelect } from "./IssueTypeSelect";
import { ISSUE_TYPE_LABEL_KEY } from "./list/columnConstants";
import { SyncRouteField } from "./sync/SyncRouteField";
import type { IssueSyncRoute } from "./sync/syncRouteLogic";

const LABEL_CLASS = "block space-y-1 text-caption text-fg-secondary";
const ROW_CLASS = "flex items-center gap-2";
const CHIP_ROW_CLASS = "flex flex-wrap items-center gap-1.5";
const TITLE_FIELD_CLASS = "space-y-1";
const HINT_CLASS = "text-caption text-fg-muted";
/** 标题为空时的提示 id；「创建并派发」按钮用它做 aria-describedby。 */
const TITLE_REQUIRED_HINT_ID = "issue-create-title-required";

export interface IssueCreateDialogProps {
  onClose: () => void;
  onCreated: (id: string) => void;
  /** 选中文字 / 系统提醒转来的预填；来源与关联随提交一起带上。 */
  initial?: IssueDraft | null;
  /** 这条提醒已经转过时，跳到已有任务。 */
  onOpenExisting?: (id: string) => void;
}

/** 新建并派发任务：负责人、验收人与授权档位在这里一次定下，签发后不可改。 */
export function IssueCreateDialog({
  onClose,
  onCreated,
  initial = null,
  onOpenExisting,
}: IssueCreateDialogProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const policy = useIssuesStore((state) => state.policy);
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [acceptance, setAcceptance] = useState("");
  const [priority, setPriority] = useState(DEFAULT_PRIORITY);
  const [issueType, setIssueType] = useState<IssueType | null>(null);
  const [dueAt, setDueAt] = useState<number | null>(null);
  const links = initial?.links ?? [];
  const [picked, setPicked] = useState<AssigneeValue>({
    assignee: DEFAULT_ASSIGNEE_CHOICE,
    assigneeThread: "",
    reviewer: DEFAULT_REVIEWER,
    reviewerThread: "",
  });
  const [tier, setTier] = useState<Tier | null>(null);
  const [mergeOnAccept, setMergeOnAccept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** 选同事时任务已建好、派出失败：任务留在自己名下，弹窗不关，提示原因并给「打开那个任务」。 */
  const [kept, setKept] = useState<KeptIssue | null>(null);
  const [syncRoutes, setSyncRoutes] = useState<IssueSyncRoute[]>([]);

  useEffect(() => {
    useIssuesStore
      .getState()
      .loadPolicy()
      .catch((e: unknown) => setError(e));
  }, []);

  const tiers = useMemo(() => offeredTiers(policy?.dispatchTiers ?? []), [policy]);
  const chosenTier = tier ?? policy?.defaultTier ?? null;
  const priorities = useMemo(
    () => Array.from({ length: (policy?.priorityMax ?? DEFAULT_PRIORITY) + 1 }, (_, i) => i),
    [policy],
  );
  const toAgent = pickedAssigneeKind(picked) === PICKED_ASSIGNEE_KIND.agent;
  const toColleague = pickedAssigneeKind(picked) === PICKED_ASSIGNEE_KIND.colleague;
  const linkError = toColleague ? outboundLinksError(links) : null;
  const titleMissing = !title.trim();
  const existingId = alreadyConvertedIssueId(error);
  const canSubmit =
    Boolean(title.trim()) &&
    !assigneeIncomplete(picked) &&
    !busy &&
    policy &&
    !existingId &&
    !linkError &&
    !kept;

  const submit = async () => {
    const input: IssueCreateInput & { syncRoutes: IssueSyncRoute[] } = {
      title: title.trim(),
      description,
      acceptance,
      priority,
      dueAt,
      assigneeKind: toAgent ? PICKED_ASSIGNEE_KIND.agent : PICKED_ASSIGNEE_KIND.self,
      assigneeThreadId: picked.assignee === "existingThread" ? picked.assigneeThread : null,
      // 没在面板里选过工作区时沿用当前对话所在的工作区。
      workspaceUuid: newThreadTarget(picked, activeWorkspaceOf(useChatStore.getState())),
      modelKey: picked.modelKey ?? undefined,
      reviewerKind: picked.reviewer,
      reviewerThreadId: picked.reviewer === "agent" ? picked.reviewerThread : null,
      maxTier: toAgent ? chosenTier : null,
      mergeOnAccept: toAgent && mergeOnAccept,
      links,
      source: initial?.source ?? null,
      type: issueType,
      syncRoutes,
    };
    setBusy(true);
    setError(null);
    try {
      // 选同事时 input 按 self 建（toAgent 为 false），建成后再派给同事。
      const colleague = picked.colleague ?? null;
      const result = await createThenDispatch(input, colleague);
      if (result.dispatchError === null) onCreated(result.id);
      else if (colleague) setKept({ id: result.id, error: result.dispatchError, colleague, dueAt });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  /** 派出失败后的「重试」：只给已建好的那个任务再派一次，不重新建；成功按创建成功处理。 */
  const retryKept = async (colleague = kept?.colleague) => {
    if (!kept || !colleague) return;
    setBusy(true);
    const dispatchError = await dispatchToColleague(kept.id, colleague, kept.dueAt);
    setBusy(false);
    if (dispatchError === null) {
      setKept(null);
      onCreated(kept.id);
    } else setKept({ ...kept, colleague, error: dispatchError });
  };

  return (
    <AppModal onClose={onClose} variant="form">
      <AppModalHeader
        title={t("issues.create.title")}
        description={t("issues.create.description")}
        closeLabel={t("issues.action.cancel")}
      />
      <AppModalBody className="space-y-3">
        {error !== null && (
          <InlineAlert tone="danger" role="alert">
            {t(issueErrorKey(error), { detail: issueErrorDetail(error) })}
            {existingId && onOpenExisting && (
              <button
                type="button"
                onClick={() => onOpenExisting(existingId)}
                className={`ml-2 ${SETTINGS_INLINE_ACTION_BUTTON_CLASS}`}
              >
                {t("issues.create.openExisting")}
              </button>
            )}
          </InlineAlert>
        )}
        <div className={TITLE_FIELD_CLASS}>
          <label className={LABEL_CLASS}>
            <span>{t("issues.field.title")}</span>
            <input
              className={FIELD_TEXT_INPUT_CLASS}
              value={title}
              maxLength={policy?.titleMaxChars}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          {/* 按钮另有「正在提交 / 缺对话」等禁用原因，这里只解释「标题为空」这一种。 */}
          {titleMissing && (
            <p
              id={TITLE_REQUIRED_HINT_ID}
              className={HINT_CLASS}
              data-testid="issue-create-title-hint"
            >
              {t("issues.create.titleRequired")}
            </p>
          )}
        </div>
        <label className={LABEL_CLASS}>
          <span>{t("issues.field.description")}</span>
          <textarea
            className={FIELD_TEXT_INPUT_CLASS}
            rows={4}
            value={description}
            maxLength={policy?.descriptionMaxChars}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <label className={LABEL_CLASS}>
          <span>{t("issues.field.acceptance")}</span>
          <textarea
            className={FIELD_TEXT_INPUT_CLASS}
            rows={2}
            value={acceptance}
            maxLength={policy?.acceptanceMaxChars}
            onChange={(event) => setAcceptance(event.target.value)}
          />
        </label>
        <div className={ROW_CLASS}>
          <span className="text-caption text-fg-secondary">{t("issues.field.priority")}</span>
          <select
            className={FIELD_SELECT_CLASS}
            value={priority}
            onChange={(event) => setPriority(Number(event.target.value))}
          >
            {priorities.map((value) => (
              <option key={value} value={value}>
                {t(priorityLabelKey(value))}
              </option>
            ))}
          </select>
          <span className="text-caption text-fg-secondary">{t(ISSUE_TYPE_LABEL_KEY)}</span>
          <IssueTypeSelect value={issueType} onChange={setIssueType} />
        </div>
        <div className={CHIP_ROW_CLASS} data-testid="issue-create-chips">
          <AssigneePanel value={picked} onConfirm={setPicked} />
          <ReviewerPopover value={picked} onChange={setPicked} />
          <DueDatePopover value={dueAt} onChange={setDueAt} />
        </div>
        <SyncRouteField onChange={setSyncRoutes} testId="issue-create-sync-route" />
        {links.length > 0 && (
          <div className="space-y-1" data-testid="issue-create-links">
            <span className="text-caption text-fg-secondary">{t("issues.detail.links")}</span>
            <ul className="space-y-0.5 text-caption text-fg-secondary">
              {links.map((link) => (
                <IssueLinkItem key={`${link.kind}:${link.value}`} link={link} />
              ))}
            </ul>
          </div>
        )}
        <ColleagueCreateNotices
          kept={kept}
          toColleague={toColleague}
          linkError={linkError}
          onOpenKept={onOpenExisting ?? onCreated}
          onRetryKept={() => void retryKept()}
          onReassignKept={(colleague) => void retryKept(colleague)}
          retrying={busy}
        />
        {toAgent && (
          <>
            <div className={ROW_CLASS}>
              <span className="text-caption text-fg-secondary">{t("issues.field.tier")}</span>
              <select
                className={FIELD_SELECT_CLASS}
                value={chosenTier ?? ""}
                onChange={(event) => setTier(event.target.value as Tier)}
              >
                {tiers.map((value) => (
                  <option key={value} value={value}>
                    {t(`issues.tier.${value}`)}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-micro text-fg-subtle">{t("issues.create.tierHint")}</p>
            <div className={ROW_CLASS}>
              <Switch
                checked={mergeOnAccept}
                onChange={setMergeOnAccept}
                ariaLabel={t("issues.field.mergeOnAccept")}
                size="sm"
              />
              <span className="text-caption text-fg-secondary">
                {t("issues.field.mergeOnAccept")}
              </span>
            </div>
          </>
        )}
      </AppModalBody>
      <AppModalFooter>
        <button type="button" onClick={onClose} className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}>
          {t("issues.action.cancel")}
        </button>
        <button
          type="button"
          disabled={!canSubmit}
          onClick={() => void submit()}
          aria-describedby={titleMissing ? TITLE_REQUIRED_HINT_ID : undefined}
          className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
        >
          {t("issues.create.submit")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
