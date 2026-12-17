import { Fragment, type ReactNode } from "react";
import { SkillCatalogCard } from "../../components/Skills/SkillCatalogCard";
import { CATALOG_ICON_BOX_CLASS } from "../../components/Skills/catalogCardStyles";
import { StatusTag, type StatusTagTone } from "../../shared/ui/StatusTag";
import type { ConnectionDotState } from "./accountTone";
import { IconWithDot } from "./ConnectionDot";
import { RC_CARD_META_CLASS, RC_META_SEP_CLASS, RC_QUIET_TAG_CLASS } from "./remoteControlStyles";

/**
 * 远端控制页卡片的共用外壳：直接套能力页的 `SkillCatalogCard`（技能 / 插件卡同一个组件），
 * 外框、圆角、底色、悬停、标题字号、徽标位置、底部操作区都与能力卡一致。
 *
 * 结构对应：左侧图标块（角上一颗连接点）= leading；标题 + 副标题；右上状态标签 + 「⋯」
 * = badge；一行「·」分隔的纯文字信息 = meta；底部一句话加一个按钮 = footer。
 * 状态只靠连接点表达，状态标签里不再另画圆点（unslop 稿 11-07）。
 * 停用 / 暂停时上半变淡，底部操作区保持清楚（那里正是「启用」）。
 */
export interface CardStatus {
  tone: StatusTagTone;
  label: string;
  /** 安静的纯文字（如「Beta」）：muted 色，不带底色。 */
  plain?: boolean;
}

/** 状态标签里不画圆点：连接点已经说了状态，这里只留文字。 */
const TAG_NO_DOT_CLASS = "[&>span:first-child]:hidden";

export function RemoteControlCardShell({
  title,
  subtitle,
  icon,
  dot = null,
  status,
  menu,
  meta,
  fix,
  dim = false,
  onClick,
}: {
  title: string;
  subtitle?: ReactNode;
  icon: ReactNode;
  /** 图标角上的连接点；`null` = 不画（已暂停、手机没在线等）。 */
  dot?: { state: ConnectionDotState; label?: string } | null;
  status?: CardStatus | null;
  /** 状态标签右侧的「⋯」菜单。 */
  menu?: ReactNode;
  /** 信息行的各段：之间自动插「·」。 */
  meta?: ReactNode[];
  /** 底部操作区：一句话 + 一个按钮；没有要说的就不给。 */
  fix?: ReactNode;
  dim?: boolean;
  onClick: () => void;
}) {
  const parts = (meta ?? []).filter(Boolean);
  const badge =
    status || menu ? (
      <div className="flex items-center gap-1.5">
        {status &&
          (status.plain ? (
            <span className={RC_QUIET_TAG_CLASS}>{status.label}</span>
          ) : (
            <StatusTag tone={status.tone} className={TAG_NO_DOT_CLASS}>
              {status.label}
            </StatusTag>
          ))}
        {menu}
      </div>
    ) : undefined;
  return (
    <SkillCatalogCard
      title={title}
      subtitle={subtitle}
      leading={
        <IconWithDot state={dot?.state ?? null} label={dot?.label}>
          <span className={CATALOG_ICON_BOX_CLASS} data-testid="rc-card-icon">
            {icon}
          </span>
        </IconWithDot>
      }
      badge={badge}
      meta={
        parts.length > 0 ? (
          <div className={RC_CARD_META_CLASS} data-testid="rc-card-meta">
            {parts.map((part, index) => (
              <Fragment key={index}>
                {index > 0 && (
                  <span aria-hidden className={RC_META_SEP_CLASS}>
                    ·
                  </span>
                )}
                {part}
              </Fragment>
            ))}
          </div>
        ) : undefined
      }
      footer={
        fix ? (
          <div data-testid="account-fix" className="flex min-w-0 flex-1 items-center gap-2">
            {fix}
          </div>
        ) : undefined
      }
      dim={dim}
      onClick={onClick}
    />
  );
}
