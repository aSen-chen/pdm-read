// ============================================
// PDM Reader — Frontend Logic
// ============================================

(function () {
    'use strict';

    // State
    let pdmFiles = [];              // [{ id, fileName, filePath, expanded, tables }]
    let nextFileId = 0;
    let selectedTableKey = null;    // 'fileId|tableIndex' — unique key for selected table
    let searchQuery = '';

    // 本项目 GitHub 首页（与 index.html 中链接、main.js 白名单保持一致）
    const GITHUB_URL = 'https://github.com/aSen-chen/pdm-read';

    // DOM refs
    const dom = {
        searchInput: document.getElementById('searchInput'),
        searchClear: document.getElementById('searchClear'),
        btnSearch: document.getElementById('btnSearch'),
        btnOpen: document.getElementById('btnOpen'),
        btnExport: document.getElementById('btnExport'),
        btnGithub: document.getElementById('btnGithub'),
        btnTableFind: document.getElementById('btnTableFind'),
        tableFindBar: document.getElementById('tableFindBar'),
        tableFindInput: document.getElementById('tableFindInput'),
        tableFindCount: document.getElementById('tableFindCount'),
        tableFindPrev: document.getElementById('tableFindPrev'),
        tableFindNext: document.getElementById('tableFindNext'),
        tableFindClose: document.getElementById('tableFindClose'),
        updateBanner: document.getElementById('updateBanner'),
        updateBannerText: document.getElementById('updateBannerText'),
        updateBannerView: document.getElementById('updateBannerView'),
        updateBannerClose: document.getElementById('updateBannerClose'),
        fileInfo: document.getElementById('fileInfo'),
        tableTree: document.getElementById('tableTree'),
        tableCount: document.getElementById('tableCount'),
        tableDetail: document.getElementById('tableDetail'),
        columnCount: document.getElementById('columnCount'),
        keysIndexes: document.getElementById('keysIndexes'),
        statusTables: document.getElementById('statusTables'),
        statusColumns: document.getElementById('statusColumns'),
        statusKeys: document.getElementById('statusKeys'),
    };

    // ============================================
    // Event Listeners
    // ============================================

    dom.btnOpen.addEventListener('click', async () => {
        if (!window.pdmAPI) return;

        const paths = await window.pdmAPI.openFile();
        if (!paths) return;

        const filePaths = Array.isArray(paths) ? paths : [paths];
        if (filePaths.length === 0) return;

        showNotification('选中 ' + filePaths.length + ' 个文件，开始解析...');

        let successCount = 0;
        let failCount = 0;
        let cachedCount = 0;
        const t0 = performance.now();

        const settled = await Promise.allSettled(filePaths.map(filePath =>
            window.pdmAPI.parsePDM(filePath).then(result => ({ ok: true, filePath, result }))
        ));
        for (const item of settled) {
            if (item.status === 'fulfilled' && item.value.ok) {
                const { filePath, result } = item.value;
                if (result && result.cached) cachedCount++;
                // 多文件时先批量入栈，最后统一渲染一次，避免每个文件全量重绘
                addParsedFile(result, filePath, {
                    deferRender: filePaths.length > 1,
                    deferSave: true,
                });
                successCount++;
            } else {
                failCount++;
                const filePath = item.status === 'fulfilled' && item.value.filePath;
                console.error('解析失败:', filePath, item.reason && item.reason.message);
            }
        }
        if (successCount > 0) savePaths();

        if (filePaths.length > 1) {
            renderTableTree();
            renderTableDetail();
            renderKeysIndexes();
            updateStatus();
        }

        const elapsed = Math.round(performance.now() - t0);
        if (failCount > 0) {
            showNotification('成功 ' + successCount + ' 个，失败 ' + failCount + ' 个，用时 ' + elapsed + ' ms');
        } else {
            showNotification('加载完成 ' + successCount + ' 个文件' +
                (cachedCount > 0 ? '（' + cachedCount + ' 个命中缓存）' : '') + '，用时 ' + elapsed + ' ms');
        }
    });

    dom.btnExport.addEventListener('click', async () => {
        if (!window.pdmAPI || pdmFiles.length === 0) return;

        const allTables = [];
        pdmFiles.forEach(f => allTables.push(...f.tables));

        try {
            const result = await window.pdmAPI.exportData(allTables);
            if (result.success) {
                showNotification('导出成功: ' + result.filePath);
            } else {
                showNotification('导出失败: ' + (result.error || '未知错误'));
            }
        } catch (err) {
            showNotification('导出失败: ' + err.message);
        }
    });

    /**
     * 手动搜索模式：输入过程零过滤开销，按回车或点「搜索」按钮才执行过滤。
     * （自动实时搜索在大数据量 + 慢机器上即使分片也可能造成输入顿挫，
     *  用户明确要求改为手动触发。）
     */
    let lastQuery = ''; // 上一次执行搜索的查询词，用于判断清空时是否需要恢复

    function runSearch() {
        try {
            searchQuery = dom.searchInput.value.trim().toLowerCase();
            if (searchQuery) {
                applySearchFilter();
            } else if (lastQuery) {
                clearSearchFilter();
            }
            lastQuery = searchQuery;
            // 中间面板高亮跟随本次搜索词刷新（有选中表时）
            if (selectedTableKey) {
                const table = findTableByKey(selectedTableKey);
                if (table && (searchQuery || lastHighlightQuery)) {
                    scheduleDetailHighlightRefresh();
                }
            }
        } catch (err) {
            // 渲染异常不允许中断搜索生命周期
            console.error('搜索渲染异常:', err);
            document.title = '搜索错误: ' + err.message; // 调试可见化
        }
    }

    // 回车触发搜索；Esc 清空并恢复
    dom.searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            dom.searchClear.style.display = dom.searchInput.value ? 'flex' : 'none';
            runSearch();
        } else if (e.key === 'Escape') {
            clearSearchBox();
            dom.searchInput.focus();
        }
    });

    // 输入过程只更新 × 按钮显隐（纯 UI，无任何过滤/渲染开销）
    dom.searchInput.addEventListener('input', () => {
        dom.searchClear.style.display = dom.searchInput.value ? 'flex' : 'none';
    });

    dom.btnSearch.addEventListener('click', () => {
        dom.searchClear.style.display = dom.searchInput.value ? 'flex' : 'none';
        runSearch();
    });

    let detailRefreshPending = false;
    let lastHighlightQuery = '';

    /**
     * 高亮刷新节流：同一时刻最多一次在途刷新，120ms 延迟执行。
     * 刻意不用 requestAnimationFrame：窗口被遮挡/隐藏时 rAF 会被无限推迟，
     * setTimeout 行为在任意窗口状态下稳定。
     */
    function scheduleDetailHighlightRefresh() {
        if (detailRefreshPending) return;
        detailRefreshPending = true;
        setTimeout(() => {
            detailRefreshPending = false;
            window.PDM_PHASE && window.PDM_PHASE.enter('detailHighlightTimeout');
            renderTableDetail();
            lastHighlightQuery = searchQuery;
            window.PDM_PHASE && window.PDM_PHASE.leave();
        }, 120);
    }

    function clearSearchBox() {
        const hadFilter = !!searchQuery || !!lastQuery;
        dom.searchInput.value = '';
        searchQuery = '';
        lastQuery = '';
        dom.searchClear.style.display = 'none';
        // 只要之前处于过滤态就恢复（不能靠“是否有隐藏组”判断：
        // 若上一轮所有组都命中，就没有任何 display:none，但组仍处于展开态）
        if (hadFilter) clearSearchFilter();
    }

    dom.searchClear.addEventListener('click', () => {
        clearSearchBox();
        dom.searchInput.focus();
    });

    // ============================================
    // GitHub 项目首页
    // 主进程拒绝新窗口与外部导航，所以点击后走 IPC 交给系统浏览器打开
    // ============================================

    dom.btnGithub.addEventListener('click', async (e) => {
        e.preventDefault();
        if (!window.pdmAPI || !window.pdmAPI.openExternal) return;
        try {
            const result = await window.pdmAPI.openExternal(GITHUB_URL);
            if (!result || !result.success) {
                showNotification('无法打开 GitHub：' + ((result && result.error) || '未知错误'));
            }
        } catch (err) {
            showNotification('无法打开 GitHub：' + ((err && err.message) || '未知错误'));
        }
    });

    // ============================================
    // 新版本提醒（仅提示，不自动下载安装）
    // 启动后异步查询 GitHub 最新 Release；有新版时显示顶部提示条。
    // 「查看更新」打开 Release 页面，与顶栏 GitHub 按钮的仓库首页是两个不同链接。
    // ============================================

    const UPDATE_DISMISS_KEY = 'pdm-reader-dismissed-update';
    let pendingUpdateVersion = '';
    let pendingReleaseUrl = '';

    function showUpdateBanner(info) {
        if (!info || !info.hasUpdate || !info.latestVersion) return;
        // 同一版本只提示一次：用户点 × 忽略后，下次启动不再打扰；有新版本时再提示
        try {
            if (localStorage.getItem(UPDATE_DISMISS_KEY) === info.latestVersion) return;
        } catch (_e) { /* localStorage 不可用时照常提示 */ }
        pendingUpdateVersion = info.latestVersion;
        pendingReleaseUrl = info.releaseUrl || '';
        dom.updateBannerText.textContent = '发现新版本 v' + info.latestVersion +
            '（当前 v' + (info.currentVersion || '') + '）';
        dom.updateBanner.hidden = false;
    }

    async function checkForUpdates() {
        if (!window.pdmAPI || !window.pdmAPI.checkUpdate) return;
        try {
            const info = await window.pdmAPI.checkUpdate();
            if (info && info.ok) showUpdateBanner(info);
            // 检查失败（离线/超时/限流）静默处理，不打扰正常使用
        } catch (_err) { /* 静默 */ }
    }

    dom.updateBannerView.addEventListener('click', async () => {
        if (!pendingReleaseUrl || !window.pdmAPI || !window.pdmAPI.openExternal) return;
        try {
            const result = await window.pdmAPI.openExternal(pendingReleaseUrl);
            if (!result || !result.success) {
                showNotification('无法打开 Release 页面：' + ((result && result.error) || '未知错误'));
            }
        } catch (err) {
            showNotification('无法打开 Release 页面：' + ((err && err.message) || '未知错误'));
        }
    });

    dom.updateBannerClose.addEventListener('click', () => {
        dom.updateBanner.hidden = true;
        if (pendingUpdateVersion) {
            try {
                localStorage.setItem(UPDATE_DISMISS_KEY, pendingUpdateVersion);
            } catch (_e) { /* 忽略持久化失败 */ }
        }
    });

    // ============================================
    // 表内查找（Ctrl + F）
    // 只作用于当前打开的表：按字段名/代码/类型/长度/精度/默认值/注释/PK/FK 匹配，
    // 不命中的字段行隐藏，命中处高亮；Enter / Shift+Enter 在命中行间循环跳转。
    // ============================================

    const TableFind = window.PDMTableFind;

    let tableFindOpen = false;
    let tableFindQuery = '';        // 小写归一化后的查询词
    let tableFindRowIndex = 0;      // 当前命中行在全部命中行中的下标
    let tableFindLastFocus = null;  // 打开查找前的焦点，关闭时归还
    let tableFindComposing = false; // 中文输入法组合态：组词过程中不刷新

    function refreshTableFindUi(matchedRows) {
        if (!dom.tableFindCount) return;
        if (!tableFindQuery) {
            dom.tableFindCount.textContent = '';
            dom.tableFindCount.classList.remove('no-match');
            return;
        }
        const total = matchedRows != null
            ? matchedRows
            : dom.tableDetail.querySelectorAll('tbody tr:not(.find-hidden)').length;
        if (total === 0) {
            dom.tableFindCount.textContent = '无匹配';
            dom.tableFindCount.classList.add('no-match');
        } else {
            dom.tableFindCount.textContent = (tableFindRowIndex + 1) + ' / ' + total;
            dom.tableFindCount.classList.remove('no-match');
        }
    }

    function resetTableFindState() {
        tableFindOpen = false;
        tableFindQuery = '';
        tableFindRowIndex = 0;
        tableFindComposing = false;
        dom.tableFindBar.hidden = true;
        dom.tableFindInput.value = '';
        dom.tableFindCount.textContent = '';
        dom.tableFindCount.classList.remove('no-match');
    }

    function openTableFind() {
        if (!findTableByKey(selectedTableKey)) {
            showNotification('请先选择一张表，再使用 Ctrl+F 查找字段');
            return;
        }
        if (!tableFindOpen) tableFindLastFocus = document.activeElement;
        tableFindOpen = true;
        dom.tableFindBar.hidden = false;
        dom.tableFindInput.focus();
        dom.tableFindInput.select();
    }

    function closeTableFind() {
        if (!tableFindOpen && !tableFindQuery) return;
        resetTableFindState();
        if (findTableByKey(selectedTableKey)) renderTableDetail();
        const prev = tableFindLastFocus;
        tableFindLastFocus = null;
        if (prev && prev !== document.body && prev !== dom.tableFindInput &&
            document.contains(prev) && typeof prev.focus === 'function') {
            prev.focus();
        }
    }

    function updateTableFindQuery() {
        tableFindQuery = TableFind.normalizeQuery(dom.tableFindInput.value);
        tableFindRowIndex = 0;
        if (findTableByKey(selectedTableKey)) {
            renderTableDetail();
        } else {
            refreshTableFindUi(0);
        }
    }

    function navigateTableFind(delta) {
        if (!tableFindQuery) return;
        const rows = dom.tableDetail.querySelectorAll('tbody tr:not(.find-hidden)');
        if (rows.length === 0) return;
        tableFindRowIndex = (tableFindRowIndex + delta + rows.length) % rows.length;
        rows.forEach((row, i) => row.classList.toggle('find-current', i === tableFindRowIndex));
        refreshTableFindUi(rows.length);
        rows[tableFindRowIndex].scrollIntoView({ block: 'nearest' });
    }

    dom.tableFindInput.addEventListener('input', () => {
        if (!tableFindComposing) updateTableFindQuery();
    });
    dom.tableFindInput.addEventListener('compositionstart', () => { tableFindComposing = true; });
    dom.tableFindInput.addEventListener('compositionend', () => {
        tableFindComposing = false;
        updateTableFindQuery();
    });
    dom.tableFindInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            navigateTableFind(e.shiftKey ? -1 : 1);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closeTableFind();
        }
    });
    dom.tableFindPrev.addEventListener('click', () => navigateTableFind(-1));
    dom.tableFindNext.addEventListener('click', () => navigateTableFind(1));
    dom.tableFindClose.addEventListener('click', closeTableFind);
    dom.btnTableFind.addEventListener('click', openTableFind);

    // 全局拦截 Ctrl+F（macOS 为 Cmd+F）：选中表时接管为「当前表查找」；
    // 未选表时给出提示，不弹出 Chromium 自带的页面查找框。
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') {
            e.preventDefault();
            openTableFind();
        }
    }, true);

    // ============================================
    // Table Tree 事件委托（绑定一次；整树 innerHTML 重建后无需重绑监听）
    // ============================================

    dom.tableTree.addEventListener('click', (e) => {
        const header = e.target.closest('.file-header');
        if (header && dom.tableTree.contains(header)) {
            const id = parseInt(header.dataset.fileId, 10);
            const file = pdmFiles.find(f => f.id === id);
            if (file) {
                file.expanded = !file.expanded;
                // 局部更新：只动这一个文件组的 DOM，不再重建整树
                updateFileGroup(header, file);
            }
            return;
        }
        const item = e.target.closest('.table-item');
        if (item && dom.tableTree.contains(item)) {
            selectTable(item.dataset.tableKey);
        }
    });

    // ============================================
    // File Parsed Handler
    // ============================================

    function addParsedFile(data, filePath, opts) {
        opts = opts || {};
        const fileName = filePath.split(/[\\/]/).pop() || filePath;
        const id = nextFileId++;

        pdmFiles.push({
            id,
            fileName,
            filePath,
            expanded: false,
            tables: data.tables || [],
        });

        // deferRender: 批量恢复时先入栈，最后统一渲染一次
        if (!opts.deferRender) {
            selectedTableKey = null;
            renderTableTree();
            renderTableDetail();
            renderKeysIndexes();
            updateStatus();
        }
        updateFileInfo(fileName);
        dom.btnExport.disabled = false;

        // Persist file paths for session restore
        if (!opts.deferSave) savePaths();
    }

    // ============================================
    // Session Persistence
    // ============================================

    function savePaths() {
        if (window.pdmAPI && window.pdmAPI.savePDMPaths) {
            const paths = pdmFiles.map(f => f.filePath);
            window.pdmAPI.savePDMPaths(paths);
        }
    }

    async function loadSavedPaths() {
        if (!window.pdmAPI || !window.pdmAPI.loadPDMPaths) return;

        const paths = await window.pdmAPI.loadPDMPaths();
        if (!paths || paths.length === 0 || paths.length === pdmFiles.length) return;

        showNotification('正在恢复上次的会话（' + paths.length + ' 个文件）...');

        const t0 = performance.now();

        // 并行解析：主进程侧每个文件走独立 worker 线程，缓存命中的文件毫秒级返回
        const tasks = paths.map((filePath) =>
            window.pdmAPI.parsePDM(filePath)
                .then((result) => ({ ok: true, filePath, result }))
                .catch((err) => {
                    console.warn('跳过无法恢复的文件:', filePath, err && err.message);
                    return { ok: false, filePath };
                })
        );
        const settled = await Promise.all(tasks);

        let cacheHitCount = 0;
        const okItems = settled.filter((r) => {
            if (!r.ok) return false;
            if (r.result && r.result.cached) cacheHitCount++;
            return true;
        });

        // 批量入栈 + 只渲染一次，避免每个文件触发一遍全量重绘
        okItems.forEach(({ filePath, result }) => {
            addParsedFile(result, filePath, { deferRender: true, deferSave: true });
        });
        if (okItems.length > 0) {
            renderTableTree();
            renderTableDetail();
            renderKeysIndexes();
            updateStatus();
            updateFileInfo(okItems[okItems.length - 1].filePath.split(/[\\/]/).pop());
            dom.btnExport.disabled = false;
        }

        // 落盘本次会话实际可用的文件列表（自动跳过已失效/被移动的路径）
        savePaths();

        const elapsed = Math.round(performance.now() - t0);
        const allFromCache = okItems.length > 0 && cacheHitCount === okItems.length;
        showNotification('会话恢复完成：' + okItems.length + '/' + paths.length + ' 个文件' +
            (allFromCache ? '（命中缓存）' : '') + '，用时 ' + elapsed + ' ms');
    }

    // ============================================
    // Render Table Tree (grouped by file)
    // ============================================
    //
    // 懒渲染：折叠的文件组不生成表项 DOM。
    // 现场实测（65 文件 / 1804 表）：默认全折叠时却渲染了 1804 个 .table-item，
    // 占页面 11409/11499 = 99.2% 的节点，且 100% 位于 display:none 组内。
    // 每次重建都让浏览器重新解析/重算样式/重排这近 1.2 万个节点，是渲染层停顿的结构性来源。

    // 每文件排序结果缓存：1804 张表每次重建都重新排序会白白占用主线程
    const sortedTablesCache = new WeakMap();
    const tableIndexCache = new WeakMap();

    function getSortedTables(file) {
        let sorted = sortedTablesCache.get(file);
        if (!sorted) {
            sorted = [...file.tables].sort((a, b) =>
                (a.code || a.name).localeCompare(b.code || b.name)
            );
            sortedTablesCache.set(file, sorted);
        }
        return sorted;
    }

    function getTableIndex(file, table) {
        let indexes = tableIndexCache.get(file);
        if (!indexes) {
            indexes = new Map();
            file.tables.forEach((t, i) => indexes.set(t, i));
            tableIndexCache.set(file, indexes);
        }
        return indexes.get(table);
    }

    function tableItemHtml(file, table) {
        const tableKey = file.id + '|' + getTableIndex(file, table);
        const name = table.name || table.code || 'Unknown';
        const code = table.code || '';
        const active = selectedTableKey === tableKey ? ' active' : '';
        return `
                        <div class="table-item${active}" data-table-key="${escapeHtml(tableKey)}">
                            <span class="table-icon">
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><use href="#i-table"/></svg>
                            </span>
                            <span class="table-name">${escapeHtml(name)}</span>
                            <span class="table-code">${escapeHtml(code)}</span>
                        </div>`;
    }

    function tablesHtml(file) {
        return getSortedTables(file).map((t) => tableItemHtml(file, t)).join('');
    }

    /** 按需把某文件组的表项写入 DOM；已渲染且内容仍然有效则复用
     *  onlyMatching=true 时只写入命中当前搜索词的表项——搜索场景下
     *  未命中的表项即使写入也会被隐藏，纯属浪费节点。
     *  缓存键必须包含搜索词：否则改搜索词后会错误复用上一轮的命中集合。 */
    function ensureTablesRendered(group, file, onlyMatching) {
        const tablesEl = group.querySelector('.file-tables');
        if (!tablesEl) return null;
        const mode = onlyMatching ? 'match:' + searchQuery : 'all';
        if (tablesEl.dataset.rendered === mode) return tablesEl;
        const list = onlyMatching
            ? getSortedTables(file).filter((t) => tableMatchesSearch(t, searchQuery))
            : getSortedTables(file);
        tablesEl.innerHTML = list.map((t) => tableItemHtml(file, t)).join('');
        tablesEl.dataset.rendered = mode;
        return tablesEl;
    }

    /** 释放折叠组的表项节点，避免 DOM 在搜索后长期膨胀 */
    function releaseTablesRendered(group) {
        const tablesEl = group.querySelector('.file-tables');
        if (!tablesEl || tablesEl.dataset.rendered === '0') return;
        tablesEl.innerHTML = '';
        tablesEl.dataset.rendered = '0';
    }

    /** 单个文件组的展开/折叠：局部更新，不再重建整树 */
    function updateFileGroup(header, file) {
        const group = header.parentElement;
        const toggle = header.querySelector('.file-toggle');
        if (toggle) toggle.textContent = file.expanded ? '▼' : '▶';
        const tablesEl = group.querySelector('.file-tables');
        if (!tablesEl) return;
        if (file.expanded) {
            // 搜索态下：命中组只写入命中的表项；若该组在当前词下无命中，
            // 说明是用户主动展开的边缘场景，此时应展示该组全部表项，
            // 而不是渲染出 0 项让面板空白。
            const hasMatch = !searchQuery ||
                getSortedTables(file).some((t) => tableMatchesSearch(t, searchQuery));
            ensureTablesRendered(group, file, !!searchQuery && hasMatch);
            tablesEl.style.display = 'block';
            applyItemVisibility(group, file, !hasMatch);
        } else {
            tablesEl.style.display = 'none';
            releaseTablesRendered(group);
        }
    }

    /** 按当前搜索词刷新某组内表项的可见性
     *  showAll=true 用于「用户主动展开无命中组」：此时不做过滤，全部显示。 */
    function applyItemVisibility(group, file, showAll) {
        const tablesEl = group.querySelector('.file-tables');
        if (!tablesEl || tablesEl.dataset.rendered === '0') return;
        if (!searchQuery || showAll) {
            tablesEl.querySelectorAll('.table-item').forEach(el => { el.style.display = ''; });
            return;
        }
        const byKey = new Map();
        file.tables.forEach((t, index) => byKey.set(file.id + '|' + index, t));
        tablesEl.querySelectorAll('.table-item').forEach(el => {
            const t = byKey.get(el.dataset.tableKey);
            el.style.display = (!t || tableMatchesSearch(t, searchQuery)) ? '' : 'none';
        });
    }

    function renderTableTree() {
        if (pdmFiles.length === 0) {
            dom.tableTree.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">⌘</div>
                    <div class="empty-text">打开 PDM 文件以开始</div>
                    <div class="empty-hint">支持 PowerDesigner 导出的 .pdm 文件</div>
                </div>`;
            dom.tableCount.textContent = '0';
            return;
        }

        let html = '';
        let totalTables = 0;

        pdmFiles.forEach((file) => {
            const sorted = getSortedTables(file);
            totalTables += sorted.length;

            const isExpanded = file.expanded;

            html += `
                <div class="file-group">
                    <div class="file-header" data-file-id="${file.id}">
                        <span class="file-toggle">${isExpanded ? '▼' : '▶'}</span>
                        <span class="file-icon">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
                                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
                            </svg>
                        </span>
                        <span class="file-name">${escapeHtml(file.fileName)}</span>
                        <span class="file-count">${sorted.length}</span>
                    </div>
                    <div class="file-tables" data-rendered="${isExpanded ? 'all' : '0'}" style="display: ${isExpanded ? 'block' : 'none'}">${isExpanded ? tablesHtml(file) : ''}</div>
                </div>`;
        });

        dom.tableTree.innerHTML = html;
        dom.tableCount.textContent = totalTables;
        // 文件头/表项点击由 tableTree 上的委托监听统一处理（见顶部事件委托段）
        // 搜索进行中（含新搜索会话）由 applySearchFilter 统一刷新可见性——
        // 重建永远输出完整树，可见性只由 style 控制，保证清空后能完整恢复
        if (searchQuery) {
            applySearchFilter();
        }
    }

    /**
     * 搜索过滤（时间切片 + 按需渲染）：
     * 不重建整树，只为「命中」的文件组生成表项 DOM，未命中的组保持折叠且零节点。
     * 现场实测：65 文件 / 1804 表全量渲染时，表树占 11409/11499 = 99.2% 的页面节点；
     * 改为按需渲染后，只有命中组真正占用 DOM，渲染层停顿随之下线。
     * 每个时间片最多 12ms，片间让出主线程——任何数据规模下单帧都不冻结。
     */
    let filterToken = 0;
    let filterState = null;

    function applySearchFilter() {
        window.PDM_PHASE && window.PDM_PHASE.enter('applySearchFilter');
        const token = ++filterToken;
        filterState = {
            token,
            groups: Array.from(dom.tableTree.querySelectorAll('.file-group')),
            gi: 0,
            curGroup: null,
            curFile: null,
            curTables: null,
            ti: 0,
            hasMatch: false,
        };
        setTimeout(processFilterSlice, 0);
    }

    function processFilterSlice() {
        if (!filterState || filterState.token !== filterToken || !searchQuery) {
            if (!searchQuery) filterState = null;
            return; // 已被新搜索/清空取代
        }
        const st = filterState;
        const deadline = performance.now() + 12;

        while (performance.now() < deadline) {
            if (st.curGroup === null) {
                // 取下一个文件组
                if (st.gi >= st.groups.length) { filterState = null; break; }
                const group = st.groups[st.gi++];
                const header = group.querySelector('.file-header');
                const file = header && pdmFiles.find(f => f.id === parseInt(header.dataset.fileId, 10));
                if (!file) continue;
                st.curGroup = group;
                st.curFile = file;
                st.curTables = file.tables || [];
                st.ti = 0;
                st.hasMatch = false;
                continue;
            }
            if (st.ti < st.curTables.length) {
                // 逐表匹配（tableMatchesSearch 内部懒构建索引——重活在这里，按表分片）
                const t = st.curTables[st.ti++];
                if (!st.hasMatch && tableMatchesSearch(t, searchQuery)) st.hasMatch = true;
                continue;
            }
            // 本组匹配完成 → 命中才渲染（且只渲染命中的表项），未命中零节点
            if (st.hasMatch) {
                st.curFile.expanded = true;
                const tablesEl = ensureTablesRendered(st.curGroup, st.curFile, true);
                if (tablesEl) tablesEl.style.display = 'block';
                st.curGroup.style.display = '';
                applyItemVisibility(st.curGroup, st.curFile);
            } else {
                st.curGroup.style.display = 'none';
                // 未命中：释放节点，避免 DOM 随搜索词反复膨胀
                releaseTablesRendered(st.curGroup);
            }
            st.curGroup = null;
        }

        if (filterState) setTimeout(processFilterSlice, 0); // 未完，下一片继续
        else window.PDM_PHASE && window.PDM_PHASE.leave();
    }

    /**
     * 清空搜索的热恢复：不走全树重建（1804 表时约 274ms 长任务），
     * 直接恢复表项可见性并折叠全部组（与旧行为一致），约 10ms 完成。
     * 配合懒渲染：折叠同时释放表项节点，DOM 回到最小状态。
     */
    function clearSearchFilter() {
        // 作废已经排队的异步切片，避免清空后旧切片又按空查询匹配全部表、
        // 把所有文件组重新展开并渲染。
        filterToken++;
        filterState = null;
        const groups = dom.tableTree.querySelectorAll('.file-group');
        for (const group of groups) {
            const header = group.querySelector('.file-header');
            const file = header && pdmFiles.find(f => f.id === parseInt(header.dataset.fileId, 10));
            if (file) file.expanded = false;

            group.style.display = '';
            const tablesEl = group.querySelector('.file-tables');
            if (tablesEl) {
                tablesEl.style.display = 'none';
                tablesEl.querySelectorAll('.table-item').forEach(el => { el.style.display = ''; });
            }
            releaseTablesRendered(group);
            const toggle = group.querySelector('.file-toggle');
            if (toggle) toggle.textContent = '▶';
        }
    }

    // 每表搜索索引缓存：name+code+comment+全部列 拼接一次，后续查询只是 indexOf
    const searchIndexCache = new WeakMap();

    function tableMatchesSearch(table, query) {
        let idx = searchIndexCache.get(table);
        if (idx === undefined) {
            const parts = [table.name || '', table.code || '', table.comment || ''];
            const cols = table.columns || [];
            for (const c of cols) {
                parts.push(c.name || '', c.code || '', c.comment || '');
            }
            idx = parts.join('\n').toLowerCase();
            searchIndexCache.set(table, idx);
        }
        return idx.indexOf(query) !== -1;
    }

    // ============================================
    // Search Highlight (中间表结构：命中文字标记)
    // ============================================

    /**
     * 转义后按查询词分段高亮。输入原始文本，输出可直接拼接进模板的 HTML。
     * 仅当查询词非空且命中时才产生 <mark>，否则返回纯转义文本。
     * 注意 escapeHtml 后长度会变，因此先按原始文本定位命中区间，再分段转义拼接。
     */
    function highlightHtml(rawText, query, markClass) {
        const text = rawText == null ? '' : String(rawText);
        if (!query) return escapeHtml(text);
        const lower = text.toLowerCase();
        const out = [];
        let i = 0;
        while (i < text.length) {
            const hit = lower.indexOf(query, i);
            if (hit === -1) {
                out.push(escapeHtml(text.slice(i)));
                break;
            }
            if (hit > i) out.push(escapeHtml(text.slice(i, hit)));
            out.push('<mark class="' + (markClass || 'search-hl') + '">' + escapeHtml(text.slice(hit, hit + query.length)) + '</mark>');
            i = hit + query.length;
        }
        return out.join('');
    }

    // ============================================
    // Table Selection
    // ============================================

    function selectTable(key) {
        const t0 = performance.now();
        window.PDM_PHASE && window.PDM_PHASE.enter('selectTable');
        selectedTableKey = key;

        // 只遍历已渲染的表项做高亮（懒渲染下未渲染组内无节点，天然无需处理）
        dom.tableTree.querySelectorAll('.table-item').forEach(el => {
            el.classList.toggle('active', el.dataset.tableKey === key);
        });

        renderTableDetail();
        renderKeysIndexes();
        window.PDM_PHASE && window.PDM_PHASE.leave();
        const dt = performance.now() - t0;
        if (dt > 300) console.warn('[PDM] selectTable 慢: ' + Math.round(dt) + 'ms, key=' + key);
    }

    function findTableByKey(key) {
        if (!key) return null;
        const parts = key.split('|');
        const fileId = parseInt(parts[0], 10);
        const tableIndex = parseInt(parts[1], 10);
        const file = pdmFiles.find(f => f.id === fileId);
        if (!file) return null;
        if (!Number.isInteger(tableIndex) || tableIndex < 0 || tableIndex >= file.tables.length) return null;
        return file.tables[tableIndex] || null;
    }

    function updateFileInfoForSelection(key) {
        if (!key) return;
        const fileId = parseInt(key.split('|')[0], 10);
        const file = pdmFiles.find(f => f.id === fileId);
        if (file) updateFileInfo(file.fileName);
    }

    // ============================================
    // Render Table Detail
    // ============================================

    function renderTableDetail() {
        const t0 = performance.now();
        window.PDM_PHASE && window.PDM_PHASE.enter('renderTableDetail');
        const table = findTableByKey(selectedTableKey);
        updateFileInfoForSelection(selectedTableKey);

        if (!table) {
            // 没有选中表时查找栏失去作用对象，收起并清空
            if (tableFindOpen || tableFindQuery) resetTableFindState();
            renderEmptyDetail();
            window.PDM_PHASE && window.PDM_PHASE.leave();
            return;
        }

        const columns = table.columns || [];
        dom.columnCount.textContent = `${columns.length} 列`;
        // 表内查找激活时，字段表用查找词高亮；否则沿用顶部全局搜索词
        const detailQuery = tableFindQuery || searchQuery;
        const detailMarkClass = tableFindQuery ? 'table-find-hl' : 'search-hl';

        // 搜索命中提示条：查询词命中的是表级信息（表名/表注释）时，
        // 中间面板的列文字里不一定包含查询词，这里给出表级高亮锚点
        let banner = '';
        if (searchQuery && tableMatchesSearch(table, searchQuery)) {
            const nameHit = (table.name || '').toLowerCase().includes(searchQuery);
            const codeHit = (table.code || '').toLowerCase().includes(searchQuery);
            const commentHit = (table.comment || '').toLowerCase().includes(searchQuery);
            const sources = [];
            if (nameHit || codeHit) sources.push('表名 ' + highlightHtml(nameHit ? table.name : table.code, searchQuery));
            if (commentHit) sources.push('注释 ' + highlightHtml(table.comment, searchQuery));
            if (sources.length === 0) sources.push('列字段'); // 命中来自列级
            banner = `<div class="hit-banner"><span class="hit-label">命中</span>${sources.join('<span class="hit-sep">·</span>')}</div>`;
        }

        if (columns.length === 0) {
            dom.tableDetail.innerHTML = banner + `
                <div class="empty-state">
                    <div class="empty-icon">▤</div>
                    <div class="empty-text">该表暂无列定义</div>
                </div>`;
            refreshTableFindUi(0);
            window.PDM_PHASE && window.PDM_PHASE.leave();
            return;
        }

        let html = banner + `<table class="column-table">
            <thead>
                <tr>
                    <th class="right">#</th>
                    <th>列名</th>
                    <th>数据类型</th>
                    <th class="right">长度</th>
                    <th class="right">NULL</th>
                    <th>默认值</th>
                    <th>注释</th>
                </tr>
            </thead>
            <tbody>`;

        // 表内查找：先算出命中字段数并归一化当前行下标，再渲染
        const matchedRowCount = tableFindQuery
            ? columns.reduce((n, c) => n + (TableFind.columnMatches(c, tableFindQuery) ? 1 : 0), 0)
            : columns.length;
        if (!tableFindQuery || tableFindRowIndex >= matchedRowCount) tableFindRowIndex = 0;
        let matchOrdinal = -1;

        columns.forEach((col, i) => {
            const pk = col.isPrimaryKey ? '<span class="pk-badge">PK</span>' : '';
            const fk = col.isForeignKey ? '<span class="fk-badge">FK</span>' : '';
            const nullClass = col.allowNull ? 'null-yes' : 'null-no';
            const nullText = col.allowNull ? 'YES' : 'NO';
            const length = col.length != null ? col.length : '';
            const defaultValue = col.defaultValue || '';
            const comment = col.comment || '';

            let rowClass = '';
            if (tableFindQuery) {
                if (!TableFind.columnMatches(col, tableFindQuery)) {
                    rowClass = ' class="find-hidden"';
                } else {
                    matchOrdinal++;
                    if (matchOrdinal === tableFindRowIndex) rowClass = ' class="find-current"';
                }
            }

            html += `<tr${rowClass}>
                <td class="idx">${String(i + 1).padStart(2, '0')}</td>
                <td class="col-name">${highlightHtml(col.name || '', detailQuery, detailMarkClass)}${pk}${fk}</td>
                <td class="col-type">${highlightHtml(col.type || '', detailQuery, detailMarkClass)}</td>
                <td class="col-length">${highlightHtml(String(length), detailQuery, detailMarkClass)}</td>
                <td class="col-null"><span class="${nullClass}">${nullText}</span></td>
                <td class="col-default">${highlightHtml(defaultValue, detailQuery, detailMarkClass)}</td>
                <td class="col-comment" title="${escapeHtml(comment)}">${highlightHtml(comment, detailQuery, detailMarkClass)}</td>
            </tr>`;
        });

        html += '</tbody></table>';
        dom.tableDetail.innerHTML = html;
        refreshTableFindUi(matchedRowCount);

        // 搜索激活时自动滚动到第一个命中处，便于一眼定位。
        // 原实现紧跟 innerHTML 赋值同步调用 scrollIntoView，会强制一次同步布局，
        // 且每次高亮刷新都无条件滚动（即使命中已在视口内），
        // CPU 采样中它是最大的 JS 热点（11.6ms）。
        // 改为：下一帧执行 + 命中已在视口内则跳过。
        if (tableFindQuery || searchQuery) {
            const firstHit = tableFindQuery
                ? dom.tableDetail.querySelector('tbody tr.find-current')
                : dom.tableDetail.querySelector('mark.search-hl');
            if (firstHit) {
                requestAnimationFrame(() => {
                    const box = dom.tableDetail.getBoundingClientRect();
                    const r = firstHit.getBoundingClientRect();
                    const visible = r.top >= box.top && r.bottom <= box.bottom;
                    if (!visible) firstHit.scrollIntoView({ block: 'center' });
                });
            }
        }
        window.PDM_PHASE && window.PDM_PHASE.leave();
        const dt = performance.now() - t0;
        if (dt > 300) console.warn('[PDM] renderTableDetail 慢: ' + Math.round(dt) + 'ms, ' + columns.length + '列, q=' + (tableFindQuery || searchQuery));
    }

    // ============================================
    // Render Keys & Indexes
    // ============================================

    function renderKeysIndexes() {
        const t0 = performance.now();
        window.PDM_PHASE && window.PDM_PHASE.enter('renderKeysIndexes');
        const table = findTableByKey(selectedTableKey);
        updateFileInfoForSelection(selectedTableKey);

        if (!table) {
            renderEmptyKeysIndexes();
            window.PDM_PHASE && window.PDM_PHASE.leave();
            return;
        }

        const keys = table.keys || [];
        const indexes = table.indexes || [];
        const references = table.references || [];

        if (keys.length === 0 && indexes.length === 0 && references.length === 0) {
            dom.keysIndexes.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">⌘</div>
                    <div class="empty-text">该表无键与索引</div>
                </div>`;
            window.PDM_PHASE && window.PDM_PHASE.leave();
            return;
        }

        let html = '';

        const pks = keys.filter(k => k.type === 'PK');
        if (pks.length > 0) {
            html += `<div class="keys-section">
                <div class="keys-section-title">
                    <svg class="key-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <circle cx="9" cy="9" r="6"/>
                        <path d="M14.5 14.5L21 21"/>
                    </svg>
                    主键 (${pks.length})
                </div>`;
            pks.forEach(pk => {
                html += `<div class="key-item pk">
                    <span class="key-name">${escapeHtml(pk.name || 'PRIMARY')}</span>
                    <span class="key-cols">${escapeHtml((pk.columns || []).join(', '))}</span>
                </div>`;
            });
            html += '</div>';
        }

        // 候选键（AK）：c:Keys 里除主键外的唯一键
        const aks = keys.filter(k => k.type === 'AK');
        if (aks.length > 0) {
            html += `<div class="keys-section">
                <div class="keys-section-title">
                    <svg class="key-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <circle cx="9" cy="9" r="6"/>
                        <path d="M14.5 14.5L21 21"/>
                        <line x1="17" y1="17" x2="21" y2="13"/>
                    </svg>
                    候选键 (${aks.length})
                </div>`;
            aks.forEach(ak => {
                html += `<div class="key-item">
                    <span class="key-name">${escapeHtml(ak.name || 'AK')}</span>
                    <span class="key-cols">${escapeHtml((ak.columns || []).join(', '))}</span>
                </div>`;
            });
            html += '</div>';
        }

        // 外键：来自 c:References（键列表里的非主键是候选键，不是外键）
        if (references.length > 0) {
            html += `<div class="keys-section">
                <div class="keys-section-title">
                    <svg class="key-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <circle cx="9" cy="9" r="6"/>
                        <path d="M14.5 14.5L21 21"/>
                        <circle cx="15" cy="15" r="4"/>
                    </svg>
                    外键 (${references.length})
                </div>`;
            references.forEach(fk => {
                html += `<div class="key-item fk">
                    <span class="key-name">${escapeHtml(fk.name || 'FK')}</span>
                    <span class="key-cols">${escapeHtml((fk.columns || []).join(', '))}</span>
                    ${fk.refTable ? `<div class="fk-ref">→ ${escapeHtml(fk.refTable)}(${escapeHtml((fk.refColumns || []).join(', '))})</div>` : ''}
                </div>`;
            });
            html += '</div>';
        }

        if (indexes.length > 0) {
            html += `<div class="keys-section">
                <div class="keys-section-title">
                    <svg class="key-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <circle cx="12" cy="12" r="10"/>
                        <circle cx="12" cy="12" r="4"/>
                        <line x1="12" y1="2" x2="12" y2="4"/>
                        <line x1="12" y1="20" x2="12" y2="22"/>
                        <line x1="2" y1="12" x2="4" y2="12"/>
                        <line x1="20" y1="12" x2="22" y2="12"/>
                    </svg>
                    索引 (${indexes.length})
                </div>`;
            indexes.forEach(idx => {
                const unique = idx.isUnique ? '<span class="idx-unique">UNIQUE</span>' : '';
                html += `<div class="key-item index">
                    <span class="key-name">${escapeHtml(idx.name || 'IDX')}${unique}</span>
                    <span class="key-cols">${escapeHtml((idx.columns || []).join(', '))}</span>
                </div>`;
            });
            html += '</div>';
        }

        dom.keysIndexes.innerHTML = html;
        window.PDM_PHASE && window.PDM_PHASE.leave();
        const dt = performance.now() - t0;
        if (dt > 300) console.warn('[PDM] renderKeysIndexes 慢: ' + Math.round(dt) + 'ms');
    }

    function renderEmptyDetail() {
        dom.tableDetail.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">▤</div>
                <div class="empty-text">选择左侧的表查看详情</div>
            </div>`;
        dom.columnCount.textContent = '0 列';
    }

    function renderEmptyKeysIndexes() {
        dom.keysIndexes.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">⌘</div>
                <div class="empty-text">选择表后显示键与索引</div>
            </div>`;
    }

    // ============================================
    // Status Bar
    // ============================================

    function updateStatus() {
        let totalTables = 0;
        let totalCols = 0;
        let totalKeys = 0;
        pdmFiles.forEach(f => {
            totalTables += f.tables.length;
            f.tables.forEach(t => {
                totalCols += (t.columns || []).length;
                totalKeys += (t.keys || []).length;
            });
        });
        dom.statusTables.textContent = `表: ${totalTables}`;
        dom.statusColumns.textContent = `列: ${totalCols}`;
        dom.statusKeys.textContent = `键: ${totalKeys}`;
    }

    function updateFileInfo(fileName) {
        // Keep showing the last opened file
        const statusEl = dom.fileInfo.querySelector('.file-status');
        statusEl.textContent = fileName;
        statusEl.classList.add('loaded');
    }

    // ============================================
    // Utilities
    // ============================================

    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function showNotification(msg) {
        const existing = document.querySelector('.notification');
        if (existing) existing.remove();

        const el = document.createElement('div');
        el.className = 'notification';
        el.textContent = msg;
        document.body.appendChild(el);
        if (showNotification._timer) clearTimeout(showNotification._timer);
        showNotification._timer = setTimeout(() => el.remove(), 3000);
    }

    // ============================================
    // Panel Resizer (drag to resize)
    // ============================================

    function initResizer(resizerId, targetId, isLeft) {
        const resizer = document.getElementById(resizerId);
        const target = document.getElementById(targetId);
        let startX, startSize;

        resizer.addEventListener('mousedown', (e) => {
            startX = e.clientX;
            const rect = target.getBoundingClientRect();
            startSize = rect.width;

            document.body.classList.add('resizing');
            resizer.classList.add('resizing');

            document.addEventListener('mousemove', onMouseMove);
            document.addEventListener('mouseup', onMouseUp);
        });

        function onMouseMove(e) {
            const delta = e.clientX - startX;
            const newSize = isLeft
                ? startSize + delta
                : startSize - delta;

            const clamped = Math.max(160, Math.min(500, newSize));
            const prop = isLeft ? '--sidebar-left-width' : '--sidebar-right-width';
            document.documentElement.style.setProperty(prop, clamped + 'px');
        }

        function onMouseUp() {
            document.body.classList.remove('resizing');
            resizer.classList.remove('resizing');
            document.removeEventListener('mousemove', onMouseMove);
            document.removeEventListener('mouseup', onMouseUp);
        }
    }

    initResizer('resizerLeft', 'sidebarLeft', true);
    initResizer('resizerRight', 'sidebarRight', false);

    // ============================================
    // Theme Toggle (Dark / Light)
    // ============================================

    const THEME_KEY = 'pdm-reader-theme';

    function initTheme() {
        const saved = localStorage.getItem(THEME_KEY);
        if (saved === 'dark') {
            document.documentElement.setAttribute('data-theme', 'dark');
        } else {
            // Default to light
            document.documentElement.setAttribute('data-theme', 'light');
            if (!saved) localStorage.setItem(THEME_KEY, 'light');
        }
        updateThemeIcon();
    }

    function toggleTheme() {
        const html = document.documentElement;
        const isLight = html.getAttribute('data-theme') === 'light';
        if (isLight) {
            html.removeAttribute('data-theme');
            localStorage.setItem(THEME_KEY, 'dark');
        } else {
            html.setAttribute('data-theme', 'light');
            localStorage.setItem(THEME_KEY, 'light');
        }
        updateThemeIcon();
    }

    function updateThemeIcon() {
        const icon = document.getElementById('themeIcon');
        if (!icon) return;
        const isLight = document.documentElement.getAttribute('data-theme') === 'light';
        if (isLight) {
            // Sun icon
            icon.innerHTML = '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>';
        } else {
            // Moon icon
            icon.innerHTML = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
        }
    }

    document.getElementById('btnTheme').addEventListener('click', toggleTheme);
    initTheme();

    // ============================================
    // 卡顿诊断器 v2（现场取证 + 归因）
    // 帧间隔 >500ms 时：
    //   1) 记录当时状态到 localStorage（pdm-freeze-log，最多 20 条）
    //   2) 若怀疑 JS 长任务（Event Loop 卡），冻结恢复后立即用
    //      performance.measure + 已打点的各阶段耗时做归因
    // 各渲染函数执行时通过 __phase 计时，冻结记录附带最后完成的阶段。
    // ============================================
    (function installFreezeMonitor() {
        const KEY = 'pdm-freeze-log';
        // 阶段计时：被诊断的核心函数在执行前后更新 window.__phase
        window.__phase = { name: 'idle', t0: performance.now() };
        const origPhase = window.__phase;
        function phaseEnter(name) { window.__phase = { name, t0: performance.now() }; }
        function phaseLeave() { window.__phase = { name: 'idle:' + window.__phase.name, t0: performance.now() }; }
        window.PDM_PHASE = { enter: phaseEnter, leave: phaseLeave };

        let last = performance.now();
        function record(gapMs, atMs) {
            try {
                const logs = JSON.parse(localStorage.getItem(KEY) || '[]');
                logs.push({
                    time: new Date().toISOString(),
                    gapMs: Math.round(gapMs),
                    atMs: Math.round(atMs),
                    query: searchQuery || '',
                    input: (document.getElementById('searchInput') || {}).value || '',
                    selected: selectedTableKey || '',
                    detailRows: document.querySelectorAll('#tableDetail tbody tr').length,
                    visibleItems: [...document.querySelectorAll('.table-item')].filter(e => e.style.display !== 'none').length,
                    heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1,
                    gpuMode: window.PDM_GPU_MODE || 'gpu',
                    lastPhase: window.__phase ? window.__phase.name : '?',
                });
                while (logs.length > 20) logs.shift();
                localStorage.setItem(KEY, JSON.stringify(logs));
            } catch (_e) { /* 诊断自身永不影响主流程 */ }
        }
        function tick(now) {
            const gap = now - last;
            // >60s 视为窗口被隐藏/最小化/系统休眠（rAF 在窗口不可见时暂停，
            // 切回时会得到巨大 gap）——不是冻结，不记录，避免诊断日志假阳性
            if (gap > 500 && gap < 60000) record(gap, now);
            last = now;
            requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
        // 暴露导出入口（控制台执行 PDM.freezeLog() 查看）
        window.PDM = {
            freezeLog: () => JSON.parse(localStorage.getItem(KEY) || '[]'),
            clearLog: () => localStorage.removeItem(KEY),
        };
    })();

    // Auto-restore previous session
    // 延后到首轮绘制之后启动，避免恢复解析阻塞窗口首帧（白屏时间）
    setTimeout(() => { loadSavedPaths(); }, 0);

    // 新版本检查：首屏渲染后异步进行，失败静默；不阻塞启动
    setTimeout(() => { checkForUpdates(); }, 1500);
})();
