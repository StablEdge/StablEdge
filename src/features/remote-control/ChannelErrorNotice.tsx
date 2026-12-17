/**
 * 渠道出错时的提示条：一句人话 + 「复制详情」（原始码与宿主原文写进剪贴板）。
 *
 * 远端控制一级页、添加向导、设置 › 接入共用这一个组件；`action` 留给调用方放「立即重试」这类按钮。
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "../../shared/ui/icons";
import { InlineAlert, type InlineAlertTone } from "../../shared/ui/InlineAlert";
import { logger } from "../../platform/log";
import { channelErrorHuman, channelFailureDetail, type ChannelFailure } from "./channelErrorHuman";

export function ChannelErrorNotice({
  failure,
  tone = "danger",
  action,
  className,
}: {
  failure: ChannelFailure;
  tone?: InlineAlertTone;
  action?: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation("kb");
  const [copied, setCopied] = useState(false);
  const detail = channelFailureDetail(failure);

  const copy = () => {
    navigator.clipboard
      .writeText(detail)
      .then(() => setCopied(true))
      .catch((error: unknown) => {
        logger.warn("[remote-control] copy error detail failed", error);
        setCopied(false);
      });
  };

  return (
    <InlineAlert
      tone={tone}
      role="alert"
      className={className}
      actions={
        <>
          {action}
          {detail && (
            <button
              type="button"
              onClick={copy}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-caption text-fg-secondary transition-colors hover:bg-surface-hover"
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {t(copied ? "channel.errorHuman.copied" : "channel.errorHuman.copyDetail")}
            </button>
          )}
        </>
      }
    >
      {channelErrorHuman(failure.code, t)}
    </InlineAlert>
  );
}
