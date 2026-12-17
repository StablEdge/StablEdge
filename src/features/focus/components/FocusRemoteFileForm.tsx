import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { SSH_CONNECTION_STATUS, useSshConnectionStore } from "../../../stores/sshConnectionStore";
import { useSshProfileStore } from "../../../stores/sshProfileStore";
import { FILE_PREVIEW_LINES, MAX_FILE_PATH_CHARS, type FocusFileTarget } from "../focusFiles";

const INPUT =
  "min-w-0 rounded-md border border-line bg-surface px-2 py-1 text-body text-fg outline-none focus:border-brand-500";
const BUTTON = "rounded-md px-3 py-1 text-body transition-colors disabled:opacity-50";

/** 选择弹窗里加一个远端文件：只列已连上的 SSH 连接，可先试读几行。 */
export function FocusRemoteFileForm({
  onAdd,
  onCancel,
}: {
  onAdd: (target: FocusFileTarget) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("chat");
  const profiles = useSshProfileStore((s) => s.profiles);
  const statusByProfile = useSshConnectionStore((s) => s.statusByProfile);
  const connected = profiles.filter(
    (p) => statusByProfile[p.id] === SSH_CONNECTION_STATUS.CONNECTED,
  );
  const [profileId, setProfileId] = useState("");
  const [path, setPath] = useState("");
  const [peek, setPeek] = useState<{ text: string; error: boolean } | null>(null);
  const [peeking, setPeeking] = useState(false);

  useEffect(() => {
    void useSshProfileStore.getState().load();
    useSshConnectionStore.getState().init();
  }, []);
  const chosen = connected.find((p) => p.id === profileId) ?? connected[0];
  const ready = Boolean(chosen && path.trim());

  const target = (): FocusFileTarget | null =>
    chosen
      ? { source: { kind: "ssh", profile_id: chosen.id, path: path.trim() }, host: chosen.name }
      : null;

  const tryRead = async () => {
    const next = target();
    if (!next) return;
    setPeeking(true);
    try {
      const text = await invokeCmd(CMD.FOCUS_FILE_PEEK, {
        source: next.source,
        maxLines: FILE_PREVIEW_LINES,
      });
      setPeek({ text: text || t("focus.file.empty"), error: false });
    } catch (error) {
      setPeek({ text: error instanceof Error ? error.message : String(error), error: true });
    } finally {
      setPeeking(false);
    }
  };

  if (connected.length === 0) {
    return (
      <div className="mt-3 rounded-lg border border-line px-3 py-2 text-caption text-fg-muted">
        {t("focus.file.noSsh")}
      </div>
    );
  }

  return (
    <div className="mt-3 flex flex-col gap-2 rounded-lg border border-line bg-surface-elevated px-3 py-2.5 text-caption">
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={chosen?.id ?? ""}
          onChange={(event) => {
            setProfileId(event.target.value);
            setPeek(null);
          }}
          aria-label={t("focus.file.connection")}
          className={INPUT}
        >
          {connected.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input
          value={path}
          maxLength={MAX_FILE_PATH_CHARS}
          onChange={(event) => {
            setPath(event.target.value);
            setPeek(null);
          }}
          placeholder={t("focus.file.pathPlaceholder")}
          aria-label={t("focus.file.path")}
          className={`${INPUT} flex-1 font-mono`}
        />
        <button
          type="button"
          onClick={() => void tryRead()}
          disabled={!ready || peeking}
          className={`${BUTTON} border border-line text-fg-muted hover:bg-surface-hover hover:text-fg`}
        >
          {peeking ? t("focus.file.peeking") : t("focus.file.peek")}
        </button>
      </div>
      {peek && (
        <pre
          className={`max-h-24 overflow-auto whitespace-pre rounded bg-surface-active px-2 py-1 font-mono text-micro ${
            peek.error ? "text-danger" : "text-fg-secondary"
          }`}
        >
          {peek.text}
        </pre>
      )}
      <p className="text-fg-subtle">{t("focus.file.remoteHint")}</p>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className={`${BUTTON} text-fg-muted hover:bg-surface-hover hover:text-fg`}
        >
          {t("focus.picker.cancel")}
        </button>
        <button
          type="button"
          onClick={() => {
            const next = target();
            if (next) onAdd(next);
          }}
          disabled={!ready}
          className={`${BUTTON} bg-brand-500 text-on-accent hover:opacity-90`}
        >
          {t("focus.file.add")}
        </button>
      </div>
    </div>
  );
}
