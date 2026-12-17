/**
 * 第一次进待办页：两张选项卡片（看板 / 列表），选了按账号记住（`SE_ISSUES_LAYOUT_V1`），
 * 以后不再问，页头右边随时能切。卡片上画一张迷你示意图。
 */
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import { BOARD_I18N_PREFIX, LAYOUT_ICON } from "./constants";
import { useIssuesLayoutStore, type IssuesLayout } from "./layoutStore";

const P = BOARD_I18N_PREFIX;
const ICON_SIZE = 14;
/** 看板示意：五列，每列几张小卡片。 */
const MINI_BOARD = [3, 2, 3, 2, 1] as const;
/** 列表示意：三组，每组几行。 */
const MINI_LIST = [2, 2, 1] as const;
/** 选择卡片的顺序同设计稿：看板在前。 */
const CHOOSER_ORDER: readonly IssuesLayout[] = ["board", "list"];

const CHOICE_CLASS =
  "flex w-72 flex-col gap-1.5 rounded-chat-block bg-chat-block p-3 pb-4 text-left transition-[background-color,box-shadow] duration-200 hover:bg-chat-hover hover:shadow-chat-pop focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus";
const MINI_CLASS = "mb-1.5 flex h-24 gap-1 rounded-chat-control bg-chat-inset p-2";
const MINI_BAR_CLASS = "h-1.5 rounded-sm bg-chat-hover";

function MiniBoard() {
  return (
    <div className={MINI_CLASS} aria-hidden>
      {MINI_BOARD.map((cards, column) => (
        <div key={column} className="flex flex-1 flex-col gap-1 rounded-chat-tag bg-chat-block p-1">
          {Array.from({ length: cards }, (_, index) => (
            <i key={index} className="block h-3 rounded-sm bg-chat-inset" />
          ))}
        </div>
      ))}
    </div>
  );
}

function MiniList() {
  return (
    <div className={`${MINI_CLASS} flex-col`} aria-hidden>
      {MINI_LIST.map((rows, group) => (
        <div key={group} className="flex flex-col gap-1">
          <b className={`${MINI_BAR_CLASS} w-10`} />
          {Array.from({ length: rows }, (_, index) => (
            <i key={index} className="block h-2.5 rounded-sm bg-chat-block" />
          ))}
        </div>
      ))}
    </div>
  );
}

export function LayoutChooser() {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const setLayout = useIssuesLayoutStore((state) => state.setLayout);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto p-6"
      data-testid="issues-layout-chooser"
    >
      <h2 className="text-title font-semibold text-fg">{t(`${P}.chooser.title`)}</h2>
      <p className="mb-6 mt-1.5 text-body text-fg-muted">{t(`${P}.chooser.desc`)}</p>
      <div className="flex flex-wrap justify-center gap-3">
        {CHOOSER_ORDER.map((id) => {
          const Icon = LAYOUT_ICON[id];
          return (
            <button
              key={id}
              type="button"
              data-choose={id}
              onClick={() => setLayout(id)}
              className={CHOICE_CLASS}
            >
              {id === "board" ? <MiniBoard /> : <MiniList />}
              <span className="flex items-center gap-1.5 text-body font-semibold text-fg">
                <Icon size={ICON_SIZE} aria-hidden />
                {t(`${P}.layout.${id}`)}
              </span>
              <span className="text-caption text-fg-muted">{t(`${P}.chooser.${id}Desc`)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
