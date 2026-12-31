const { contextBridge, ipcRenderer } = require('electron');

// GPU 模式标记：冻结诊断器记录时区分渲染模式（验证远程软件规避是否生效）
// remote-detect = 主进程检测到远程控制软件并禁用了硬件加速
// software-forced = 环境变量 PDM_FORCE_GPU=0 强制软件渲染
// gpu = 默认硬件加速
contextBridge.exposeInMainWorld('PDM_GPU_MODE',
    process.env.PDM_FORCE_GPU === '0' ? 'software-forced'
        : process.env.PDM_GPU_DETECTED === '1' ? 'remote-detect'
            : 'gpu');

contextBridge.exposeInMainWorld('pdmAPI', {
    openFile: () => ipcRenderer.invoke('open-file-dialog'),

    parsePDM: (filePath, opts) => ipcRenderer.invoke('parse-pdm', filePath, opts),

    exportData: (tables) =>
        ipcRenderer.invoke('show-export-dialog').then((exportPath) => {
            if (!exportPath) return { success: false, error: '用户取消' };
            return ipcRenderer.invoke('export-data', tables, exportPath);
        }),

    savePDMPaths: (paths) => ipcRenderer.invoke('save-pdm-paths', paths),

    loadPDMPaths: () => ipcRenderer.invoke('load-pdm-paths'),

    clearCache: () => ipcRenderer.invoke('clear-cache'),

    // 仅用于打开本项目 GitHub 首页或 Release 页面（主进程侧有 URL 白名单）
    openExternal: (url) => ipcRenderer.invoke('open-external', url),

    // 查询 GitHub 最新 Release 并与当前版本比较（主进程侧完成网络请求与版本比较）
    checkUpdate: (opts) => ipcRenderer.invoke('check-update', opts),
});
