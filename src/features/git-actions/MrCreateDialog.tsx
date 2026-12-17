/**
 * 创建合并请求（§4.10.3）：目标分支留空时由宿主取平台默认分支；标题默认取分支名；
 * 描述可「✨ AI 起草」（内容是分支相对目标分支的提交列表与改动摘要，模型规则同提交信息）；可选草稿。
 * 只支持同仓库分支。创建成功后用系统浏览器打开。
 */
import { useState } from "react";
import { Loader2, Sparkles } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { getLocale } from "../../i18n";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { FIELD_TEXT_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { useChatStore } from "../../stores/chatStore";
import { resolveThreadModelKey, useModelStore } from "../../stores/modelStore";
import { errorNotice, type GitNotice } from "./gitActionsNotice";
import { useForgeStore } from "./forgeStore";

const BTN = "rounded-lg px-3 py-1.5 text-body transition-colors disabled:opacity-50";

export function MrCreateDialog() {
  const dialog = useForgeStore((s) => s.mrDialog);
  if (!dialog) return null;
  return (
    <MrForm key={`${dialog.root}|${dialog.source}`} root={dialog.root} source={dialog.source} />
  );
}

function MrForm({ root, source }: { root: string; source: string }) {
  const { t } = useTranslation("workspace");
  const busy = useForgeStore((s) => s.mrBusy);
  const storeError = useForgeStore((s) => s.mrError);
  const [target, setTarget] = useState("");
  const [title, setTitle] = useState(source);
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [suggestError, setSuggestError] = useState<GitNotice | null>(null);
  const error = storeError ?? suggestError;
  const close = () => useForgeStore.getState().closeMrDialog();

  const suggest = async () => {
    setDrafting(true);
    setSuggestError(null);
    const before = body;
    try {
      const threadId = useChatStore.getState().activeThreadId;
      const result = await invokeCmd(CMD.GIT_COMMIT_MESSAGE_SUGGEST, {
        root,
        request: {
          kind: "merge_request",
          paths: [],
          target: target.trim() || null,
          modelKey: resolveThreadModelKey(useModelStore.getState(), threadId),
          uiLocale: getLocale(),
        },
      });
      // 起草期间用户又改了描述就不覆盖。
      setBody((current) => (current === before ? result.message : current));
    } catch (e) {
      setSuggestError(errorNotice(e));
    } finally {
      setDrafting(false);
    }
  };

  return (
    <AppModal variant="form" onClose={close}>
      <AppModalHeader title={t("gitActions.mr.title", { branch: source })} />
      <AppModalBody className="space-y-3">
        <label className="block space-y-1">
          <span className="text-caption text-fg-subtle">{t("gitActions.mr.target")}</span>
          <input
            data-testid="forge-mr-target"
            value={target}
            placeholder={t("gitActions.mr.targetPlaceholder")}
            onChange={(e) => setTarget(e.target.value)}
            className={FIELD_TEXT_INPUT_CLASS}
          />
        </label>
        <label className="block space-y-1">
          <span className="text-caption text-fg-subtle">{t("gitActions.mr.titleLabel")}</span>
          <input
            data-testid="forge-mr-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className={FIELD_TEXT_INPUT_CLASS}
          />
        </label>
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-caption text-fg-subtle">{t("gitActions.mr.body")}</span>
            <button
              type="button"
              data-testid="forge-mr-suggest"
              disabled={drafting || busy}
              onClick={() => void suggest()}
              className="flex items-center gap-1 rounded px-2 py-0.5 text-caption text-fg-muted enabled:hover:bg-surface-hover enabled:hover:text-fg disabled:opacity-50"
            >
              {drafting ? (
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles size={12} aria-hidden="true" />
              )}
              {t("gitActions.commit.suggest")}
            </button>
          </div>
          <textarea
            data-testid="forge-mr-body"
            value={body}
            rows={6}
            onChange={(e) => setBody(e.target.value)}
            className="w-full resize-y rounded-lg border border-line bg-surface px-2 py-1.5 text-body text-fg outline-none focus:border-brand-500"
          />
        </div>
        <label className="flex items-center gap-2 text-caption text-fg-secondary">
          <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} />
          {t("gitActions.mr.draft")}
        </label>
        {error ? (
          <InlineAlert tone="danger">
            <span title={error.detail}>{t(error.key, error.params)}</span>
          </InlineAlert>
        ) : null}
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          className={`${BTN} text-fg-muted hover:bg-surface-hover hover:text-fg`}
          onClick={close}
        >
          {t("gitActions.cancel")}
        </button>
        <button
          type="button"
          data-testid="forge-mr-submit"
          disabled={busy || drafting || !title.trim()}
          onClick={() =>
            void useForgeStore
              .getState()
              .createMergeRequest({ root, source, target, title: title.trim(), body, draft })
          }
          className={`${BTN} bg-brand font-medium text-on-accent hover:bg-brand-hover`}
        >
          {busy ? <Loader2 size={12} className="mr-1 inline animate-spin" /> : null}
          {t("gitActions.mr.submit")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
