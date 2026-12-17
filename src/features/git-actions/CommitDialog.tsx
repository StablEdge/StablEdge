/**
 * 提交弹窗（§4.3–§4.5）：勾选文件、写提交信息或「✨ AI 起草」、提交 / 提交并推送。
 *
 * - 完成合并模式：文件只读，提交信息留空时用默认合并信息；仍有冲突时按钮置灰。
 * - 推送失败保留提交，弹窗里给出原因、「重试推送」，可交给 Agent 的失败另给「让 Agent 处理」。
 */
import { useState } from "react";
import { Loader2, Sparkles } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { useChatStore } from "../../stores/chatStore";
import { useGitStore } from "../../stores/gitStore";
import { resolveThreadModelKey, useModelStore } from "../../stores/modelStore";
import { ERROR_CODE } from "../../platform/errorCodes";
import { AssistMenu } from "./AssistMenu";
import { CommitFileList } from "./CommitFileList";
import { type AssistTarget, handCommitToAgent, handToAgent, scenarioForCode } from "./gitAssist";
import { errorNotice, rootKey } from "./gitActionsNotice";
import { useGitActionsStore } from "./gitActionsStore";
import { checkedPaths, useGitPublishStore } from "./gitPublishStore";
import { PushResultList } from "./PushResultList";

const BTN = "rounded-lg px-3 py-1.5 text-body transition-colors disabled:opacity-50";
const BTN_GHOST = `${BTN} text-fg-muted hover:bg-surface-hover hover:text-fg`;
const BTN_PRIMARY = `${BTN} bg-brand font-medium text-on-accent hover:bg-brand-hover`;

export function CommitDialog() {
  const dialog = useGitPublishStore((s) => s.dialog);
  if (!dialog) return null;
  return <CommitForm key={dialog.root} root={dialog.root} merge={dialog.mode === "merge"} />;
}

