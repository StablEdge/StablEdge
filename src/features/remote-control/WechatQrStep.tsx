import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Loader2, RefreshCw } from "../../shared/ui/icons";
import type { WechatQrState } from "../../generated/commands";
import { cancelWechatQr, pollWechatQr, startWechatQr } from "../../api/channel";
import { ChannelErrorNotice } from "./ChannelErrorNotice";
import { channelFailureOf, type ChannelFailure } from "./channelErrorHuman";
import { QR_PAPER_CLASS } from "../../shared/ui/qrPaperStyles";
import { CHAT_BUTTON_PRIMARY_CLASS, RC_INPUT_CLASS } from "./remoteControlStyles";

const WECHAT_QR_BOX_CLASS = `relative flex h-[13rem] w-[13rem] items-center justify-center p-3 ${QR_PAPER_CLASS}`;

/**
 * 微信扫码授权这一屏。
 *
 * 与其它渠道最大的不同：**账号 id 和凭据都不是填出来的**，是扫码确认时服务端下发的。所以
 * 这里没有表单，只有一张码和一个状态。
 *
 * 轮询由前端驱动，且**不加间隔**：服务端会 hold 住每一轮最多约 35 秒，自己再 sleep 只会让
 * "已扫码"迟到那么久。循环写成 `while` 而不是 `setInterval`，就是为了保证同一时刻只有一个
 * 请求在飞——重叠的轮询会让服务端把配对码重复判错。
 */
