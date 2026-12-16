/**
 * PowerDesigner PDM parser — supports both namespace and plain XML formats.
 */

const { XMLParser } = require('fast-xml-parser');

const xmlParser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    trimValues: true,
    // PDM 里的名称、默认值、注释都是文本；保留 "00042"、"1e3" 这类字面量，
    // 避免 fast-xml-parser 自动把标签值转成 number/boolean。
    parseTagValue: false,
    parseAttributeValue: false,
});
// 注：不配置 alwaysCreateArray —— fast-xml-parser 没有这个选项，配置会被静默忽略；
// 单元素/数组的形态差异由下方 findContainer/findItems/toArray 统一兜底。

const NAME_KEYS = ['o:Name', 'a:Name', 'Name'];
const CODE_KEYS = ['o:Code', 'a:Code', 'Code'];
const COMMENT_KEYS = ['o:Comment', 'a:Comment', 'Comment'];
const DATATYPE_KEYS = ['o:DataType', 'a:DataType', 'DataType'];
const LENGTH_KEYS = ['o:Length', 'a:Length', 'Length'];
const PRECISION_KEYS = ['o:Precision', 'a:Precision', 'Precision'];
const ALLOWNULL_KEYS = ['o:AllowNull', 'a:AllowNull', 'AllowNull'];
const MANDATORY_KEYS = ['o:Column.Mandatory', 'a:Column.Mandatory', 'Column.Mandatory'];
const DEFAULT_KEYS = ['o:Default', 'a:Default', 'Default'];
const UNIQUE_KEYS = ['o:Unique', 'a:Unique', 'Unique'];
const TYPE_KEYS = ['o:Type', 'a:Type', 'Type'];
const OBJECTID_KEYS = ['o:ObjectID', 'a:ObjectID', 'ObjectID'];

const COLUMNS_CONTAINER_KEYS = ['c:Columns', 'Columns'];
const KEYS_CONTAINER_KEYS = ['c:Keys', 'Keys'];
const INDEXES_CONTAINER_KEYS = ['c:Indexes', 'Indexes'];
const CHILDERN_KEYS = ['c:Children', 'Children'];

const COLUMN_ITEM_KEYS = ['o:Column', 'Column'];
const KEY_ITEM_KEYS = ['o:Key', 'Key'];
const INDEX_ITEM_KEYS = ['o:Index', 'Index'];
const TABLE_ITEM_KEYS = ['o:Table', 'Table'];
const REFERENCE_ITEM_KEYS = ['o:Reference', 'Reference'];

function parsePDM(filePath) {
    return parsePDMWithMeta(filePath).tables;
}

/**
 * 解析并返回本次读取对应的 sourceStat。
 * 缓存层必须用这个 stat 生成 key，不能在解析完成后再 stat（解析期间文件可能已变）。
 */
function parsePDMWithMeta(filePath) {
    const { buf, stat } = readSource(filePath);
    const content = decodeXmlText(buf);
    const data = xmlParser.parse(content);

    // 单次深度扫描同时收集表与引用；引用的列级信息要等全部表就位后才能反查
    const ctx = { tables: [], references: [], tableObjectIds: new Set(), referenceObjectIds: new Set() };
    collectObjects(data, ctx);

    // 注册表：XML Id → { table, colById }，供外键 ParentTable/ChildTable/Joins 反查
    const byXmlId = {};
    for (const entry of ctx.tables) {
        if (entry.xmlId) byXmlId[entry.xmlId] = entry;
    }

    for (const refEl of ctx.references) {
        attachReference(refEl, byXmlId);
    }

    const tables = ctx.tables.map(e => e.table);

    console.log('[PDM Parser] Found', tables.length, 'real tables,', ctx.references.length, 'references');
    if (tables.length > 0) {
        console.log('[PDM Parser] First:', JSON.stringify({
            name: tables[0].name,
            code: tables[0].code,
            columnsCount: tables[0].columns.length,
            keysCount: tables[0].keys.length,
        }));
    }

    return {
        tables,
        sourceStat: { size: stat.size, mtimeMs: stat.mtimeMs },
    };
}

/**
 * 读取源文件，并确保返回的 stat 对应本次读到的字节。
 * 若读取期间 size/mtime 变化（例如外部工具正在保存），重试几次。
 */
