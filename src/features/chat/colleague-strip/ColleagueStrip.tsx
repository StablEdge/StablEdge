import { Bell, Users, X } from "../../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { DropdownShell } from "../../../shared/ui/overlay";
import { PRINCIPAL_KIND } from "../../../stores/authPrincipal";
import { useAuthStore } from "../../../stores/authStore";
import { ColleagueStripLine, ColleagueStripList } from "./ColleagueStripList";
import { markStripItemsRead, openStripItem } from "./stripActions";
import {
  STRIP_I18N,
  STRIP_I18N_NS,
  STRIP_ICON_SIZE,
  STRIP_LIST_MAX,
  STRIP_LIST_OFFSET_PX,
  STRIP_LIST_PLACEMENT,
  STRIP_TEST_ID,
} from "./stripConstants";
import { isColleagueOnly, stripStamps, type ColleagueStripItem } from "./stripItems";
import { useColleagueStripStore } from "./stripStore";
import {
  STRIP_CLASS,
  STRIP_DISMISS_CLASS,
  STRIP_LABEL_CLASS,
  STRIP_LINK_CLASS,
  STRIP_LIST_CLASS,
  STRIP_TEXT_CLASS,
} from "./stripStyles";
import { stripBriefText } from "./stripText";
import { useColleagueStrip } from "./useColleagueStrip";

function StripBody({ items }: { items: readonly ColleagueStripItem[] }) {
  const { t } = useTranslation(STRIP_I18N_NS);
  const dismiss = useColleagueStripStore((state) => state.dismiss);
  const [expanded, setExpanded] = useState(false);
  const personal = useAuthStore((s) => s.principalKind === PRINCIPAL_KIND.PERSONAL);
  // 全是同事来的才写「同事」；有新待办、渠道、对话提醒，或个人身份时写「提醒」。
  const colleague = !personal && isColleagueOnly(items);
  const LabelIcon = colleague ? Users : Bell;
  const label = colleague ? STRIP_I18N.LABEL : STRIP_I18N.LABEL_NOTICE;
  const count = colleague ? STRIP_I18N.COUNT : STRIP_I18N.COUNT_NOTICE;
  // 展开的列表按整条提示条对齐、同宽，而不是按「展开」按钮。
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const [first] = items;
  // 只有一条时直接写明是谁、什么事；两条以上合成一行，展开后逐条看。
  const single = items.length === 1 && first ? first : null;
  const listed = items.slice(0, STRIP_LIST_MAX);
  const view = (item: ColleagueStripItem) => {
    setExpanded(false);
    openStripItem(item);
  };
  // 只标列出来的这几条：没列出来的用户还没看到，留在消息入口里。
  const readAll = () => {
    setExpanded(false);
    markStripItemsRead(listed);
  };

  return (
    <div ref={setAnchor} role="status" className={STRIP_CLASS} data-testid={STRIP_TEST_ID.ROOT}>
      <span className={STRIP_LABEL_CLASS}>
        <LabelIcon size={STRIP_ICON_SIZE} aria-hidden />
        {single ? t(label) : t(count, { count: items.length })}
      </span>
      {single ? (
        <>
          <ColleagueStripLine item={single} />
          <button type="button" className={STRIP_LINK_CLASS} onClick={() => view(single)}>
            {t(STRIP_I18N.VIEW)}
          </button>
        </>
      ) : (
        <>
          <span className={STRIP_TEXT_CLASS}>{stripBriefText(items, t)}</span>
          {/* 点按钮开合、点外面或按 Esc 收起，都由弹层壳处理。 */}
          <DropdownShell
            within="panel"
            open={expanded}
            onOpenChange={setExpanded}
            placement={STRIP_LIST_PLACEMENT}
            offset={STRIP_LIST_OFFSET_PX}
            positionReference={anchor}
            matchTriggerWidth
            role="dialog"
            className={STRIP_LIST_CLASS}
            floatingProps={{
              "data-testid": STRIP_TEST_ID.LIST,
              "aria-label": t(label),
            }}
            trigger={({ ref, getReferenceProps }) => (
              <button {...getReferenceProps()} ref={ref} type="button" className={STRIP_LINK_CLASS}>
                {t(expanded ? STRIP_I18N.COLLAPSE : STRIP_I18N.EXPAND)}
              </button>
            )}
          >
            <ColleagueStripList items={listed} onView={view} onReadAll={readAll} />
          </DropdownShell>
        </>
      )}
      <button
        type="button"
        className={STRIP_DISMISS_CLASS}
        aria-label={t(STRIP_I18N.DISMISS)}
        title={t(STRIP_I18N.DISMISS)}
        onClick={() => dismiss(stripStamps(items))}
      >
        <X size={STRIP_ICON_SIZE} aria-hidden />
      </button>
    </div>
  );
}

/**
 * 输入框上方的同事提示条：应用在前台时，同事和待办来的事，以及系统通知那一套的提醒（跨对话待答、
 * 渠道来信、逐期、企业待处理通知）在这里提示一行，不弹系统通知。
 *
 * 只是界面提示：同事写的内容不进对话、不随消息发给 Agent。位置在「待确认」条的上方。
 * 账号级，换对话照样显示；空白新对话、子代理对话、没有未读条目、点过 × 还没有新到达时不出现。
 */
export function ColleagueStrip({ threadId }: { threadId: string }) {
  const items = useColleagueStrip(threadId);
  if (!items) return null;
  return <StripBody items={items} />;
}
