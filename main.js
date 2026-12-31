const { app, BrowserWindow, ipcMain, dialog, shell, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { parsePDMWithMeta } = require('./pdm_parser');
const { parseInWorker } = require('./pdm_pool');
const { loadCachedTables, saveCachedTables, clearCache } = require('./pdm_cache');
const { normalizeVersion, isNewerVersion } = require('./update_check_core');

// 外部链接白名单：只允许打开本项目 GitHub 首页与 Release 页面。
// 首页用于顶栏 GitHub 按钮；Release 页面用于「发现新版本」提示里的查看更新。
const PROJECT_GITHUB_URL = 'https://github.com/aSen-chen/pdm-read';
const RELEASES_LATEST_URL = PROJECT_GITHUB_URL + '/releases/latest';
const RELEASE_TAG_URL_RE = /^https:\/\/github\.com\/aSen-chen\/pdm-read\/releases\/tag\/v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const LATEST_RELEASE_API_URL = 'https://api.github.com/repos/aSen-chen/pdm-read/releases/latest';
const UPDATE_CHECK_TIMEOUT_MS = 8000;
const UPDATE_CHECK_TTL_MS = 30 * 60 * 1000;

function isAllowedReleaseUrl(url) {
    return typeof url === 'string' &&
        (url === RELEASES_LATEST_URL || RELEASE_TAG_URL_RE.test(url));
}

function isAllowedExternalUrl(url) {
    return url === PROJECT_GITHUB_URL || isAllowedReleaseUrl(url);
}

let mainWindow;

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1280,
        height: 800,
        minWidth: 900,
        minHeight: 600,
        title: 'PDM Reader',
        autoHideMenuBar: true,
        backgroundColor: '#f6f8fa',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
        },
    });

    mainWindow.loadFile(path.join(__dirname, 'frontend', 'index.html'));
    // 只展示本地页面：拒绝新窗口，并阻止导航到外部 URL。
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    mainWindow.webContents.on('will-navigate', (event, url) => {
        if (!url.startsWith('file://')) event.preventDefault();
    });

    if (process.env.NODE_ENV === 'development') {
        mainWindow.webContents.openDevTools();
    }
}

// ============================================
// GPU 合成模式
// 远程控制软件（GameViewer/ToDesk/向日葵等）的虚拟显卡驱动会钩住桌面合成，
// 在其截屏/编码瞬间挂起应用 GPU 合成器，造成 4~10 秒级画面冻结（实测取证）。
// 检测到此类驱动在运行时，默认禁用 GPU 合成规避；也可用环境变量强制指定：
//   PDM_FORCE_GPU=1  强制启用（默认行为，画面走 GPU 合成）
//   PDM_FORCE_GPU=0  强制禁用（软件渲染，远程环境推荐）
// ============================================
// 检测结果缓存（userData/gpu-check.json，24h 有效）：tasklist 是启动关键路径上的
// 同步子进程调用，每次启动都跑会白白拉长白屏时间；远程软件的安装/运行状态变化低频，
// 结果缓存一天足够，且随时可用 PDM_FORCE_GPU 环境变量强制覆盖。
const GPU_CHECK_TTL_MS = 24 * 60 * 60 * 1000;

function gpuCheckCachePath() {
    try {
        return path.join(app.getPath('userData'), 'gpu-check.json');
    } catch (_e) {
        return null; // userData 不可用（极少见）时退化为每次都检测
    }
}

function readGpuCheckCache() {
    const file = gpuCheckCachePath();
    if (!file) return null;
    try {
        const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
        if (typeof data.detected === 'boolean' &&
            typeof data.ts === 'number' &&
            Date.now() - data.ts < GPU_CHECK_TTL_MS) {
            return data.detected;
        }
    } catch (_e) { /* 无缓存/损坏：当作未缓存 */ }
    return null;
}

function writeGpuCheckCache(detected) {
    const file = gpuCheckCachePath();
    if (!file) return;
    // 异步写，不阻塞启动；失败无所谓（下次重新检测）
    fs.promises.writeFile(file, JSON.stringify({ detected, ts: Date.now() }), 'utf-8').catch(() => { });
}

