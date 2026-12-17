/**
 * 按路径开 Excel Canvas 会话并在卸载 / 换路径时关掉（批 1）。
 * 会话丢了的自动重开在句柄里做（xlsxSessionHandle.ts），这里只管开、关和首开失败。
 */
import { useEffect, useState } from "react";

import { CommandError } from "../../../platform/invoke";
import { logger } from "../../../platform/log";

import { openXlsxSessionHandle } from "./xlsxSessionHandle";
import type { XlsxSessionHandle } from "./xlsxSessionClient";

export type XlsxSessionState = {
  handle: XlsxSessionHandle | null;
  error: string | null;
  /** 首开失败时宿主给的错误码（不是命令错误时为 null），入口据此区分「路径被拒」和其他失败。 */
  errorCode: string | null;
};

const NOT_READY: XlsxSessionState = { handle: null, error: null, errorCode: null };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useXlsxSession(path: string): XlsxSessionState {
  const [state, setState] = useState<XlsxSessionState>(NOT_READY);

  useEffect(() => {
    let alive = true;
    let opened: XlsxSessionHandle | null = null;
    setState(NOT_READY);
    openXlsxSessionHandle(path, (error) => {
      if (alive) logger.warn(`Excel 取块失败 (${path}): ${messageOf(error)}`);
    })
      .then((handle) => {
        opened = handle;
        if (alive) setState({ handle, error: null, errorCode: null });
        else void handle.close();
      })
      .catch((error: unknown) => {
        if (!alive) return;
        const errorCode = CommandError.is(error) ? error.code : null;
        setState({ handle: null, error: messageOf(error), errorCode });
      });
    return () => {
      alive = false;
      if (opened) void opened.close();
    };
  }, [path]);

  return state;
}
