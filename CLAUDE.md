# CLAUDE.md

本文件为 Claude Code（claude.ai/code）在本仓库工作时提供指引。

## 项目简介

**PDM Reader** —— 一个 Electron 桌面应用，用来打开和浏览 PowerDesigner 的 `.pdm`（物理数据模型）文件。解析 XML 后，在三栏界面中展示表 / 字段 / 键 / 索引，支持搜索和导出为 JSON。

## 常用命令

```bash
# 安装依赖（使用 npmmirror.com，配置见 .npmrc）
npm install

# 开发模式运行（自动打开 DevTools，由 NODE_ENV=development 触发）
npm run dev

# 不开 DevTools 直接运行
npm start

# 构建 Windows x64 NSIS 安装包，输出到 ./dist
npm run build

# 只构建解压目录（更快，不打安装包），输出到 ./dist/win-unpacked
npm run build:dir

# 运行回归测试与 JS 语法检查
npm test
npm run check

# Windows 一键脚本：安装 + 打包（执行 build.bat）
build.bat
```

项目已配置 `npm test`（Node 内置 `node:test`，覆盖解析器、缓存核心、缓存 worker 状态机）和 `npm run check`（JS 语法门禁）；仍没有配置 lint/格式化工具。

> 注意：`requirements.txt` 是历史遗留空文件——解析逻辑全部在 Node.js 里完成，不要引入 Python 工具链。

## 架构总览

Electron 应用（渲染进程、主进程 + 解析/缓存 worker 线程），解析器是一个独立的纯模块：

```
+-------------------+     IPC (ipcMain.handle)     +---------------------+
|  渲染进程         |  <------------------------>  |  主进程             |
|  frontend/        |     window.pdmAPI (preload)  |  main.js            |
|  (原生 JS/CSS)    |                              |                     |
+-------------------+                              +----------+----------+
                                                          |
                                                pdm_pool.js（限流并发）
                                                          |
                                                  pdm_worker.js ──> pdm_parser.js
                                                          |
                                                pdm_cache.js ──> pdm_cache_worker.js ──> pdm_cache_core.js
```

### 各进程职责

- **`main.js`** —— Electron 应用生命周期、`BrowserWindow` 创建、所有 `ipcMain.handle` 处理器（文件对话框、调度解析、JSON 导出、会话持久化到 `app.getPath('userData')/pdm-paths.json`、GitHub 外链白名单、最新 Release 检查与版本比较）。
- **`preload.js`** —— 通过 `contextBridge` 向渲染进程暴露极简的 `window.pdmAPI`。渲染进程开启了 `contextIsolation: true` 和 `nodeIntegration: false`，**只能**调用 `pdmAPI` 里暴露的方法。
- **`pdm_parser.js`** —— 纯同步模块：读文件、用 `fast-xml-parser` 解析 XML、递归遍历提取表/字段/键/索引。`parsePDM` 返回表数组；`parsePDMWithMeta` 额外返回 `sourceStat`（本次读取的 size/mtime），供缓存绑定。不依赖 Electron，无异步。
- **`pdm_pool.js` / `pdm_worker.js`** —— 解析 worker 池，单文件超时 120s，并发上限 `min(4, CPU-1)`；结果包含 `sourceStat`。
- **`pdm_cache.js` / `pdm_cache_core.js` / `pdm_cache_worker.js`** —— 常驻缓存线程：读优先于写、按代际管理 worker，超时/错误会 terminate 旧线程并重建；缓存版本 `CACHE_VERSION=3`，key = 路径（Windows 大小写归一化）+ size + mtime；写入使用临时文件 + rename，并校验源文件 stat 未变化。
- **`frontend/index.html` + `frontend/js/app.js` + `frontend/css/style.css`** —— 原生 JS（无框架、无打包器）。`app.js` 用 IIFE 持有模块状态（`pdmFiles`、`selectedTableKey`、`searchQuery`）。渲染三栏：左侧表树（按来源文件分组）、中间字段表、右侧键与索引。
- **`frontend/js/table-find.js`** —— 表内查找（Ctrl+F）的纯逻辑模块（`normalizeQuery` / `columnText` / `columnMatches`），不依赖 DOM，浏览器下挂到 `window.PDMTableFind`，Node 下可 `require` 做单元测试。表内查找状态（`tableFindOpen` / `tableFindQuery` / `tableFindRowIndex`）与顶部全局搜索（`searchQuery`）相互独立；表内查找激活时，字段表用查找词过滤行并高亮，非命中行加 `find-hidden`，当前行加 `find-current`。
- **`update_check_core.js`** —— 版本比较纯逻辑（`normalizeVersion` / `compareVersions` / `isNewerVersion`），主进程 `check-update` 用它把 GitHub `releases/latest` 的 `tag_name` 与 `app.getVersion()` 比较；无 Electron 依赖，可在 Node 中单测。

### IPC 通信契约（渲染进程 ↔ 主进程）

