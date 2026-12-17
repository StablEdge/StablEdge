import * as monaco from "monaco-editor";

let configured = false;

/**
 * 启用 Monaco 内置语言服务 diagnostics（错误会进入 marker → 标尺高亮 + 名称红标）。
 *
 * 覆盖范围受 Monaco standalone 能力限制：仅 TS/JS、JSON、CSS/SCSS/LESS 自带
 * 语法/语义校验；HTML 语言服务不产出校验 marker，Python/Rust/Go 等只有语法
 * 高亮。这些类型若要真正的错误高亮需接入 LSP 或专用解析器，不能假装已有诊断。
 */
export function configureMonacoDiagnostics() {
  if (configured) return;
  configured = true;

  const tsDiagnostics = {
    noSemanticValidation: false,
    noSyntaxValidation: false,
    noSuggestionDiagnostics: false,
  };
  monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions(tsDiagnostics);
  monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions(tsDiagnostics);

  const compilerOptions = {
    allowJs: true,
    checkJs: true,
    jsx: monaco.languages.typescript.JsxEmit.React,
    moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
    target: monaco.languages.typescript.ScriptTarget.ES2020,
  };
  monaco.languages.typescript.typescriptDefaults.setCompilerOptions(compilerOptions);
  monaco.languages.typescript.javascriptDefaults.setCompilerOptions(compilerOptions);

  monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
    validate: true,
    allowComments: true,
    trailingCommas: "warning",
  });
  monaco.languages.css.cssDefaults.setOptions({ validate: true });
  monaco.languages.css.scssDefaults.setOptions({ validate: true });
  monaco.languages.css.lessDefaults.setOptions({ validate: true });
}
