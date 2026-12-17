import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "../../i18n/constants";
import { parseRemoteCommand, type RemoteCommand } from "./focusRemote";

type LocaleJson = Record<string, string>;

const chatModules = import.meta.glob<LocaleJson>("../../i18n/locales/*/chat.json", {
  eager: true,
  import: "default",
});
const kbModules = import.meta.glob<LocaleJson>("../../i18n/locales/*/kb.json", {
  eager: true,
  import: "default",
});

function byLocale(modules: Record<string, LocaleJson>): Record<string, LocaleJson> {
  return Object.fromEntries(
    Object.entries(modules).map(([path, data]) => [
      path.match(/\/locales\/([^/]+)\//)?.[1] ?? path,
      data,
    ]),
  );
}

const CHAT = byLocale(chatModules);
const KB = byLocale(kbModules);

/** 中文界面用中文口令，其余语言一律英文口令（与 en-US 一致）。 */
const CHINESE_VERB_LOCALES = new Set(["zh-CN", "zh-TW", "zh-HK"]);
const ENGLISH_VERB = /^(status|stop|confirm|reject)$/;

/** 提示文案里写给用户照着发的口令，以及每条至少要教到的口令。 */
const HINT_KEYS: Record<string, RemoteCommand["kind"][]> = {
  "focus.remote.codeHint": ["confirm"],
  "focus.remote.help": ["status", "stop", "confirm", "reject"],
  "focus.remote.confirmPrompt": ["confirm", "reject"],
};

/**
 * 文案里每个「!」都当口令取出来：叹号后的空白（不该有）、动词、可选的码或占位符
 * （`{{code}}`、`<code>`、`<码>` 之类、示例码）。
 */
const COMMAND_RE =
  /[!！](\s*)([^\s<>{}（）()、。，；;,.:：]*)(?:\s+(\{\{code\}\}|<[^>\s]+>|\d{4}))?/gu;
const SAMPLE_CODE = "4821";

interface HintCommand {
  raw: string;
  gap: string;
  verb: string;
  parsed: RemoteCommand | null;
}

function hintCommands(text: string): HintCommand[] {
  return [...text.matchAll(COMMAND_RE)].map(([raw, gap = "", verb = "", arg]) => ({
    raw,
    gap,
    verb,
    parsed: parseRemoteCommand(arg === undefined ? `!${verb}` : `!${verb} ${SAMPLE_CODE}`),
  }));
}

describe("remote command hints use verbs the parser accepts", () => {
  it("covers every supported locale", () => {
    expect(Object.keys(CHAT).sort()).toEqual([...SUPPORTED_LOCALES].sort());
  });

  for (const locale of SUPPORTED_LOCALES) {
    describe(locale, () => {
      for (const [key, required] of Object.entries(HINT_KEYS)) {
        it(key, () => {
          const text = CHAT[locale]?.[key];
          expect(text, `${locale} ${key} missing`).toBeTypeOf("string");
          const commands = hintCommands(text ?? "");
          for (const { raw, gap, verb, parsed } of commands) {
            const label = `${locale} ${key}: ${JSON.stringify(raw)}`;
            expect(gap, `${label} has a space after "!"`).toBe("");
            expect(parsed, label).not.toBeNull();
            expect(parsed?.kind, label).not.toBe("unknown");
            if (parsed?.kind === "confirm" || parsed?.kind === "reject") {
              expect(parsed.code, `${label} lacks a code`).toBe(SAMPLE_CODE);
            }
            if (!CHINESE_VERB_LOCALES.has(locale)) {
              expect(verb, `${label} should use the English verb`).toMatch(ENGLISH_VERB);
            }
          }
          const kinds = commands.map((c) => c.parsed?.kind);
          expect(kinds, `${locale} ${key}`).toEqual(expect.arrayContaining(required));
        });
      }
    });
  }
});

/** 渠道指令（`!p`、`!plugins`、`!model`）由宿主 channel/cli.rs 解析，各语言要照 en-US 原样写。 */
const CHANNEL_KEYS = [
  "plugins.activation.onDemandHint",
  "channel.model.hint",
  "channel.issues.modelMissing",
] as const;
/** 只取叹号后的 ASCII 字母：韩语等语言会把助词直接粘在口令后（`!model을`）。 */
const CHANNEL_COMMAND_RE = /[!！][A-Za-z]*/gu;

describe("channel command literals match en-US", () => {
  for (const locale of SUPPORTED_LOCALES) {
    it(locale, () => {
      for (const key of CHANNEL_KEYS) {
        const expected = KB["en-US"][key].match(CHANNEL_COMMAND_RE);
        expect(KB[locale]?.[key]?.match(CHANNEL_COMMAND_RE), `${locale} ${key}`).toEqual(expected);
      }
    });
  }
});
