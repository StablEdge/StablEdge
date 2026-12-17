/**
 * 冲突面板（§4.8.2）：按 `gitStore` 最新的 `operation` / `conflicts` 重画。
 *
 * - merging：逐个「标记已解决」、中止合并（二次确认）、冲突清空后「完成合并」打开提交弹窗的完成合并模式；
 * - conflicted（恢复暂存冲突）：没有中止和完成，全部标记后提示删除那条暂存；
 * - external：只提示去终端完成或中止。
 */
import { AlertTriangle, CheckCircle2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { useGitStore } from "../../stores/gitStore";
import { openWith } from "../open-with/openWith";
import { AssistMenu } from "./AssistMenu";
import { relPath } from "./gitPaths";
import { rootKey } from "./gitActionsNotice";
import { useGitMergeStore } from "./gitMergeStore";

const BTN = "rounded-lg px-3 py-1.5 text-body transition-colors disabled:opacity-50";
const BTN_GHOST = `${BTN} text-fg-muted hover:bg-surface-hover hover:text-fg`;
const BTN_PRIMARY = `${BTN} bg-brand font-medium text-on-accent hover:bg-brand-hover`;
const BTN_DANGER = `${BTN} bg-danger font-medium text-on-danger hover:opacity-90`;
const LINK_BTN =
  "shrink-0 rounded px-1.5 py-0.5 text-caption text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-50";

export function ConflictPanel() {
  const root = useGitMergeStore((s) => s.panelRoot);
  if (!root) return null;
  return <Panel key={root} root={root} />;
}

function Panel({ root }: { root: string }) {
  const { t } = useTranslation("workspace");
  const store = useGitMergeStore.getState;
  const snapshot = useGitStore((s) => s.snapshotForPath(root));
  const busy = useGitMergeStore((s) => s.busyByRoot[rootKey(root)]);
  const error = useGitMergeStore((s) => s.error);
  const markers = useGitMergeStore((s) => s.markersPrompt);
  const abortConfirm = useGitMergeStore((s) => s.abortConfirm === root);
  const activity = useGitMergeStore((s) => s.activityRetry);
  const stash = useGitMergeStore((s) => s.stashByRoot[rootKey(root)]);

  const operation = snapshot?.operation ?? "none";
  const conflicts = snapshot?.conflicts ?? [];
  const merging = operation === "merging";
  const titleKey =
    operation === "external"
      ? "gitActions.conflict.titleExternal"
      : merging
        ? "gitActions.conflict.titleMerging"
        : "gitActions.conflict.titleConflicted";

  return (
    <AppModal variant="compact" onClose={() => store().closePanel()}>
      <AppModalHeader title={t(titleKey, { branch: snapshot?.branch ?? "" })} />
      <AppModalBody className="space-y-2">
        {operation === "external" ? (
          <InlineAlert tone="warning">
            {t("gitActions.conflict.external", {
              op: t(`gitActions.externalOp.${snapshot?.externalOp ?? "rebase"}`),
            })}
          </InlineAlert>
        ) : null}
        {conflicts.length > 0 ? (
          <ul data-testid="git-conflict-list" className="space-y-0.5">
            {conflicts.map((path) => (
              <li key={path} className="flex items-center gap-2 text-caption">
                <AlertTriangle size={12} className="shrink-0 text-warning" aria-hidden="true" />
                <button
                  type="button"
                  title={path}
                  onClick={() => {
                    store().closePanel();
                    void openWith({ path, source: "git" }, { showEditor: true });
                  }}
                  className="min-w-0 flex-1 truncate text-left text-fg-secondary hover:text-fg hover:underline"
                >
                  {relPath(root, path)}
                </button>
                <button
                  type="button"
                  data-testid="git-conflict-resolve"
                  disabled={!!busy}
                  onClick={() => void store().markResolved(root, [path])}
                  className={LINK_BTN}
                >
                  {t("gitActions.conflict.markResolved")}
                </button>
              </li>
            ))}
          </ul>
        ) : operation !== "external" ? (
          <div className="flex items-center gap-2 text-caption text-success">
            <CheckCircle2 size={12} aria-hidden="true" />
            {t(merging ? "gitActions.conflict.allResolved" : "gitActions.conflict.stashRestored")}
          </div>
        ) : null}
        {markers && markers.root === root ? (
          <InlineAlert tone="warning">
            <span className="block">
              {t("gitActions.conflict.markersLeft", {
                files: markers.paths.map((p) => relPath(root, p)).join(", "),
              })}
            </span>
            <span className="mt-1 flex gap-2">
              <button
                type="button"
                data-testid="git-conflict-force"
                className={LINK_BTN}
                onClick={() => void store().markResolved(root, markers.paths, true)}
              >
                {t("gitActions.conflict.markAnyway")}
              </button>
              <button type="button" className={LINK_BTN} onClick={() => store().dismissMarkers()}>
                {t("gitActions.cancel")}
              </button>
            </span>
          </InlineAlert>
        ) : null}
        {abortConfirm ? (
          <InlineAlert tone="danger">
            <span className="block">{t("gitActions.conflict.abortConfirm")}</span>
            <span className="mt-1 flex gap-2">
              <button
                type="button"
                data-testid="git-merge-abort-confirm"
                className={LINK_BTN}
                onClick={() => void store().abort(root)}
              >
                {t("gitActions.conflict.abort")}
              </button>
              <button type="button" className={LINK_BTN} onClick={() => store().askAbort(null)}>
                {t("gitActions.cancel")}
              </button>
            </span>
          </InlineAlert>
        ) : null}
        {activity?.kind === "abort" && activity.root === root ? (
          <InlineAlert tone="warning">
            <span className="block">{t("gitActions.activity.unknown")}</span>
            <span className="mt-1 flex gap-2">
              <button
                type="button"
                className={LINK_BTN}
                onClick={() => void store().abort(root, true)}
              >
                {t("gitActions.activity.proceed")}
              </button>
              <button type="button" className={LINK_BTN} onClick={() => store().dismissActivity()}>
                {t("gitActions.cancel")}
              </button>
            </span>
          </InlineAlert>
        ) : null}
        {error ? (
          <InlineAlert tone="danger">
            <span title={error.detail}>{t(error.key, error.params)}</span>
          </InlineAlert>
        ) : null}
      </AppModalBody>
      <AppModalFooter align="between">
        {conflicts.length > 0 ? (
          <AssistMenu
            testId="git-conflict-assist"
            disabled={!!busy}
            onPick={(target) => void store().assist(root, target)}
          />
        ) : (
          <span />
        )}
        <span className="flex gap-2">
          {merging ? (
            <button
              type="button"
              className={BTN_DANGER}
              data-testid="git-merge-abort"
              disabled={!!busy}
              onClick={() => store().askAbort(root)}
            >
              {t("gitActions.conflict.abort")}
            </button>
          ) : null}
          {merging ? (
            <button
              type="button"
              className={BTN_PRIMARY}
              data-testid="git-merge-finish"
              disabled={!!busy || conflicts.length > 0}
              onClick={() => store().finishMerge(root)}
            >
              {t("gitActions.conflict.finish")}
            </button>
          ) : operation === "none" && stash ? (
            <button
              type="button"
              className={BTN_PRIMARY}
              data-testid="git-stash-drop"
              disabled={!!busy}
              onClick={() => void store().dropStash(root)}
            >
              {t("gitActions.conflict.dropStash")}
            </button>
          ) : (
            <button type="button" className={BTN_GHOST} onClick={() => store().closePanel()}>
              {t("gitActions.conflict.close")}
            </button>
          )}
        </span>
      </AppModalFooter>
    </AppModal>
  );
}
