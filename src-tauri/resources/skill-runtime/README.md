# Skill TypeScript 运行时（随包预装）

Skill 里的 `.ts` 脚本由宿主用内置 node 跑 `tsx`（`src-tauri/src/runtime_bin_tsx.rs`）。
tsx 和它的依赖（esbuild、对应平台的 `@esbuild/<平台>` 原生可执行文件、get-tsconfig、
resolve-pkg-maps）在**构建期**按本目录的 `package.json` + `package-lock.json` 钉死版本装好，
随安装包分发，用户电脑上运行时不再现装。

- 安装：仓库根 `npm install` 的 `postinstall` 会跑 `npm run skill-runtime:install`
  （`npm ci --prefix src-tauri/resources/skill-runtime`）；`scripts/release.mjs` 发版时也会按 lock 重装一次。
- 打包：`tauri.conf.json` 的 `bundle.resources` 把 `resources/skill-runtime/node_modules/`
  映射到安装目录的 `skill-runtime/node_modules/`；本目录的 `package.json`、lock 和本说明不进包。
- 签名：随 `src-tauri/resources` 整体走签名流水线（Windows「智能应用控制」逐个验证被加载的 PE，
  `@esbuild/win32-x64/esbuild.exe` 必须带签名）。
- `node_modules/` 不入库（根 `.gitignore` 的 `node_modules/`）。
- 升级版本：改 `package.json` 里 tsx 的精确版本，在本目录运行 `npm install --package-lock-only`
  重新生成 lock，然后跑 `node --test scripts/skill-runtime-pin.test.mjs`。这个测试检查 tsx 的版本有没有钉死，
  以及 lock 和 esbuild 平台包的版本是否对得上。
- 覆盖安装：安装器在 `NSIS_HOOK_PREINSTALL` 里先把安装目录下的 `skill-runtime\` 整个删掉，再重新放入新版文件
  （`StablEdgeResetBundledSkillRuntime`）。这样旧版留下、新版已不带的嵌套包不会残留，Node 会先解析到这类嵌套包。
- 出包检查：`check-bundle --pre` 查本目录的 `node_modules/`，`--post` 查渲染后安装清单里的 `skill-runtime\`
  （`scripts/check-bundle-skill-runtime.mjs`）。每个包目录都必须在 lock 里，且版本一致；Windows 上 `esbuild.exe`
  按文件实际数量算，必须恰好一份。
