import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppWindow, CheckSquare, Loader2, Square } from "../../shared/ui/icons";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { allowedKindsForExt, extOfPath } from "./openChoices";
import { listOpenHandlers, openWithSystemDialog, type OpenHandlerInfo } from "./openHandlers";
import { openWithHandlerToken } from "./openWith";
import { saveHandlerDefault } from "./openWithPrefs";
import {
  pickerProbePath,
  useHandlerPickerStore,
  type HandlerPickerRequest,
} from "./handlerPickerStore";

const ICON_SIZE = 20;

type ListState =
  | { phase: "loading" }
  | { phase: "ready"; handlers: OpenHandlerInfo[] }
  | { phase: "failed"; message: string; remote: boolean };

function failed(error: unknown): ListState {
  const remote = CommandError.is(error) && error.code === ERROR_CODE.SSH_LOCAL_ONLY_OPERATION;
  const message = CommandError.is(error) ? error.message : String(error);
  return { phase: "failed", message, remote };
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function useHandlerList(request: HandlerPickerRequest): ListState {
  const probe = pickerProbePath(request);
  const [state, setState] = useState<ListState>({ phase: "loading" });
  useEffect(() => {
    let alive = true;
    setState({ phase: "loading" });
    listOpenHandlers(probe)
      .then((handlers) => alive && setState({ phase: "ready", handlers }))
      .catch((error: unknown) => alive && setState(failed(error)));
    return () => {
      alive = false;
    };
  }, [probe]);
  return state;
}

/** 全局唯一的「选择其他应用…」选择框；没有请求时不渲染。 */
export function HandlerPicker() {
  const request = useHandlerPickerStore((s) => s.request);
  const close = useHandlerPickerStore((s) => s.close);
  if (!request) return null;
  return <HandlerPickerDialog key={pickerProbePath(request)} request={request} onClose={close} />;
}

function HandlerPickerDialog({
  request,
  onClose,
}: {
  request: HandlerPickerRequest;
  onClose: () => void;
}) {
  const { t } = useTranslation("common");
  const list = useHandlerList(request);
  const [remember, setRemember] = useState(false);
  const [dialogBusy, setDialogBusy] = useState(false);
  const isOpen = request.mode === "open";
  const ext = isOpen ? extOfPath(request.path) : request.ext;
  const canRemember = isOpen && ext !== "" && allowedKindsForExt(ext).includes("handler");

  const pick = (handler: OpenHandlerInfo) => {
    onClose();
    if (request.mode === "setting") {
      saveHandlerDefault(request.target, handler.token, handler.name);
      return;
    }
    if (remember && canRemember) saveHandlerDefault({ ext }, handler.token, handler.name);
    void openWithHandlerToken(request.path, handler.token, request.options).catch(
      (error: unknown) => logger.warn("[open-with] 选定程序打开失败", error),
    );
  };

  const browseSystem = async () => {
    if (request.mode !== "open") return;
    setDialogBusy(true);
    try {
      if (await openWithSystemDialog(request.path)) onClose();
    } catch (error) {
      logger.warn("[open-with] 系统选择框失败", error);
    } finally {
      setDialogBusy(false);
    }
  };

  const title = isOpen
    ? t("openWith.picker.titleOpen", { name: baseName(request.path) })
    : request.title;

  return (
    <AppModal variant="compact" onClose={onClose} onLightDismiss={dialogBusy ? () => {} : onClose}>
      <AppModalHeader
        title={title}
        description={isOpen ? undefined : t("openWith.picker.settingHint")}
        closeLabel={t("openWith.picker.close")}
      />
      <AppModalBody className="pt-0">
        {list.phase === "loading" ? (
          <div className="flex items-center gap-2 py-6 text-body text-fg-muted">
            <Loader2 size={16} className="animate-spin text-brand-500" />
            {t("openWith.picker.loading")}
          </div>
        ) : list.phase === "failed" ? (
          <p className="break-all py-4 text-body text-danger">
            {list.remote
              ? t("openWith.picker.remote")
              : t("openWith.picker.failed", { message: list.message })}
          </p>
        ) : list.handlers.length === 0 ? (
          <p className="py-4 text-body text-fg-muted">{t("openWith.picker.empty")}</p>
        ) : (
          <ul className="flex flex-col gap-0.5" role="listbox" aria-label={title}>
            {list.handlers.map((handler) => (
              <li key={handler.token}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => pick(handler)}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-body text-fg transition-colors hover:bg-surface-hover"
                >
                  {handler.icon ? (
                    <img src={handler.icon} alt="" width={ICON_SIZE} height={ICON_SIZE} />
                  ) : (
                    <AppWindow size={ICON_SIZE} className="text-fg-muted" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{handler.name}</span>
                  {handler.isDefault ? (
                    <span className="rounded-full bg-surface-active px-2 py-0.5 text-micro text-fg-secondary">
                      {t("openWith.menu.defaultBadge")}
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        )}
      </AppModalBody>
      {isOpen ? (
        <AppModalFooter align={canRemember ? "between" : "end"}>
          {canRemember ? (
            <button
              type="button"
              role="checkbox"
              aria-checked={remember}
              onClick={() => setRemember((v) => !v)}
              className="flex items-center gap-2 text-caption text-fg-secondary hover:text-fg"
            >
              {remember ? <CheckSquare size={14} /> : <Square size={14} />}
              {t("openWith.menu.setAsDefault", { ext })}
            </button>
          ) : null}
          <button
            type="button"
            disabled={dialogBusy}
            onClick={() => void browseSystem()}
            className="rounded-lg px-3 py-1.5 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
          >
            {t("openWith.picker.systemDialog")}
          </button>
        </AppModalFooter>
      ) : null}
    </AppModal>
  );
}
