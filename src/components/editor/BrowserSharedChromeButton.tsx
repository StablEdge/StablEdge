import { useEffect, useState } from "react";
import { AppWindow } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  canOpenInSharedChrome,
  openInSharedChrome,
  SHARED_CHROME_OPENED_KEY,
  sharedChromeAvailable,
} from "../../platform/sharedChrome";

/** 成功或失败的提示在工具条上留多久。 */
const NOTICE_VISIBLE_MS = 8000;

/** 某一次点击的结果：记下是在哪个地址上出的，换了页面就不再显示。 */
interface Notice {
  url: string;
  key: string;
  failed: boolean;
}

/**
 * 浏览器标签工具条上的「在专用 Chrome 窗口打开」。只有 Linux 上画（`platform/sharedChrome.ts`），
 * 别的系统上什么都不画。
 *
 * 这是附加的动作：当前网页照旧留在内嵌标签里，另外在专用 Chrome 窗口里开一个标签。只有
 * http / https 的页面能开，别的地址按钮禁用。悬停说明讲明那是另一个窗口，打开时可能弹到最前面、
 * 接走键盘输入。
 *
 * 点完在按钮左边显示一句结果，几秒后自己消失；提示画在工具条这一行里面，不会被网页盖住。失败
 * （没装 Chrome、版本太旧、资料目录被占等）显示原因；成功提示用户没看到那个窗口就自己切过去，
 * 因为没有可靠办法把那个窗口带到前台。同一时刻只显示一条，新的一次点击先清掉旧的。
 */
export function BrowserSharedChromeButton({ url, className }: { url: string; className: string }) {
  const { t } = useTranslation("editor");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  if (!sharedChromeAvailable()) return null;

  const open = async () => {
    setBusy(true);
    setNotice(null);
    const key = await openInSharedChrome(url);
    setNotice(
      key ? { url, key, failed: true } : { url, key: SHARED_CHROME_OPENED_KEY, failed: false },
    );
    setBusy(false);
  };
  const shown = notice && notice.url === url ? notice : null;
  const noticeText = shown ? t(shown.key) : null;
  const noticeTone = shown?.failed ? "text-danger" : "text-fg-secondary";

  return (
    <>
      {shown && noticeText && (
        <span
          role={shown.failed ? "alert" : "status"}
          className={`shrink-0 max-w-[45%] truncate text-caption ${noticeTone}`}
          title={noticeText}
        >
          {noticeText}
        </span>
      )}
      <button
        onClick={() => void open()}
        disabled={busy || !canOpenInSharedChrome(url)}
        className={className}
        title={t("browser.sharedChrome.openHint")}
        aria-label={t("browser.sharedChrome.open")}
      >
        <AppWindow size={14} />
      </button>
    </>
  );
}