function detectRemoteSoftwareSync() {
    // 匹配进程名（不带 .exe 后缀）：服务进程 GameViewerService.exe 等
    // 也必须命中——之前精确匹配 'gameviewer.exe' 在主界面进程未开时漏判，
    // 规避时开时关，表现为"时卡时不卡"。
    try {
        const { execSync } = require('child_process');
        const out = execSync('tasklist /FO CSV /NH', { encoding: 'utf8', timeout: 2000, windowsHide: true });
        const remoteProcs = ['gameviewer', 'todesk', 'sunloginclient', 'oray', 'teamviewer', 'anydesk', 'rustdesk'];
        const lower = out.toLowerCase();
        return remoteProcs.some(p => lower.includes(p));
    } catch (_e) {
        return false; // 检测失败不改变默认行为
    }
}

function shouldDisableGpuCompositing() {
    const env = process.env.PDM_FORCE_GPU;
    if (env === '0') return true;
    if (env === '1') return false;
    // 自动检测：存在已知远程控制/虚拟显示进程时禁用。
    const cached = readGpuCheckCache();
    if (cached !== null) return cached;
    const detected = detectRemoteSoftwareSync();
    writeGpuCheckCache(detected);
    return detected;
}

if (shouldDisableGpuCompositing()) {
    console.log('[PDM] 检测到远程控制/虚拟显示软件，禁用 GPU 合成以避免串流钩子导致的画面冻结');
    process.env.PDM_GPU_DETECTED = '1'; // 供 preload 标记诊断信息
    app.disableHardwareAcceleration();
}

// IME 兼容（对所有环境启用）：Chromium 的 TSF 输入管线与微软拼音/五笔存在
// 已知的数秒级阻塞问题（焦点切换后首次激活 IME 时同步等待，crbug 跟踪多年）。
// 冻结取证：phase=渲染函数全部完成、9 行小表、软件渲染模式依旧 4~10 秒冻结，
// 且全部发生在"点击页面元素 → 聚焦搜索框输入"的焦点切换场景。
// 禁用 TSF 走旧 IMM32 路径绕开；同时关闭拼写检查服务（CJK 下 Hunspell 长任务问题）。
// 注意 appendSwitch 同名会覆盖，特性用逗号合并为一次调用。
app.commandLine.appendSwitch('disable-features', 'TSFImeSupport,SpellCheckService');

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
    }
});

// ============================================
// IPC Handlers
// ============================================

ipcMain.handle('open-file-dialog', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        title: '打开 PDM 文件',
        filters: [
            { name: 'PDM Files', extensions: ['pdm'] },
            { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile', 'multiSelections'],
    });

    if (result.canceled || result.filePaths.length === 0) {
        return null;
    }

    return result.filePaths;
});

ipcMain.handle('parse-pdm', async (_event, filePath, opts) => {
    const t0 = Date.now();
    const force = !!(opts && opts.force);

// 1) 缓存优先：文件未变化（路径+大小+mtime 一致）时直接反序列化，毫秒级返回
    if (!force) {
        const hit = await loadCachedTables(filePath);
        if (hit) {
            console.log('[PDM] cache hit:', filePath, hit.tables.length, 'tables');
            return { tables: hit.tables, count: hit.tables.length, cached: true, durationMs: Date.now() - t0 };
        }
    }

    // 2) 未命中 → worker 线程解析（主进程不阻塞，多文件可并行）
    try {
        const { tables, durationMs, sourceStat } = await parseInWorker(filePath);
        // 3) 异步写缓存；失败静默，绝不影响主流程
        saveCachedTables(filePath, tables, sourceStat);
        console.log('[PDM] parsed in worker:', filePath, tables.length, 'tables in', durationMs, 'ms');
        return { tables, count: tables.length, cached: false, durationMs: Date.now() - t0 };
    } catch (err) {
        console.error('[PDM] Worker parse failed:', err.message);
        // 兜底：worker 异常时退回主进程同步解析，保证功能可用（性能退化为旧版水平）
        try {
            const { tables, sourceStat } = parsePDMWithMeta(filePath);
            saveCachedTables(filePath, tables, sourceStat);
            return { tables, count: tables.length, cached: false, durationMs: Date.now() - t0, fallback: true };
        } catch (err2) {
            throw new Error(`解析失败: ${err2.message}`);
        }
    }
});

ipcMain.handle('save-pdm-paths', async (_event, paths) => {
    try {
        const savePath = path.join(app.getPath('userData'), 'pdm-paths.json');
        fs.writeFileSync(savePath, JSON.stringify(paths, null, 2), 'utf-8');
        return { success: true };
    } catch (err) {
        return { success: false, error: err.message };
    }
});