export function WechatQrStep({
  onConfirmed,
}: {
  /**
   * 扫码确认。此后凭据在宿主内存里等着建号，向导可以进下一步。这次会话不再归这一屏管，
   * `sessionId` 交给调用方：用户最终放弃保存时由它去取消。
   */
  onConfirmed: (botId: string, sessionId: string) => void;
}) {
  const { t } = useTranslation("kb");
  const [state, setState] = useState<WechatQrState | null>(null);
  const [session, setSession] = useState("");
  const [svg, setSvg] = useState("");
  const [verifyCode, setVerifyCode] = useState("");
  // 报错走 channelErrorHuman（M10）：宿主给的是错误码，直接印 message 用户看不懂。
  const [error, setError] = useState<ChannelFailure | null>(null);
  const [loading, setLoading] = useState(true);
  // 用户抄进来的配对码走 ref：它要被那个长活的轮询循环读到，而循环不该因为每敲一个字就重启。
  const pendingCode = useRef<string | null>(null);
  // 第几次取码。StrictMode 的双挂载会同时发出两次，而先发的那次未必先回来——认这个号，
  // 不认到达顺序，否则屏幕上画的可能是另一张码。
  const round = useRef(0);
  // 凭据已经交给向导去建号了，这一屏不再对它负责。
  const [handed, setHanded] = useState(false);

  const refresh = useCallback(async () => {
    const mine = ++round.current;
    setLoading(true);
    setError(null);
    setState(null);
    setSession("");
    setVerifyCode("");
    setHanded(false);
    pendingCode.current = null;
    try {
      const code = await startWechatQr();
      if (mine !== round.current) {
        // 这一轮已经被后来的取码顶掉了。它在宿主那边可能还占着位置，得由发起者自己收掉，
        // 否则一张没人看得见的码会一直挂在那里。
        void cancelWechatQr(code.session_id);
        return;
      }
      setSvg(code.svg);
      setSession(code.session_id);
      setState("waiting");
    } catch (reason) {
      if (mine !== round.current) return;
      setError(channelFailureOf(reason));
    } finally {
      if (mine === round.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 放弃扫码就把会话丢掉：一份没建成账号的凭据留着只会被下一次向导误用。
  //
  // 但**确认之后这次会话就不归这一屏管了**——凭据正等着下一步建号。此时用户点"下一步"同样
  // 会让这一屏卸载，照样取消的话就是"扫码明明成功了，保存时却说没有已确认的登录"。
  const current = useRef("");
  current.current = handed ? "" : session;
  useEffect(
    () => () => {
      if (current.current) void cancelWechatQr(current.current);
    },
    [],
  );

  // 只在"还有下一轮"这件事本身翻转时重启循环。若直接依赖 `state`，每一轮结果都会把循环拆
  // 掉重建，等于把长轮询退化成了一串短请求。
  const polling = session !== "" && state !== null && !TERMINAL_STATES.has(state);

  useEffect(() => {
    if (!polling) return;
    let cancelled = false;
    const loop = async () => {
      while (!cancelled) {
        let poll;
        const startedAt = Date.now();
        try {
          const code = pendingCode.current;
          pendingCode.current = null;
          poll = await pollWechatQr(session, code);
        } catch (reason) {
          if (cancelled) return;
          setError(channelFailureOf(reason));
          return;
        }
        if (cancelled) return;
        setState(poll.state);
        if (poll.state === "confirmed" && poll.bot_id) {
          setHanded(true);
          onConfirmed(poll.bot_id, session);
          return;
        }
        if (TERMINAL_STATES.has(poll.state)) return;
        // 正常情况下服务端会 hold 住每一轮几十秒，所以这里本不需要间隔。但一轮**立刻**返回
        // 就不是长轮询了（网关短路、或服务端换了行为），没有下限的话这个循环会变成一个满速
        // 打服务端的死循环。状态先落屏再等：反过来会让"已扫码"迟到整整一个下限。
        const elapsed = Date.now() - startedAt;
        if (elapsed < MIN_ROUND_MS) await sleep(MIN_ROUND_MS - elapsed);
      }
    };
    void loop();
    return () => {
      cancelled = true;
    };
  }, [polling, session, onConfirmed]);

  const expired = state === "expired" || state === "verify_code_blocked";

  return (
    <div className="flex flex-col items-center gap-4 pt-2">
      <div className={WECHAT_QR_BOX_CLASS}>
        {loading ? (
          <Loader2 size={24} className="animate-spin text-fg-muted" />
        ) : (
          <>
            <span
              aria-label={t("channel.flow.wechat.qrAlt")}
              className="flex h-full w-full items-center justify-center [&>svg]:h-full [&>svg]:w-full"
              dangerouslySetInnerHTML={{ __html: svg }}
            />
            {/* 过期的码还留在屏幕上会被继续扫；盖住它比让人扫到一张废码强。 */}
            {expired && (
              <button
                type="button"
                onClick={() => void refresh()}
                className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-chat-block bg-surface/90 text-caption text-fg-secondary"
              >
                <RefreshCw size={20} />
                {t("channel.flow.wechat.refreshQr")}
              </button>
            )}
          </>
        )}
      </div>
      <StatusLine state={state} />
      {state === "need_verify_code" && (
        <div className="flex w-full max-w-xs flex-col gap-1.5">
          <label className="text-caption text-fg-secondary" htmlFor="wechat-verify-code">
            {t("channel.flow.wechat.verifyCodeLabel")}
          </label>
          <div className="flex gap-2">
            <input
              id="wechat-verify-code"
              autoFocus
              inputMode="numeric"
              value={verifyCode}
              onChange={(event) => setVerifyCode(event.target.value.replace(/\D/g, ""))}
              className={`${RC_INPUT_CLASS} text-center font-mono tracking-widest`}
            />
            <button
              type="button"
              disabled={verifyCode.length === 0}
              onClick={() => {
                pendingCode.current = verifyCode;
                setVerifyCode("");
              }}
              className={`shrink-0 ${CHAT_BUTTON_PRIMARY_CLASS}`}
            >
              {t("channel.flow.wechat.submitVerifyCode")}
            </button>
          </div>
        </div>
      )}
      {error && <ChannelErrorNotice failure={error} className="w-full" />}
    </div>
  );
}

/** 两轮之间的下限，只在服务端没有真的 hold 住请求时才会生效。 */
const MIN_ROUND_MS = 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 到了这些状态就没有下一轮了：要么成了，要么必须换一张码。 */
const TERMINAL_STATES = new Set<WechatQrState>([
  "confirmed",
  "expired",
  "verify_code_blocked",
  "already_bound",
]);

const STATE_I18N: Record<WechatQrState, string> = {
  waiting: "waiting",
  scanned: "scanned",
  need_verify_code: "needVerifyCode",
  verify_code_blocked: "verifyCodeBlocked",
  expired: "expired",
  already_bound: "alreadyBound",
  confirmed: "confirmed",
};

function StatusLine({ state }: { state: WechatQrState | null }) {
  const { t } = useTranslation("kb");
  if (state === null) return null;
  const done = state === "confirmed";
  const bad = state === "expired" || state === "verify_code_blocked" || state === "already_bound";
  return (
    <p
      className={`flex items-center gap-1.5 text-caption ${
        done ? "text-fg-secondary" : bad ? "text-danger" : "text-fg-muted"
      }`}
    >
      {done ? <Check size={14} /> : !bad && <Loader2 size={14} className="animate-spin" />}
      {t(`channel.flow.wechat.status.${STATE_I18N[state]}`)}
    </p>
  );
}
