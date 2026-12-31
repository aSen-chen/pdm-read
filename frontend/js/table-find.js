// ============================================
// PDM Reader — 表内查找（Ctrl+F）纯逻辑
// 不依赖 DOM，浏览器与 Node 单元测试共用。
// ============================================

(function (root, factory) {
    'use strict';
    const api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    } else {
        root.PDMTableFind = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // 字段搜索文本缓存：同一字段对象只拼接一次
    const columnTextCache = new WeakMap();

    /**
     * 归一化查询词：去首尾空白并转小写。
     * 与全局搜索口径一致（不区分大小写的子串匹配）。
     */
    function normalizeQuery(raw) {
        return String(raw == null ? '' : raw).trim().toLowerCase();
    }

    /**
     * 字段可被搜索的全部内容：字段名、代码、类型、长度、精度、默认值、注释，
     * 以及主键/外键标记（便于用 "PK"/"FK" 快速筛出键字段）。
     */
    function columnText(column) {
        if (!column || typeof column !== 'object') return '';
        let cached = columnTextCache.get(column);
        if (cached !== undefined) return cached;
        const parts = [
            column.name, column.code, column.type, column.length, column.precision,
            column.defaultValue, column.comment,
        ];
        if (column.isPrimaryKey) parts.push('PK');
        if (column.isForeignKey) parts.push('FK');
        cached = parts
            .filter((v) => v != null && v !== '')
            .join('\n')
            .toLowerCase();
        columnTextCache.set(column, cached);
        return cached;
    }

    /**
     * 字段是否命中查询词。query 需已通过 normalizeQuery 归一化；
     * 空查询视为全部命中（与「查找栏打开但未输入」的全量展示一致）。
     */
    function columnMatches(column, query) {
        if (!query) return true;
        return columnText(column).indexOf(query) !== -1;
    }

    return { normalizeQuery, columnText, columnMatches };
});