function readSource(filePath) {
    const fs = require('fs');
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt++) {
        let fd;
        try {
            fd = fs.openSync(filePath, 'r');
            const before = fs.fstatSync(fd);
            const buf = fs.readFileSync(fd);
            const after = fs.fstatSync(fd);
            if (before.size === after.size && before.mtimeMs === after.mtimeMs) {
                return { buf, stat: { size: after.size, mtimeMs: after.mtimeMs } };
            }
            lastError = new Error('文件在读取期间发生变化，请重试');
        } finally {
            if (fd !== undefined) {
                try { fs.closeSync(fd); } catch (_e) { /* ignore */ }
            }
        }
    }
    throw lastError || new Error('无法稳定读取文件');
}

/**
 * 按 BOM / XML 声明解码文件内容。PowerDesigner 旧版本在中文 Windows 上可能把 PDM
 * 存成 GBK/GB2312，直接按 UTF-8 读中文注释会乱码。优先看 BOM，其次看
 * UTF-16 字节序特征与 <?xml encoding="..."?> 声明；中文编码统一按 gb18030 解码（其超集）。
 */
function decodeXmlText(buf) {
    if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
        return new TextDecoder('utf-16le').decode(buf.subarray(2));
    }
    if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
        return new TextDecoder('utf-16be').decode(buf.subarray(2));
    }
    if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
        return buf.subarray(3).toString('utf-8');
    }

    // 无 BOM 的 UTF-16：XML 开头的 '<' 在 LE 中是 3C 00，在 BE 中是 00 3C。
    // 允许根元素前有少量空白，因此按 2 字节步进查找首个 '<'。
    const sniffLimit = Math.min(buf.length, 256);
    for (let i = 0; i + 1 < sniffLimit; i += 2) {
        if (buf[i] === 0x3C && buf[i + 1] === 0x00) {
            return new TextDecoder('utf-16le').decode(buf);
        }
        if (buf[i] === 0x00 && buf[i + 1] === 0x3C) {
            return new TextDecoder('utf-16be').decode(buf);
        }
    }

    const head = buf.subarray(0, Math.min(buf.length, 256)).toString('latin1');
    const m = head.match(/<\?xml[^>]*encoding=["']([\w.-]+)["']/i);
    const enc = (m ? m[1] : 'utf-8').toLowerCase();

    if (enc === 'utf-16' || enc === 'utf-16le') return new TextDecoder('utf-16le').decode(buf);
    if (enc === 'utf-16be') return new TextDecoder('utf-16be').decode(buf);
    if (enc === 'utf-8' || enc === 'utf8' || enc === 'ascii' || enc === 'us-ascii') {
        return buf.toString('utf-8');
    }

    try {
        const label = (enc === 'gb2312' || enc === 'gbk' || enc === 'cp936' || enc === 'ms936')
            ? 'gb18030'
            : enc;
        return new TextDecoder(label).decode(buf);
    } catch (_e) {
        return buf.toString('utf-8'); // ICU 不支持的编码：退回 UTF-8（原行为）
    }
}

function collectObjects(obj, ctx) {
    if (!obj || typeof obj !== 'object') return;
    for (const [key, value] of Object.entries(obj)) {
        if (isTableKey(key)) {
            for (const item of toArray(value)) {
                // Skip TableSymbol references (@_Ref only, no name/code)
                if (item['@_Ref'] !== undefined && !hasAnyName(item)) continue;
                // 图形符号/快捷方式可能携带同名对象——按 ObjectID 去重，首个定义生效
                const uid = findString(item, OBJECTID_KEYS);
                if (uid) {
                    if (ctx.tableObjectIds.has(uid)) continue;
                    ctx.tableObjectIds.add(uid);
                }
                ctx.tables.push(parseTable(item));
            }
        } else if (isReferenceKey(key)) {
            for (const item of toArray(value)) {
                if (item['@_Ref'] !== undefined && !hasAnyName(item)) continue;
                const uid = findString(item, OBJECTID_KEYS);
                if (uid) {
                    if (ctx.referenceObjectIds.has(uid)) continue;
                    ctx.referenceObjectIds.add(uid);
                }
                ctx.references.push(item);
            }
        } else if (Array.isArray(value)) {
            value.forEach(item => collectObjects(item, ctx));
        } else if (typeof value === 'object') {
            collectObjects(value, ctx);
        }
    }
}

function hasAnyName(el) {
    return el['a:Name'] !== undefined || el['Name'] !== undefined ||
           el['o:Name'] !== undefined || el['a:Code'] !== undefined ||
           el['Code'] !== undefined;
}

function isTableKey(key) {
    return key === 'Table' || key === 'o:Table' || key === 'c:Table';
}

function isReferenceKey(key) {
    // 精确匹配：o:ReferenceSymbol / o:ReferenceJoin 是不同节点，不会被误收
    return key === 'o:Reference' || key === 'Reference';
}

function findString(obj, candidates) {
    for (const key of candidates) {
        if (obj[key] === undefined || obj[key] === null) continue;
        const val = obj[key];
        if (Array.isArray(val)) {
            for (const item of val) {
                if (item !== undefined && item !== null && item !== '') {
                    return typeof item === 'string' ? item : String(item);
                }
            }
            continue;
        }
        if (typeof val === 'string' && val !== '') return val;
        if (typeof val !== 'string' && val !== '') return String(val);
    }
    return '';
}

function findContainer(obj, candidates) {
    if (!obj || typeof obj !== 'object') return null;
    for (const key of candidates) {
        if (obj[key] !== undefined && obj[key] !== null) {
            const val = obj[key];
            if (Array.isArray(val)) return val[0] !== undefined ? val[0] : null;
            return val;
        }
    }
    return null;
}

function findItems(container, itemCandidates) {
    if (!container || typeof container !== 'object') return [];
    for (const key of itemCandidates) {
        if (container[key] !== undefined && container[key] !== null) {
            return toArray(container[key]);
        }
    }
    return [];
}

function toArray(val) {
    if (Array.isArray(val)) return val;
    if (val && typeof val === 'object') return [val];
    return [];
}

/** 取容器内首个引用对象的 Ref/ObjectID（ParentTable/ChildTable/Joins 的 Object1/2 等） */
function getRefId(el, containerKeys, itemKeys) {
    const container = findContainer(el, containerKeys);
    if (!container) return '';
    const items = findItems(container, itemKeys);
    if (items.length === 0) return '';
    return items[0]['@_Ref'] || findString(items[0], OBJECTID_KEYS) || items[0]['@_Id'] || '';
}

/**
 * 把一个 o:Reference 挂到子表上：解析 ParentTable/ChildTable 与 Joins，
 * 填充子表的外键信息并把子表侧列标为 isForeignKey。
 */
function attachReference(refEl, byXmlId) {
    const parentEntry = byXmlId[getRefId(refEl, ['c:ParentTable', 'ParentTable'], TABLE_ITEM_KEYS)];
    const childEntry = byXmlId[getRefId(refEl, ['c:ChildTable', 'ChildTable'], TABLE_ITEM_KEYS)];
    if (!childEntry) return; // 子表不在本文件/被去重，无法挂载

    const refTable = parentEntry ? (parentEntry.table.code || parentEntry.table.name || '') : '';
    const refColumns = [];
    const childColumns = [];

    const joinsContainer = findContainer(refEl, ['c:Joins', 'Joins']);
    if (joinsContainer) {
        for (const join of findItems(joinsContainer, ['o:ReferenceJoin', 'ReferenceJoin'])) {
            // PowerDesigner 约定：Object1 = 父端（被引用列），Object2 = 子端（本表列）
            const parentCol = parentEntry
                ? parentEntry.colById[getRefId(join, ['c:Object1', 'Object1'], COLUMN_ITEM_KEYS)]
                : null;
            const childCol = childEntry.colById[getRefId(join, ['c:Object2', 'Object2'], COLUMN_ITEM_KEYS)];
            if (childCol) {
                childCol.isForeignKey = true;
                childColumns.push(childCol.name || childCol.code || '');
            }
            refColumns.push(parentCol ? (parentCol.name || parentCol.code || '') : '');
        }
    }

    childEntry.table.references.push({
        name: findString(refEl, NAME_KEYS),
        refTable,
        refColumns: refColumns.filter(Boolean),
        columns: childColumns.filter(Boolean),
    });
}

function parseTable(el) {
    let name = findString(el, NAME_KEYS);
    let code = findString(el, CODE_KEYS);

    if (!name || !code) {
        const children = findContainer(el, CHILDERN_KEYS);
        if (children) {
            if (!name) name = findString(children, NAME_KEYS);
            if (!code) code = findString(children, CODE_KEYS);
        }
    }
    if (!name || !code) {
        if (!name) name = el['@_Name'] || '';
        if (!code) code = el['@_Code'] || '';
    }

    const comment = findString(el, COMMENT_KEYS);

    const table = {
        name, code, comment,
        columns: [], keys: [], indexes: [], references: [],
    };

    // Build column index by ObjectID for resolving key column references
    const colById = {};

    // Parse columns
    const children = findContainer(el, CHILDERN_KEYS) || el;
    const columnsContainer = findContainer(children, COLUMNS_CONTAINER_KEYS);
    const columns = findItems(columnsContainer, COLUMN_ITEM_KEYS);
    for (const col of columns) {
        const parsedCol = parseColumn(col);
        table.columns.push(parsedCol);

        // Index by ObjectID and Id
        const oid = findString(col, OBJECTID_KEYS);
        if (oid) colById[oid] = parsedCol;
        const id = col['@_Id'];
        if (id) colById[id] = parsedCol;
    }

    // Determine Primary Key reference
    let pkRefId = null;
    const pkContainer = findContainer(el, ['c:PrimaryKey', 'PrimaryKey']);
    if (pkContainer) {
        const pkKeys = findItems(pkContainer, KEY_ITEM_KEYS);
        if (pkKeys.length > 0) {
            pkRefId = pkKeys[0]['@_Ref'] || findString(pkKeys[0], OBJECTID_KEYS);
            if (!pkRefId) pkRefId = pkKeys[0]['@_Id'];
        }
    }

    // Parse keys — in PowerDesigner 16.5, c:Keys contains Key objects and c:PrimaryKey points to the PK
    const keysContainer = findContainer(children, KEYS_CONTAINER_KEYS);
    const keys = findItems(keysContainer, KEY_ITEM_KEYS);
    for (const key of keys) {
        const parsedKey = parseKey(key, colById, pkRefId);
        table.keys.push(parsedKey);
    }

    // Parse indexes
    const indexesContainer = findContainer(children, INDEXES_CONTAINER_KEYS);
    const indexes = findItems(indexesContainer, INDEX_ITEM_KEYS);
    for (const idx of indexes) {
        table.indexes.push(parseIndex(idx, colById));
    }

    // Mark PK columns。外键不在这里标——PDM 的外键定义在 c:References（见 attachReference），
    // c:Keys 里除主键外是候选键（AK），按 FK 标记在语义上是错的。
    for (const key of table.keys) {
        if (key.type !== 'PK') continue;
        for (const col of table.columns) {
            if (key.columns.includes(col.name) || key.columns.includes(col.code)) {
                col.isPrimaryKey = true;
            }
        }
    }

    return {
        table,
        colById,
        xmlId: el['@_Id'] || '',
    };
}

function parseColumn(el) {
    const displayName = findString(el, NAME_KEYS);
    const physicalName = findString(el, CODE_KEYS);

    // PowerDesigner: a:Name = Chinese display name, a:Code = English physical column name
    // Always prefer the physical code name as the column name, put display name in comment
    const col = {
        name: physicalName || displayName || '',
        code: physicalName || displayName || '',
        type: '',
        length: null,
        precision: null,
        allowNull: true,
        defaultValue: '',
        comment: '',
        isPrimaryKey: false,
        isForeignKey: false,
    };

    // Build comment: Chinese name first, then original PDM comment if different
    const origComment = findString(el, COMMENT_KEYS);
    if (displayName && displayName !== physicalName) {
        col.comment = origComment ? displayName + ' — ' + origComment : displayName;
    } else {
        col.comment = origComment;
    }

    const dtype = findString(el, DATATYPE_KEYS);
    // 逗号后允许空格：DECIMAL(10, 2) 与 DECIMAL(10,2) 都要能拆出长度/精度
    const typeMatch = dtype.match(/^(\w+)\s*\((\d+)(?:\s*,\s*(\d+))?\)$/i);
    if (typeMatch) {
        col.type = typeMatch[1];
        col.length = parseInt(typeMatch[2], 10);
        if (typeMatch[3]) col.precision = parseInt(typeMatch[3], 10);
    } else if (dtype) {
        col.type = dtype;
    }

    const len = findString(el, LENGTH_KEYS);
    if (len) {
        const n = parseInt(len, 10);
        if (!isNaN(n)) col.length = n;
    }

    const prec = findString(el, PRECISION_KEYS);
    if (prec) {
        const n = parseInt(prec, 10);
        if (!isNaN(n)) col.precision = n;
    }

    // Nullable: 新版使用 Column.Mandatory（1/Y 为必填，0/N 为可选），
    // 老版使用 AllowNull（N/NO/FALSE/0 为不可空）。两者都走候选键以兼容无前缀导出。
    const mandatory = findString(el, MANDATORY_KEYS);
    if (mandatory !== '') {
        const m = mandatory.toUpperCase();
        col.allowNull = !(m === '1' || m === 'Y' || m === 'YES' || m === 'TRUE');
    } else {
        const nullStr = (findString(el, ALLOWNULL_KEYS) || '').toUpperCase();
        col.allowNull = nullStr !== 'N' && nullStr !== 'NO' && nullStr !== 'FALSE' && nullStr !== '0';
    }

    col.defaultValue = findString(el, DEFAULT_KEYS);

    return col;
}

function resolveColumnName(ref, colById) {
    if (!ref) return '';
    const col = colById[ref];
    if (col) return col.name || col.code || '';
    // 解析失败的内部 Id（如 "o789"）对用户没有意义，直接跳过而不是泄漏到界面
    return '';
}

function parseKey(el, colById, pkRefId) {
    const key = {
        name: findString(el, NAME_KEYS),
        type: 'AK', // 默认候选键；只有被 c:PrimaryKey 指向的才是 PK
        columns: [],
        refTable: '',
        refColumns: [],
    };

    // Determine if this key is the primary key or an alternate key
    const keyObjId = findString(el, OBJECTID_KEYS) || el['@_Ref'];
    const keyId = el['@_Id'];

    if (pkRefId && (keyObjId === pkRefId || keyId === pkRefId || el['@_Ref'] === pkRefId)) {
        key.type = 'PK';
    }

    // Columns — PowerDesigner 16.5 uses c:Key.Columns with o:Column Ref references
    const children = findContainer(el, CHILDERN_KEYS) || el;
    const keyColsContainer = findContainer(children, ['c:Key.Columns', 'Key.Columns', 'c:Columns', 'Columns']);

    if (keyColsContainer) {
        const keyCols = findItems(keyColsContainer, COLUMN_ITEM_KEYS);
        for (const col of keyCols) {
            const ref = col['@_Ref'];
            const colName = resolveColumnName(ref, colById);
            if (colName) key.columns.push(colName);
        }
    }

    // Try direct column name lookup for plain XML format
    if (!key.columns.length && keyColsContainer) {
        const keyCols = findItems(keyColsContainer, COLUMN_ITEM_KEYS);
        for (const col of keyCols) {
            const colName = findString(col, NAME_KEYS) || findString(col, CODE_KEYS);
            if (colName) key.columns.push(colName);
        }
    }

    return key;
}

function parseIndex(el, colById) {
    const idx = {
        name: findString(el, NAME_KEYS),
        columns: [],
        isUnique: false,
    };

    const uniqueStr = (findString(el, UNIQUE_KEYS) || '').toUpperCase();
    idx.isUnique = uniqueStr === 'Y' || uniqueStr === 'YES' || uniqueStr === 'TRUE' || uniqueStr === '1';

    const children = findContainer(el, CHILDERN_KEYS) || el;
    // PD 16.5+ uses c:IndexColumns; older versions use c:Columns. Try both.
    const columnsContainer =
        findContainer(children, ['c:IndexColumns', 'IndexColumns']) ||
        findContainer(children, COLUMNS_CONTAINER_KEYS);

    if (columnsContainer) {
        // Items may be o:IndexColumn wrappers around an o:Column, or direct o:Column refs.
        // 包装层结构：c:IndexColumns → o:IndexColumn → c:Column(容器) → o:Column Ref
        const columns = findItems(columnsContainer, ['o:IndexColumn', 'IndexColumn', ...COLUMN_ITEM_KEYS]);
        for (const col of columns) {
            const holder = findContainer(col, ['c:Column', 'Column']);
            const inner = holder ? (findItems(holder, COLUMN_ITEM_KEYS)[0] || col) : col;
            const ref = inner['@_Ref'] || findString(inner, OBJECTID_KEYS);
            if (ref) {
                const colName = resolveColumnName(ref, colById);
                if (colName) idx.columns.push(colName);
            } else {
                const colName = findString(inner, NAME_KEYS) || findString(inner, CODE_KEYS);
                if (colName) idx.columns.push(colName);
            }
        }
    }

    return idx;
}

module.exports = { parsePDM, parsePDMWithMeta };
