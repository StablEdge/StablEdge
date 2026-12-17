import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ModelCascader } from "../../components/Chat/ModelCascader";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { isAutoModelKey } from "../../stores/modelCatalog";
import { useModelStore } from "../../stores/modelStore";
import { rememberedModelName } from "../../stores/modelNameMemoryStore";
import { threadIdOfNoticeKey, useThreadDelistedNoticeStore } from "./threadDelistedNotice";

/**
 * 输入框上方一句：这个对话原来用的模型已下架。
 *
 * - 已按回退顺序自动改用别的模型（`to` 非空）：说明改用了哪个；
 * - 没有可接替的模型（`to` 为空）：请用户换一个，并就地给一个「选择模型」选择器。
 *
 * `noticeKey` 是 thread id，草稿对话用 `NEW_THREAD_DRAFT_KEY`（见 `delistedNoticeKey`）。
 * 提示持久化，直到用户点关闭或重新选了模型才消失。
 */
export function DelistedThreadModelNotice({
  noticeKey,
  dismissButton,
}: {
  noticeKey: string;
  dismissButton: (onClick: () => void) => ReactNode;
}) {
  const { t } = useTranslation("chat");
  const fallback = useThreadDelistedNoticeStore((s) => s.byThread[noticeKey]);
  const dismiss = useThreadDelistedNoticeStore((s) => s.dismiss);
  const models = useModelStore((s) => s.models);
  const setThreadModel = useModelStore((s) => s.setThreadModel);
  if (!fallback) return null;
  const toName = models.find((model) => model.key === fallback.to)?.displayName;
  const fromName = rememberedModelName(fallback.from) || fallback.from;
  const pick = (key: string) => {
    if (!key || isAutoModelKey(key)) return;
    dismiss(noticeKey);
    setThreadModel(threadIdOfNoticeKey(noticeKey), key);
  };
  const noFallback = !fallback.to;
  return (
    <InlineAlert
      tone="infoSoft"
      role="status"
      data-testid="thread-model-delisted"
      className="w-full text-body"
      actions={
        <>
          {noFallback && models.length > 0 && (
            <div className="w-48 shrink-0" data-testid="thread-model-delisted-picker">
              <ModelCascader
                models={models}
                selectedKey=""
                placement="up"
                triggerVariant="field"
                onSelectModel={pick}
              />
            </div>
          )}
          {dismissButton(() => dismiss(noticeKey))}
        </>
      }
    >
      {noFallback
        ? t("model.delisted.threadNoticeNoFallback", { from: fromName })
        : t("model.delisted.threadNotice", { from: fromName, to: toName || fallback.to })}
    </InlineAlert>
  );
}
