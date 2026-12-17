import { Bell, ListTodo, MessageSquare } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  STRIP_I18N,
  STRIP_I18N_NS,
  STRIP_ICON_SIZE,
  STRIP_LIST_MAX,
  STRIP_TARGET,
  STRIP_TEST_ID,
} from "./stripConstants";
import type { ColleagueStripItem, ColleagueStripTarget } from "./stripItems";
import {
  STRIP_FOOT_CLASS,
  STRIP_FOOT_NOTE_CLASS,
  STRIP_LINK_CLASS,
  STRIP_NAME_CLASS,
  STRIP_ROW_CLASS,
  STRIP_ROW_ICON_CLASS,
  STRIP_ROW_TIME_CLASS,
  STRIP_TEXT_CLASS,
} from "./stripStyles";
import { stripActorName, stripLineText, stripTimeText } from "./stripText";

const ROW_ICON: Readonly<Record<ColleagueStripTarget["kind"], typeof Bell>> = {
  [STRIP_TARGET.IM]: MessageSquare,
  [STRIP_TARGET.ISSUES]: ListTodo,
  [STRIP_TARGET.NOTICE]: Bell,
};

/** 一条的文字：名字加粗，后面是什么事；一行，超出截断，悬停看全文。 */
export function ColleagueStripLine({ item }: { item: ColleagueStripItem }) {
  const { t } = useTranslation(STRIP_I18N_NS);
  const name = stripActorName(item, t);
  const line = stripLineText(item, t);
  return (
    <span className={STRIP_TEXT_CLASS} title={`${name} ${line}`}>
      <span className={STRIP_NAME_CLASS}>{name}</span> {line}
    </span>
  );
}

export interface ColleagueStripListProps {
  /** 要列出的条目，调用方已经截到上限。 */
  items: readonly ColleagueStripItem[];
  onView: (item: ColleagueStripItem) => void;
  onReadAll: () => void;
}

/**
 * 展开后列表里的内容：逐条写明是谁、什么事、什么时候，各带一个「查看」；底部说明最多列几条，
 * 并提供「全部标为已读」。纯展示，不认识数据来源；外面的面板由提示条用弹层壳提供。
 */
export function ColleagueStripList({ items, onView, onReadAll }: ColleagueStripListProps) {
  const { t } = useTranslation(STRIP_I18N_NS);
  return (
    <>
      {items.map((item) => {
        const Icon = ROW_ICON[item.target.kind];
        return (
          <div key={item.id} className={STRIP_ROW_CLASS} data-testid={STRIP_TEST_ID.ROW}>
            <Icon size={STRIP_ICON_SIZE} className={STRIP_ROW_ICON_CLASS} aria-hidden />
            <ColleagueStripLine item={item} />
            <span className={STRIP_ROW_TIME_CLASS}>{stripTimeText(item.at)}</span>
            <button type="button" className={STRIP_LINK_CLASS} onClick={() => onView(item)}>
              {t(STRIP_I18N.VIEW)}
            </button>
          </div>
        );
      })}
      <div className={STRIP_FOOT_CLASS}>
        <span className={STRIP_FOOT_NOTE_CLASS}>
          {t(STRIP_I18N.LIMIT, { max: STRIP_LIST_MAX })}
        </span>
        <button type="button" className={STRIP_LINK_CLASS} onClick={onReadAll}>
          {t(STRIP_I18N.READ_ALL)}
        </button>
      </div>
    </>
  );
}