ipcMain.handle('load-pdm-paths', async () => {
    try {
        const savePath = path.join(app.getPath('userData'), 'pdm-paths.json');
        if (!fs.existsSync(savePath)) return [];
        const data = fs.readFileSync(savePath, 'utf-8');
        return JSON.parse(data);
    } catch (err) {
        return [];
    }
});

ipcMain.handle('clear-cache', async () => clearCache());

// 在系统默认浏览器中打开项目 GitHub 首页或 Release 页面。
// 窗口本身禁止新窗口与外部导航，所以渲染进程必须走这里；
// 严格白名单校验 URL，避免该通道被用来打开任意外部地址。
ipcMain.handle('open-external', async (_event, url) => {
    if (!isAllowedExternalUrl(url)) {
        return { success: false, error: '不支持的外部链接' };
    }
    try {
        await shell.openExternal(url);
        return { success: true };
    } catch (err) {
        return { success: false, error: err.message };
    }
});

// 查询 GitHub 最新 Release 并与当前版本比较。
// 只做「提醒」：不下载、不执行任何文件；失败（离线/超时/限流）返回 ok:false，由界面静默处理。
// 成功结果在内存中缓存 30 分钟，避免频繁请求触发 GitHub 未认证限流（60 次/小时/IP）。
let updateCheckCache = null; // { at, payload }

async function fetchLatestReleaseInfo() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPDATE_CHECK_TIMEOUT_MS);
    try {
        const response = await net.fetch(LATEST_RELEASE_API_URL, {
            headers: {
                'Accept': 'application/vnd.github+json',
                'User-Agent': 'PDM-Reader/' + app.getVersion(),
            },
            signal: controller.signal,
        });
        if (!response.ok) throw new Error('GitHub API HTTP ' + response.status);
        const data = await response.json();
        if (!data || typeof data.tag_name !== 'string' || !data.tag_name) {
            throw new Error('版本信息格式异常');
        }
        const currentVersion = normalizeVersion(app.getVersion());
        const latestVersion = normalizeVersion(data.tag_name);
        const releaseUrl = isAllowedReleaseUrl(data.html_url) ? data.html_url : RELEASES_LATEST_URL;
        return {
            ok: true,
            currentVersion,
            latestVersion,
            hasUpdate: isNewerVersion(latestVersion, currentVersion),
            releaseUrl,
            releaseName: typeof data.name === 'string' && data.name ? data.name : data.tag_name,
            publishedAt: typeof data.published_at === 'string' ? data.published_at : '',
            notes: typeof data.body === 'string' ? data.body.slice(0, 4000) : '',
        };
    } finally {
        clearTimeout(timer);
    }
}

ipcMain.handle('check-update', async (_event, opts) => {
    const force = !!(opts && opts.force);
    if (!force && updateCheckCache && Date.now() - updateCheckCache.at < UPDATE_CHECK_TTL_MS) {
        return updateCheckCache.payload;
    }
    try {
        const payload = await fetchLatestReleaseInfo();
        updateCheckCache = { at: Date.now(), payload };
        return payload;
    } catch (err) {
        const error = err && err.name === 'AbortError'
            ? '检查更新超时'
            : ((err && err.message) || '检查更新失败');
        return { ok: false, error };
    }
});

ipcMain.handle('export-data', async (_event, tables, exportPath) => {
    try {
        if (!Array.isArray(tables)) throw new Error('导出数据必须是表数组');
        if (typeof exportPath !== 'string' || !exportPath) throw new Error('导出路径无效');
        const jsonContent = JSON.stringify(tables, null, 2);
        fs.writeFileSync(exportPath, jsonContent, 'utf-8');
        return { success: true, filePath: exportPath };
    } catch (err) {
        throw new Error(`导出失败: ${err.message}`);
    }
});

ipcMain.handle('show-export-dialog', async () => {
    const result = await dialog.showSaveDialog(mainWindow, {
        title: '导出 PDM 数据',
        filters: [
            { name: 'JSON Files', extensions: ['json'] },
            { name: 'All Files', extensions: ['*'] },
        ],
        defaultPath: 'pdm_export.json',
    });

    if (result.canceled || !result.filePath) {
        return null;
    }

    return result.filePath;
});
