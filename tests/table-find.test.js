'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parsePDM } = require('../pdm_parser');
const TableFind = require('../frontend/js/table-find.js');

test('normalizeQuery：去首尾空白并转小写，空值安全', () => {
    assert.equal(TableFind.normalizeQuery('  User_ID  '), 'user_id');
    assert.equal(TableFind.normalizeQuery('用户 名称'), '用户 名称');
    assert.equal(TableFind.normalizeQuery(''), '');
    assert.equal(TableFind.normalizeQuery(null), '');
    assert.equal(TableFind.normalizeQuery(undefined), '');
});

test('columnMatches：字段名/代码/类型/长度/精度/默认值/注释/PK/FK 均可命中', () => {
    const col = {
        name: 'USER_ID',
        code: 'USER_ID',
        type: 'varchar',
        length: 32,
        precision: null,
        defaultValue: '0',
        comment: '用户编号 — 主键关联',
        isPrimaryKey: true,
        isForeignKey: false,
    };
    const hit = (raw) => TableFind.columnMatches(col, TableFind.normalizeQuery(raw));
    assert.equal(hit('user_id'), true, '字段名不区分大小写');
    assert.equal(hit('  USER  '), true, '查询词先 trim');
    assert.equal(hit('varchar'), true, '数据类型');
    assert.equal(hit('32'), true, '长度');
    assert.equal(hit('用户编号'), true, '中文注释');
    assert.equal(hit('主键关联'), true, '注释后半段');
    assert.equal(hit('pk'), true, '主键标记');
    assert.equal(hit('fk'), false, '非外键不命中 FK');
    assert.equal(hit('不存在'), false);
});

test('columnMatches：空查询全量命中，空列对象不崩溃', () => {
    assert.equal(TableFind.columnMatches({ name: 'A' }, ''), true);
    assert.equal(TableFind.columnMatches(null, 'a'), false);
    assert.equal(TableFind.columnMatches(undefined, ''), true);
    assert.equal(TableFind.columnText(null), '');
});

test('columnMatches：长度与精度按数字匹配（null 不产生 "null" 噪声）', () => {
    const col = { name: 'AMOUNT', type: 'decimal', length: 10, precision: 2, defaultValue: '' };
    assert.equal(TableFind.columnMatches(col, '2'), true);
    assert.equal(TableFind.columnMatches(col, 'null'), false);
    assert.equal(TableFind.columnMatches(col, '10'), true);
});

test('解析器输出直接可用于表内查找（真实 PDM 字段名对齐）', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<Model><o:Table Id="T1"><a:Name>用户表</a:Name><a:Code>T_USER</a:Code><c:Columns>
<o:Column Id="C1"><a:Name>用户编号</a:Name><a:Code>USER_ID</a:Code><a:DataType>varchar(32)</a:DataType><a:Default>0</a:Default><a:Comment>用户主键</a:Comment><a:Column.Mandatory>1</a:Column.Mandatory></o:Column>
<o:Column Id="C2"><a:Name>创建时间</a:Name><a:Code>CREATE_TIME</a:Code><a:DataType>datetime</a:DataType><a:Comment>记录创建时间</a:Comment></o:Column>
</c:Columns></o:Table></Model>`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdm-find-test-'));
    const file = path.join(dir, 'find.pdm');
    fs.writeFileSync(file, xml, 'utf8');
    const columns = parsePDM(file)[0].columns;

    const query = (raw) => TableFind.normalizeQuery(raw);
    assert.deepEqual(columns.filter(c => TableFind.columnMatches(c, query('user_id'))).map(c => c.code), ['USER_ID']);
    assert.deepEqual(columns.filter(c => TableFind.columnMatches(c, query('创建时间'))).map(c => c.code), ['CREATE_TIME']);
    assert.deepEqual(columns.filter(c => TableFind.columnMatches(c, query('varchar'))).map(c => c.code), ['USER_ID']);
    assert.deepEqual(columns.filter(c => TableFind.columnMatches(c, query('记录创建'))).map(c => c.code), ['CREATE_TIME']);
    assert.equal(columns.filter(c => TableFind.columnMatches(c, query(''))).length, 2);
});
