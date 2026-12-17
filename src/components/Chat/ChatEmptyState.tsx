/**
 * P7-2 抽出：聊天主面板的空态欢迎屏。
 *
 * 通用聊天主窗口的欢迎语与示例提示卡。
 *
 * 排法（落地说明 6.1，用户 11-22 20:01）：横排「燕子 64px | 竖线 | 两行左对齐文字」，三者上下居中，
 * 整组在面板里左右居中，间距都是 24px（FOLD_EMPTY_STATE_GAP_PX，固定像素）。
 * 第二行有打字效果，同一格里叠一份不可见的整句占位，文字块宽高按整句定，打字过程中燕子和竖线不动。
 * 燕子在左边不再多占高度，原来「窗口高度 ≤440px 隐藏」的规则按说明去掉。
 */
import { useTranslation } from "react-i18next";
import { useAuthStore } from "../../stores/authStore";
import { selfDisplayName } from "../../stores/authSelfNames";
import { FoldSwallowMark } from "../../shared/ui/FoldSwallowMark";
import {
  FOLD_EMPTY_STATE_GAP_PX,
  FOLD_EMPTY_STATE_SHOW_DIVIDER,
  FOLD_EMPTY_STATE_SIZE_PX,
  FOLD_VARIANT,
  FOLD_VIEWBOX,
} from "../../shared/ui/foldSwallowConstants";
import { useTypewriterHeadline } from "./useTypewriterHeadline";
import { useIsSideAskThread } from "../../features/side-ask/sideAsk";

type GreetingKey =
  | "empty.greeting.dawn"
  | "empty.greeting.morning"
  | "empty.greeting.noon"
  | "empty.greeting.evening";

function getTimeGreetingKey(hour = new Date().getHours()): GreetingKey {
  if (hour < 5) return "empty.greeting.dawn";
  if (hour < 11) return "empty.greeting.morning";
  if (hour < 18) return "empty.greeting.noon";
  return "empty.greeting.evening";
}

const HEADLINE_SUFFIX_CLASS =
  "bg-gradient-to-r from-brand-500 to-brand-400 bg-clip-text text-transparent";
const CARET_CLASS = "ml-0.5 inline-block h-[1em] w-0.5 align-[-0.125em]";
/**
 * 落地说明 6.4：页面一出现第二行就从头逐字打（每字 45ms、带光标），和燕子进入动画同时开始。
 * 新建对话会建新线程，对话视图按 threadId 各自挂载（keep-alive 宿主 key = threadId），所以本组件是新挂载。
 */
const TYPE_ON_MOUNT = { typeOnMount: true } as const;

export function ChatEmptyState({
  compact = false,
  focusMode = false,
  threadId = null,
  showDivider = FOLD_EMPTY_STATE_SHOW_DIVIDER,
}: {
  compact?: boolean;
  focusMode?: boolean;
  threadId?: string | null;
  /** 燕子与文字之间的竖线，默认取 `FOLD_EMPTY_STATE_SHOW_DIVIDER`。 */
  showDivider?: boolean;
}) {
  const { t } = useTranslation("chat");
  const sideAsk = useIsSideAskThread(threadId);
  const username = useAuthStore((s) => s.username);
  const profile = useAuthStore((s) => s.profile);
  // 没有用户名（Me 恒无账号）时只说问候语，不把产品名当人名拼上去。
  const displayName = selfDisplayName(profile, username);
  const defaultHeadline = {
    prefix: t("empty.headlinePrefix"),
    suffix: t("empty.headlineSuffix"),
  };
  const target = focusMode
    ? { prefix: t("empty.focusHeadlinePrefix"), suffix: t("empty.focusHeadlineSuffix") }
    : sideAsk
      ? { prefix: t("empty.sideAskHeadlinePrefix"), suffix: t("empty.sideAskHeadlineSuffix") }
      : defaultHeadline;
  const headline = useTypewriterHeadline(target, defaultHeadline, TYPE_ON_MOUNT);

  return (
    <div className={`flex flex-col items-center justify-center ${compact ? "" : "min-h-[40vh]"}`}>
      <div
        className="flex max-w-full items-center"
        style={{ gap: FOLD_EMPTY_STATE_GAP_PX }}
        data-empty-state-row=""
      >
        <div className="flex shrink-0 cursor-default" aria-hidden="true">
          {/* 落地说明 6.3：出现时走一遍黑白灰→蓝，之后一直蓝，鼠标移上去再走一遍。 */}
          <FoldSwallowMark
            size={FOLD_EMPTY_STATE_SIZE_PX}
            viewBox={FOLD_VIEWBOX.TIGHT}
            variant={FOLD_VARIANT.ENTRY}
          />
        </div>
        {showDivider && (
          // 和燕子同一套画法：单个 rect + crispEdges，按设备像素取整画实色，125%/150% 下不出浅色半列
          // （边框和 w-px 底色都会被分到相邻两列）。颜色用 line 语义 token 的 fill，高度取燕子的像素常量。
          <svg
            aria-hidden="true"
            width={1}
            height={FOLD_EMPTY_STATE_SIZE_PX}
            viewBox={`0 0 1 ${FOLD_EMPTY_STATE_SIZE_PX}`}
            shapeRendering="crispEdges"
            className="block shrink-0"
            data-empty-state-divider=""
          >
            <rect width={1} height={FOLD_EMPTY_STATE_SIZE_PX} className="fill-line" />
          </svg>
        )}
        <div className="min-w-0 select-none space-y-2 text-left" data-empty-state-words="">
          <h1 className="text-title font-medium text-fg">
            {displayName
              ? t("empty.greetingWithName", {
                  greeting: t(getTimeGreetingKey()),
                  name: displayName,
                })
              : t(getTimeGreetingKey())}
          </h1>
          <p className="grid text-title font-medium">
            {/* 整句占位：不可见、不进读屏，只负责把格子撑到整句（含光标）的宽高。 */}
            <span
              aria-hidden="true"
              className="invisible col-start-1 row-start-1"
              data-headline-ghost=""
            >
              <span>{target.prefix}</span>
              <span className={HEADLINE_SUFFIX_CLASS}>{target.suffix}</span>
              <span className={CARET_CLASS} />
            </span>
            <span className="col-start-1 row-start-1">
              <span className="text-fg">{headline.text.slice(0, headline.prefixLength)}</span>
              <span className={HEADLINE_SUFFIX_CLASS}>
                {headline.text.slice(headline.prefixLength)}
              </span>
              {headline.typing && (
                <span aria-hidden="true" className={`${CARET_CLASS} animate-pulse bg-fg-muted`} />
              )}
            </span>
          </p>
        </div>
      </div>
    </div>
  );
}