function CommitForm({ root, merge }: { root: string; merge: boolean }) {
  const { t } = useTranslation("workspace");
  const store = useGitPublishStore.getState;
  const snapshot = useGitStore((s) => s.snapshotForPath(root));
  const draft = useGitPublishStore((s) => s.drafts[rootKey(root)]);
  const busy = useGitPublishStore((s) => s.busyByRoot[rootKey(root)]);
  const ownResult = useGitPublishStore((s) => s.resultRoot === rootKey(root));
  const error = useGitPublishStore((s) => (ownResult ? s.error : null));
  const pushResult = useGitPublishStore((s) => (ownResult ? s.pushResult : null));
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const modelKey = useModelStore((s) => resolveThreadModelKey(s, activeThreadId));
  const [assistError, setAssistError] = useState<string | null>(null);

  const changes = snapshot?.changes ?? [];
  const conflicts = snapshot?.conflicts ?? [];
  const paths = merge ? [] : checkedPaths(draft, changes);
  const message = draft?.message ?? "";
  const canCommit =
    !busy &&
    !error?.committed &&
    (merge ? conflicts.length === 0 : paths.length > 0 && message.trim().length > 0);
  const scenario = scenarioForCode(error?.code ?? null);

  const handOff = (run: () => Promise<void>) => {
    setAssistError(null);
    run()
      .then(() => store().closeCommit())
      .catch((e: unknown) => setAssistError(t(errorNotice(e).key)));
  };
  const assist = (target: AssistTarget) => {
    if (!scenario) return;
    handOff(() =>
      handToAgent(
        root,
        { scenario, detail: error?.notice.detail ?? null, files: paths, extra: [] },
        target,
      ),
    );
  };
  const assistCommit = (target: AssistTarget) =>
    handOff(() => handCommitToAgent(root, paths, message, target));

  return (
    <AppModal variant="form" onClose={() => store().closeCommit()}>
      <AppModalHeader
        title={t(merge ? "gitActions.commit.mergeTitle" : "gitActions.commit.title", {
          branch: snapshot?.branch ?? snapshot?.headShort ?? "",
        })}
        description={merge ? t("gitActions.commit.mergeDescription") : undefined}
      />
      <AppModalBody className="flex min-h-0 flex-col gap-3">
        {merge && conflicts.length > 0 ? (
          <InlineAlert tone="warning">
            {t("gitActions.commit.conflictsLeft", { count: conflicts.length })}
          </InlineAlert>
        ) : null}
        <CommitFileList
          root={root}
          changes={changes}
          draft={draft}
          readOnly={merge}
          onOpenFile={() => store().closeCommit()}
        />
        <div className="space-y-1">
          <textarea
            data-testid="git-commit-message"
            value={message}
            rows={4}
            placeholder={t(
              merge ? "gitActions.commit.mergePlaceholder" : "gitActions.commit.placeholder",
            )}
            onChange={(e) => store().setMessage(root, e.target.value)}
            className="w-full resize-y rounded-lg border border-line bg-surface px-2 py-1.5 text-body text-fg outline-none focus:border-brand-500"
          />
          {merge ? null : (
            <div className="flex items-center justify-end gap-2 text-caption text-fg-subtle">
              {modelKey ? (
                <span className="truncate" title={modelKey}>
                  {t("gitActions.commit.model", { model: modelKey })}
                </span>
              ) : null}
              <button
                type="button"
                data-testid="git-commit-suggest"
                disabled={!!busy || paths.length === 0}
                onClick={() => void store().suggest(root, paths)}
                className="flex items-center gap-1 rounded px-2 py-0.5 text-fg-muted enabled:hover:bg-surface-hover enabled:hover:text-fg disabled:opacity-50"
              >
                {busy === "suggest" ? (
                  <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles size={12} aria-hidden="true" />
                )}
                {t("gitActions.commit.suggest")}
              </button>
            </div>
          )}
        </div>
        {error ? (
          <InlineAlert tone="danger">
            <span className="block">
              {error.committed
                ? t("gitActions.notice.committedPushFailed")
                : t(error.notice.key, error.notice.params)}
            </span>
            {error.notice.detail ? (
              <span className="mt-1 block whitespace-pre-wrap break-all font-mono text-caption">
                {error.notice.detail}
              </span>
            ) : null}
          </InlineAlert>
        ) : null}
        {assistError ? <InlineAlert tone="danger">{assistError}</InlineAlert> : null}
        {pushResult && pushResult.results.length > 1 ? (
          <PushResultList result={pushResult} />
        ) : null}
      </AppModalBody>
      <AppModalFooter>
        {scenario ? (
          <AssistMenu onPick={assist} disabled={!!busy} />
        ) : merge ? null : (
          <AssistMenu
            testId="git-commit-assist"
            labelKey="gitActions.assist.commitButton"
            onPick={assistCommit}
            disabled={!!busy || !!error?.committed || paths.length === 0}
          />
        )}
        {error?.code === ERROR_CODE.GIT_OPS_BEHIND_UPSTREAM ? (
          <button
            type="button"
            className={BTN_GHOST}
            onClick={() => {
              store().closeCommit();
              void useGitActionsStore.getState().pull(root, "ff_only");
            }}
          >
            {t("gitActions.commit.pullFirst")}
          </button>
        ) : null}
        <span className="flex-1" />
        <button
          type="button"
          className={BTN_GHOST}
          data-testid="git-commit-cancel"
          onClick={() => {
            if (busy === "commit" || busy === "push") void store().cancel(root);
            else store().closeCommit();
          }}
        >
          {t(busy === "commit" || busy === "push" ? "gitActions.commit.stop" : "gitActions.cancel")}
        </button>
        {error?.committed ? (
          <button
            type="button"
            className={BTN_PRIMARY}
            data-testid="git-push-retry"
            disabled={!!busy}
            onClick={() => void store().push(root)}
          >
            {t("gitActions.commit.retryPush")}
          </button>
        ) : (
          <>
            <button
              type="button"
              className={snapshot?.hasRemote ? BTN_GHOST : BTN_PRIMARY}
              data-testid="git-commit-submit"
              disabled={!canCommit}
              onClick={() => void store().commit(root, paths, false)}
            >
              {busy === "commit" ? (
                <Loader2 size={12} className="mr-1 inline animate-spin" />
              ) : null}
              {t(merge ? "gitActions.commit.finishMerge" : "gitActions.commit.submit")}
            </button>
            {snapshot?.hasRemote ? (
              <button
                type="button"
                className={BTN_PRIMARY}
                data-testid="git-commit-push"
                disabled={!canCommit}
                onClick={() => void store().commit(root, paths, true)}
              >
                {busy === "push" ? (
                  <Loader2 size={12} className="mr-1 inline animate-spin" />
                ) : null}
                {t("gitActions.commit.submitAndPush")}
              </button>
            ) : null}
          </>
        )}
      </AppModalFooter>
    </AppModal>
  );
}
