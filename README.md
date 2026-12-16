# PDM Reader

一个基于 **Electron** 的桌面应用，用来打开和浏览 PowerDesigner 的 `.pdm`（物理数据模型）文件。

解析 XML 后，在三栏界面中展示 **表 / 字段 / 键 / 索引**，支持关键字搜索、多文件同时加载，以及导出为 JSON。

> 无需安装 PowerDesigner 即可查看数据模型结构。

---

## 功能特性

- **多文件加载** —— 一次性打开多个 `.pdm`，左侧树按来源文件分组
- **三栏浏览** —— 左：表树；中：字段列表；右：键与索引
- **全局搜索** —— 在表名、字段名、注释间快速过滤
- **导出 JSON** —— 把解析结果导出为结构化 JSON，便于二次处理
- **会话恢复** —— 自动记住上次打开的文件路径，下次启动自动重新解析
- **深色/浅色主题** —— 通过 `<html data-theme>` 切换，偏好持久化到 `localStorage`
- **兼容新旧格式** —— 同时支持带命名空间前缀（`o:` / `a:` / `c:`）与不带前缀的 PDM XML

## 界面预览

```
┌─────────────┬──────────────────────┬─────────────────┐
│  表树        │   字段列表            │   键与索引       │
│  (按文件分组) │  名称/代码/类型/长度   │  主键/外键/索引   │
└─────────────┴──────────────────────┴─────────────────┘
```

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
- 当前版本：**1.3.0**（2026-12-16）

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
├── scripts/                 # 跨平台启动、语法检查、发布校验脚本
├── tests/                   # node:test 回归测试（不进入安装包）
├── frontend/
│   ├── index.html           # 三栏界面骨架
│   ├── css/style.css        # 样式（含深色主题）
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

## 开发约定

- **没有打包器 / 转译器**：渲染进程通过 `<script src>` 直接加载原生 ES2020。新增渲染代码放到 `frontend/js/` 并在 `index.html` 中引用。
- **渲染进程禁止 require Node 模块**：新增 IPC 通道的流程为 —— `main.js` 加 handler → `preload.js` 暴露方法 → `app.js` 调用。
- **`pdmAPI` 传值必须可 JSON 克隆**：因 `contextIsolation: true`，不可传不可序列化对象。
- **PDM 字段查找使用候选键数组**（`NAME_KEYS`、`CODE_KEYS`、`DATATYPE_KEYS` 等），按顺序尝试以兼容不同命名空间格式。新增字段请沿用该模式，不要硬编码单一命名空间。
- **中文界面文案是有意为之**（面向中文用户）。
- **主题样式需同时写 `:root` 与 `[data-theme="dark"]` 两套规则**。
- **测试与检查**：`npm test` 运行 `node:test` 回归（解析、缓存核心、缓存 worker 状态机）；`npm run check` 做 JS 语法门禁。尚未配置 lint/格式化工具。
- **解析结果保真**：解析器关闭了标签/属性自动类型推断，所有字段值按原始文本保留；缓存写回前会核对源文件 stat 未变化。

## 关于 PDM 解析的几个细节

- PowerDesigner 导出的 `.pdm` 是带命名空间前缀（`o:`、`a:`、`c:`）的 XML，老版本或简化导出则不带前缀；解析器用候选键数组同时兼容两者。
- 字段类型常以 `varchar(50)` 形式出现，会被拆分为 `type` + `length` + 可选 `precision`。
- 是否可空按版本区分：新版用 `Column.Mandatory`（兼容 `a:` / `o:` / 无前缀；`1` = 必填），老版用 `AllowNull`（`Y`/`N`）。
- XML 编码支持 UTF-8、GBK/GB18030、UTF-16LE/BE（含无 BOM 嗅探）；中文文件名/注释不会因编码回退而静默变成空表。
- 主键/外键通过把 Key 的 `ObjectID`/`@_Id`/`@_Ref` 与 `c:PrimaryKey` 引用的 Key 匹配来判定，**而不是**看元素名称。

## 许可证

[MIT](LICENSE)