| 通道 | 方向 | 作用 |
|---|---|---|
| `open-file-dialog` | 渲染 → 主 | 弹出系统打开对话框，返回路径数组（支持多选） |
| `parse-pdm` | 渲染 → 主 | 解析单个 `.pdm` 路径，返回 `{ tables, count }` |
| `show-export-dialog` | 渲染 → 主 | 弹出保存对话框，返回路径 |
| `export-data` | 渲染 → 主 | 将表数据数组以 JSON 写入指定路径 |
| `save-pdm-paths` | 渲染 → 主 | 持久化最近的文件路径（每次解析后自动调用） |
| `load-pdm-paths` | 渲染 → 主 | 启动时恢复路径，渲染进程再并行重新解析 |
| `clear-cache` | 渲染 → 主 | 清空解析结果缓存 |
| `open-external` | 渲染 → 主 | 在系统浏览器打开本项目 GitHub 首页或 Release 页面；主进程 `isAllowedExternalUrl` 白名单只放行仓库首页、`releases/latest` 与本仓库的 Release tag 页面（窗口本身禁止新窗口与外部导航） |
| `check-update` | 渲染 → 主 | 请求 GitHub `releases/latest`（`net.fetch`，8s 超时，成功结果缓存 30 分钟），返回 `{ ok, currentVersion, latestVersion, hasUpdate, releaseUrl, releaseName, publishedAt, notes }`；失败返回 `{ ok:false, error }`，不抛异常 |

### PDM XML 解析时遇到的特殊情况

PowerDesigner 导出的 `.pdm` 是带命名空间前缀（`o:`、`a:`、`c:`）的 XML，老版本或简化导出则不带前缀。所有字段查找都使用**候选键数组**（`NAME_KEYS`、`CODE_KEYS`、`DATATYPE_KEYS` 等）按顺序尝试，同一个解析器能同时处理两种格式。

字段类型常以 `"varchar(50)"` 形式出现；解析器会拆分成 `type` + `length` + 可选 `precision`。是否可空根据 PowerDesigner 版本分两种：新版用 `Column.Mandatory`（兼容 `a:`/`o:`/无前缀，`1` = 必填），老版用 `AllowNull`（`Y`/`N`）。主键 / 外键的判断是通过把 Key 的 `ObjectID`/`@_Id`/`@_Ref` 与 `c:PrimaryKey` 引用的 Key 匹配来确定的，而不是看元素名称。XML 解析关闭了自动类型推断以保真文本，编码支持 UTF-16LE/BE（含无 BOM 嗅探）与 GB18030。

新增字段时，请遵循同样的 `*_KEYS` 候选数组模式，不要硬编码单一命名空间。

## 开发约定

- **没有打包器 / 没有转译器。** 渲染进程是直接通过 `<script src>` 加载的原生 ES2020 JS。新增渲染代码放到 `frontend/js/` 并在 `index.html` 中引用。
- **渲染进程禁止 require Node 模块。** 所有 Node 能力都必须通过 `pdmAPI` 走 IPC。新增 IPC 通道的流程：先在 `main.js` 加 handler → 再到 `preload.js` 暴露方法 → 最后在 `app.js` 调用。
- **表内查找与全局搜索分离。** `Ctrl+F`（macOS 为 `Cmd+F`）在 `document` 捕获阶段拦截，仅在已选中表时打开表内查找栏；未选表时提示先选表。新增字段搜索范围请改 `frontend/js/table-find.js#columnText`，并在 `tests/table-find.test.js` 补用例。
- **更新提醒只做提示。** 渲染进程启动约 1.5s 后调用 `pdmAPI.checkUpdate()`，有新版时显示 `#updateBanner`；「查看更新」用 `openExternal(result.releaseUrl)` 打开 Release 页面，顶栏 GitHub 按钮仍用 `GITHUB_URL` 打开仓库首页。不要放宽 `main.js#isAllowedExternalUrl` 白名单；不要引入自动下载/静默安装。用户忽略的版本记在 `localStorage` 的 `pdm-reader-dismissed-update`。
- **`contextIsolation: true`。** `pdmAPI` 中传递的所有值都必须能被 JSON 克隆，不能传不可序列化的对象。
- **需要忽略的目录：** `dist/`、`release_v11/`、`node_modules/`。`electron-builder` 通过 `package.json#build.files` 已经自动排除了这些目录，不要删除那几个 glob。
- **中文界面文案** 是有意为之（面向中文用户）。`<html lang="zh-CN">` 和 Google Fonts（IBM Plex Sans + JetBrains Mono）的引用要保留。
- **主题通过 CSS 属性切换**（`<html data-theme="dark">`），用 `localStorage` 的键 `pdm-reader-theme` 持久化。新增主题相关样式时，在 `style.css` 中同时写 `:root` 和 `[data-theme="dark"]` 两套规则。

## 构建产物

- `dist/PDM Reader Setup 1.5.0.exe` —— NSIS 安装包（用户可选择安装目录，见 `package.json#build.nsis`）。
- `dist/win-unpacked/PDM Reader.exe` —— 独立可执行文件，无需安装（用于快速测试）。

应用 ID：`com.pdm-reader.app`。产品名：`PDM Reader`。
