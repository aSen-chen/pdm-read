# PDM Reader

[![GitHub release](https://img.shields.io/github/v/release/aSen-chen/pdm-read)](https://github.com/aSen-chen/pdm-read/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

一个基于 **Electron** 的桌面应用，用来打开和浏览 PowerDesigner 的 `.pdm`（物理数据模型）文件。

解析 XML 后，在三栏界面中展示 **表 / 字段 / 键 / 索引**，支持全局搜索、当前表内 `Ctrl+F` 查找、多文件同时加载，以及导出为 JSON。

> 无需安装 PowerDesigner 即可查看数据模型结构。

## 下载与安装

前往 [GitHub Releases](https://github.com/aSen-chen/pdm-read/releases/latest) 下载最新版本的 Windows 安装包：

- **`PDM-Reader-Setup-<version>.exe`** —— NSIS 安装包（Windows x64），双击安装，可自选安装目录
- 也可以从源码运行（见[快速开始](#快速开始)），或用 `npm run build:dir` 构建免安装的绿色版

> 安装包仅提供 Windows x64 版本；源码可在 macOS / Linux 上开发运行。

## 界面预览

![PDM Reader 界面预览](docs/preview.png)

> 截图使用演示数据，展示表内查找「订单」命中 3 个字段时的界面。

## 功能特性

- **多文件加载** —— 一次性打开多个 `.pdm`，左侧树按来源文件分组
- **三栏浏览** —— 左：表树；中：字段列表；右：键与索引
- **全局搜索** —— 在表名、字段名、注释间快速过滤
- **表内查找（Ctrl+F）** —— 选中表后按 `Ctrl+F`（或点表头「查找字段」），在当前表的字段名、代码、类型、长度、精度、默认值、注释及 PK/FK 标记中查找；不命中的字段行自动隐藏，命中处高亮，`Enter` / `Shift+Enter` 在命中字段间循环跳转，`Esc` 关闭并恢复全部字段
- **GitHub 链接** —— 顶栏的 GitHub 按钮在系统默认浏览器中打开本项目首页，方便查看源码与点 Star
- **更新提醒** —— 启动后异步检查 GitHub 最新 Release，有新版本时在顶部显示提示条；点「查看更新」在系统浏览器打开 Release 页面。仅提醒，不自动下载安装；同一版本忽略后不再提示
- **导出 JSON** —— 把解析结果导出为结构化 JSON，便于二次处理
- **会话恢复** —— 自动记住上次打开的文件路径，下次启动自动重新解析
- **深色/浅色主题** —— 通过 `<html data-theme>` 切换，偏好持久化到 `localStorage`
- **兼容新旧格式** —— 同时支持带命名空间前缀（`o:` / `a:` / `c:`）与不带前缀的 PDM XML

## 键盘快捷键

| 快捷键 | 作用 |
|---|---|
| `Ctrl+F`（macOS：`Cmd+F`） | 在当前表中打开查找栏；未选中表时提示先选择一张表 |
| `Enter` / `Shift+Enter` | 跳转到下一个 / 上一个命中字段（循环） |
| `Esc` | 关闭表内查找栏，恢复显示全部字段 |
| 顶部搜索框 `Enter` | 执行全局搜索（按表名、字段名、注释过滤左侧表树） |

## 更新提醒

应用启动约 1.5 秒后异步请求 GitHub 最新 Release（`releases/latest`），按语义化版本与当前版本比较：

- **查看更新**：在系统默认浏览器中打开该 Release 页面；顶栏的 GitHub 按钮仍然打开仓库首页，两者是不同链接
- **忽略（×）**：记住被忽略的版本，同一版本不再提示；出现更新的版本时会重新提示
- **仅提醒**：不会自动下载或执行安装包；离线、超时或 GitHub API 限流时静默跳过，不影响正常使用
- 成功结果在主进程缓存 30 分钟，避免频繁请求触发 GitHub 未认证 API 限流（60 次/小时/IP）

## 技术栈

| 层次 | 技术 |
|---|---|
| 桌面外壳 | Electron 33 |
| 主进程 | Node.js（`main.js`，所有 `ipcMain.handle` 处理器） |
| 渲染进程 | 原生 ES2020 JS，无框架、无打包器、无转译器 |
| XML 解析 | `fast-xml-parser` 5.x |
| 打包 | `electron-builder` 24（Windows x64 / NSIS） |

## 快速开始

### 环境要求

- **Node.js** 18 或更高版本
- **Windows**（打包目标为 Windows x64；开发运行在 macOS/Linux 亦可）
- 当前版本：**1.5.0**（2026-12-31）

### 安装与运行

```bash
# 1. 安装依赖（.npmrc 已配置 npmmirror 镜像加速）
npm install

# 2. 开发模式运行（自动打开 DevTools）
npm run dev

# 3. 或直接运行（不开 DevTools）
npm start
```

### 打包

```bash
# 构建 Windows x64 NSIS 安装包 → dist/
npm run build

# 只构建解压目录（更快，不打安装包）→ dist/win-unpacked/
npm run build:dir

# 输出安装包大小与 SHA-256
npm run verify:release
```

Windows 下也可直接双击 `build.bat`，它会依次执行安装与打包。

产物位置：

- `dist/PDM Reader Setup <version>.exe` —— NSIS 安装包，可选择安装目录
- `dist/win-unpacked/PDM Reader.exe` —— 免安装可执行文件

## 项目结构

```
pdm-read/
├── main.js                  # Electron 主进程：窗口生命周期 + IPC 处理器
├── preload.js               # contextBridge 暴露 window.pdmAPI
├── pdm_parser.js            # 纯同步解析模块（fast-xml-parser + 递归遍历）
├── pdm_pool.js              # 解析工作线程池调度
├── pdm_worker.js            # 工作线程入口
├── pdm_cache.js             # 解析结果缓存
├── pdm_cache_core.js        # 缓存核心逻辑
├── pdm_cache_worker.js      # 缓存工作线程
├── update_check_core.js     # 版本比较纯逻辑（更新提醒用，可在 Node 中单测）
├── scripts/                 # 跨平台启动、语法检查、发布校验脚本
├── tests/                   # node:test 回归测试（不进入安装包）
├── docs/
│   └── preview.png          # README 界面截图
├── frontend/
│   ├── index.html           # 三栏界面骨架
│   ├── css/style.css        # 样式（含深色主题）
│   ├── js/table-find.js     # 表内查找纯逻辑（字段匹配，可在 Node 中单测）
│   └── js/app.js            # 渲染逻辑（IIFE 持有模块状态）
├── build.bat                # Windows 一键构建脚本
├── package.json             # 依赖与 electron-builder 配置
└── requirements.txt         # 历史遗留空文件（解析全在 Node.js）
```

### 架构说明

```
┌───────────────────┐   IPC (ipcMain.handle)   ┌─────────────────────┐
│   渲染进程         │ ◄──────────────────────► │   主进程 main.js     │
│   frontend/       │    window.pdmAPI         │                     │
│   (原生 JS/CSS)   │    (preload.js)          │  ┌───────────────┐  │
└───────────────────┘                          │  │ 解析 worker 池 │  │
                                               │  │ pdm_pool.js   │  │
                                               │  │ pdm_worker.js │  │
                                               │  └───────┬───────┘  │
                                               │          │          │
                                               │  ┌───────▼───────┐  │
                                               │  │ pdm_parser.js │  │
                                               │  └───────────────┘  │
                                               │  ┌───────────────┐  │
                                               │  │ 缓存 worker    │  │
                                               │  │ pdm_cache*.js │  │
                                               │  └───────────────┘  │
                                               └─────────────────────┘
```

渲染进程开启了 `contextIsolation: true` 与 `nodeIntegration: false`，**只能**通过 `window.pdmAPI` 调用主进程能力，不能直接 `require` Node 模块。主进程不直接解析文件：worker 池限制并发为 `min(4, CPU-1)`，解析结果以 `sourceStat`（解析时读取的 size/mtime）绑定后交给缓存线程；缓存版本为 v3，缓存 key 为路径 + size + mtime，读写都在常驻线程完成。

### IPC 通道一览

| 通道 | 方向 | 作用 |
|---|---|---|
| `open-file-dialog` | 渲染 → 主 | 弹出系统打开对话框，返回路径数组（支持多选） |
| `parse-pdm` | 渲染 → 主 | 解析单个 `.pdm` 路径，返回 `{ tables, count }` |
| `show-export-dialog` | 渲染 → 主 | 弹出保存对话框，返回目标路径 |
| `export-data` | 渲染 → 主 | 将表数据数组以 JSON 写入指定路径 |
| `save-pdm-paths` | 渲染 → 主 | 持久化最近打开的文件路径 |
| `load-pdm-paths` | 渲染 → 主 | 启动时恢复上次的路径列表 |
| `clear-cache` | 渲染 → 主 | 清空解析结果缓存（调试/设置用） |
| `open-external` | 渲染 → 主 | 在系统浏览器中打开本项目 GitHub 首页或 Release 页面（主进程校验 URL 白名单：仓库首页、`releases/latest`、本仓库的 Release tag 页面） |
| `check-update` | 渲染 → 主 | 请求 GitHub 最新 Release 并与当前版本比较，返回 `{ ok, currentVersion, latestVersion, hasUpdate, releaseUrl, ... }` |

## 开发约定

- **没有打包器 / 转译器**：渲染进程通过 `<script src>` 直接加载原生 ES2020。新增渲染代码放到 `frontend/js/` 并在 `index.html` 中引用。`table-find.js` 导出 `window.PDMTableFind`（同时支持 `module.exports` 供 `node:test` 使用），必须先于 `app.js` 加载。
- **渲染进程禁止 require Node 模块**：新增 IPC 通道的流程为 —— `main.js` 加 handler → `preload.js` 暴露方法 → `app.js` 调用。
- **`pdmAPI` 传值必须可 JSON 克隆**：因 `contextIsolation: true`，不可传不可序列化对象。
- **PDM 字段查找使用候选键数组**（`NAME_KEYS`、`CODE_KEYS`、`DATATYPE_KEYS` 等），按顺序尝试以兼容不同命名空间格式。新增字段请沿用该模式，不要硬编码单一命名空间。
- **中文界面文案是有意为之**（面向中文用户）。
- **主题样式需同时写 `:root` 与 `[data-theme="dark"]` 两套规则**。
- **测试与检查**：`npm test` 运行 `node:test` 回归（解析器、缓存核心、缓存 worker 状态机、表内查找纯逻辑、版本比较、`open-external` 白名单与 `check-update`、界面装配）；`npm run check` 做 JS 语法门禁。尚未配置 lint/格式化工具。
- **解析结果保真**：解析器关闭了标签/属性自动类型推断，所有字段值按原始文本保留；缓存写回前会核对源文件 stat 未变化。

## 关于 PDM 解析的几个细节

- PowerDesigner 导出的 `.pdm` 是带命名空间前缀（`o:`、`a:`、`c:`）的 XML，老版本或简化导出则不带前缀；解析器用候选键数组同时兼容两者。
- 字段类型常以 `varchar(50)` 形式出现，会被拆分为 `type` + `length` + 可选 `precision`。
- 是否可空按版本区分：新版用 `Column.Mandatory`（兼容 `a:` / `o:` / 无前缀；`1` = 必填），老版用 `AllowNull`（`Y`/`N`）。
- XML 编码支持 UTF-8、GBK/GB18030、UTF-16LE/BE（含无 BOM 嗅探）；中文文件名/注释不会因编码回退而静默变成空表。
- 主键/外键通过把 Key 的 `ObjectID`/`@_Id`/`@_Ref` 与 `c:PrimaryKey` 引用的 Key 匹配来判定，**而不是**看元素名称。

## 许可证

[MIT](LICENSE)
