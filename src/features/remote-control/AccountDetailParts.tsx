import type { ReactNode } from "react";
import type { ConnectorAccountConfig } from "../../generated/commands";
import type { AccountHealth } from "./accountHealth";
import type { ChannelEntry } from "./channelCatalog";
import { RC_BOX_CLASS, RC_BOX_TITLE_CLASS } from "./remoteControlStyles";

/** 详情页签共用的入参：改配置一律走 `patch`（成功后弹窗底部闪「已保存」）。 */
export interface DetailTabProps {
  account: ConnectorAccountConfig;
  entry: ChannelEntry | undefined;
  health: AccountHealth;
  busy: boolean;
  patch: (patch: Partial<ConnectorAccountConfig>) => Promise<boolean>;
}

/** 详情里的一组设置：雾块 + 小标题，标题右端可放一句状态或按钮。 */
export function DetailBox({
  title,
  aside,
  children,
}: {
  title?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={RC_BOX_CLASS}>
      {(title || aside) && (
        <h4 className={RC_BOX_TITLE_CLASS}>
          {title}
          {aside && <span className="ml-auto font-normal text-fg-muted">{aside}</span>}
        </h4>
      )}
      {children}
    </section>
  );
}

/**
 * 雾块内容上方的一行状态说明（原顶部横幅里的那句，挪到能修复它的区块里）：问题红字，其余灰字。
 * 只是一句话，修复入口就是这个区块里本来就有的控件。
 */
export function DetailNotice({
  tone = "danger",
  children,
}: {
  tone?: "danger" | "muted";
  children: ReactNode;
}) {
  return (
    <p
      data-testid="detail-notice"
      className={`mb-2.5 text-caption ${tone === "danger" ? "text-danger" : "text-fg-muted"}`}
    >
      {children}
    </p>
  );
}

/** 一行「标题 + 说明」+ 右侧控件。 */
export function DetailRow({
  title,
  hint,
  children,
}: {
  title: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium text-fg">{title}</p>
        {hint && <p className="text-caption text-fg-muted">{hint}</p>}
      </div>
      {children}
    </div>
  );
}
