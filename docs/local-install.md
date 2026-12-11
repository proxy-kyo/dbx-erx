# 插件构建与本机安装

改动插件产物相关文件（`src/`、`index.html`、`manifest.json`、`vite.config.ts`、`dbx-plugin.toml`）后，按以下步骤完成构建并自动安装到本机 DBX。

## 本机 DBX 目录

- `D:\Program Files\DBX`

## 本机插件目录

- `%APPDATA%\com.dbx.app\plugins\community.er-x`

## 步骤

1. **每次更新插件都升版**：凡是会改变插件产物的更新，打包前至少递增补丁版本号，并同步更新 `package.json`、`package-lock.json` 和 `manifest.json`。同步更新 `README.md` 中的安装包文件名。DBX 按插件 ID 和版本缓存页面，覆盖同版本的安装目录可能继续显示旧页面。
2. **校验与打包**：运行 `npm test`、`npm run typecheck`、`npm run package`，三项全部通过后再部署，产出 `dist/community.er-x-<version>-universal.dbxp` 及同名 `.artifact.json`。
3. **解压版本文件**：将生成的 `.dbxp`（ZIP）解压覆盖到 `%APPDATA%\com.dbx.app\plugins\community.er-x\versions\<version>\`（含 `manifest.json`、`checksums.json`、`ui/index.html`）。
4. **写入激活记录**：读取 `%APPDATA%\com.dbx.app\plugins\community.er-x\activations\` 中最大 `sequence` 及其 `version`，新增 `<20位补零sequence>-<uuid>.json`，写入递增后的 `sequence`、新 `version`、`previousVersion`、`packageSha256`（取自 `.artifact.json` 的 `sha256`）、`activatedAt`（UTC RFC 3339）及 `provenance: { "publisher": "community", "source": "file" }`。

## 完成条件

- `npm test` 与 `npm run typecheck` 全部通过。
- 新安装包的版本号高于更新前的激活版本。
- `versions\<version>\` 内容与新生成的 `.dbxp` 一致。
- 新 activation 记录已写入且 `packageSha256` 匹配 `.artifact.json`。
