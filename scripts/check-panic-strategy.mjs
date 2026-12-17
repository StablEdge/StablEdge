/**
 * 结构检查：宿主与主题资源管理器扩展的 Cargo 配置里不许出现 `panic = "abort"`。
 *
 * theme-shell 的悬停提示跑在 explorer.exe 进程内，所有 extern 入口靠 catch_unwind 把 panic 变成
 * E_FAIL；panic 策略一旦是 abort，catch_unwind 不再生效，一次 panic 就是资源管理器闪退。宿主同理靠
 * unwind 让后台线程的 panic 不拖垮整个进程。panic 策略由最终产物所在 crate 的 profile 决定，
 * 也能被 .cargo/config.toml 的 profile 或 rustflags（`-C panic=abort`）改掉，所以这几处一起查。
 * 规则本体是纯函数（有 node:test 用例），由 check-structure.ts 调用，也可单独运行。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const RULE = "panic-strategy-abort";
/** 必须存在的清单（相对仓库根）：缺了说明改名或挪走了，检查会悄悄失效。 */
export const REQUIRED_MANIFESTS = Object.freeze([
  "src-tauri/Cargo.toml",
  "src-tauri/theme-shell/Cargo.toml",
]);
/** 存在才查的 cargo 配置。 */
export const OPTIONAL_CONFIGS = Object.freeze([
  ".cargo/config.toml",
  "src-tauri/.cargo/config.toml",
  "src-tauri/theme-shell/.cargo/config.toml",
]);
const PROFILE_ABORT = /\bpanic\s*=\s*["']abort["']/;
const RUSTFLAG_ABORT = /panic\s*=\s*abort\b/;
const COMMENT_START = "#";

/** 去掉 TOML 行尾注释；引号里的 `#` 不算注释。 */
export function stripTomlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === COMMENT_START) {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * files：`{ file, text }` 列表，text 为 null 表示文件不存在。返回 `{ rule, file, line, message }`。
 * required 里的文件不存在也算违规。
 */
export function evaluatePanicStrategy(files, required = REQUIRED_MANIFESTS) {
  const found = [];
  for (const { file, text } of files) {
    if (text === null) {
      if (required.includes(file)) {
        found.push({
          rule: RULE,
          file,
          line: 0,
          message: "找不到这个 Cargo 清单，panic 策略检查失效",
        });
      }
      continue;
    }
    text.split(/\r?\n/).forEach((raw, index) => {
      const code = stripTomlComment(raw);
      if (PROFILE_ABORT.test(code) || RUSTFLAG_ABORT.test(code)) {
        found.push({
          rule: RULE,
          file,
          line: index + 1,
          message:
            'panic 策略必须保持 unwind，不许写 panic = "abort"（理由见 check-panic-strategy.mjs）',
        });
      }
    });
  }
  return found;
}

export function readPanicStrategyFiles(desktopRoot) {
  return [...REQUIRED_MANIFESTS, ...OPTIONAL_CONFIGS].map((file) => {
    const abs = path.join(desktopRoot, file);
    return { file, text: fs.existsSync(abs) ? fs.readFileSync(abs, "utf-8") : null };
  });
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const found = evaluatePanicStrategy(readPanicStrategyFiles(root));
  for (const p of found) console.error(`${p.file}:${p.line} [${p.rule}] ${p.message}`);
  if (found.length > 0) process.exit(1);
  console.log("panic strategy: ok");
}
