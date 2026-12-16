'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parsePDM, parsePDMWithMeta } = require('../pdm_parser');

function writeTmp(name, data, encoding) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdm-parser-test-'));
    const p = path.join(dir, name);
    fs.writeFileSync(p, data, encoding);
    return p;
}

test('Mandatory / AllowNull 对 a:、o:、无前缀三种写法一致', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<Model><o:Table Id="T1"><a:Name>t</a:Name><a:Code>T</a:Code><c:Columns>
<o:Column Id="C1"><a:Name>id</a:Name><a:Code>ID</a:Code><a:Column.Mandatory>1</a:Column.Mandatory></o:Column>
<o:Column Id="C2"><a:Name>n</a:Name><a:Code>N</a:Code><Column.Mandatory>1</Column.Mandatory></o:Column>
<o:Column Id="C3"><a:Name>o</a:Name><a:Code>O</a:Code><o:Column.Mandatory>0</o:Column.Mandatory></o:Column>
<o:Column Id="C4"><a:Name>a</a:Name><a:Code>A</a:Code><a:AllowNull>N</a:AllowNull></o:Column>
<o:Column Id="C5"><a:Name>y</a:Name><a:Code>Y</a:Code><a:AllowNull>Y</a:AllowNull></o:Column>
</c:Columns></o:Table></Model>`;
    const cols = parsePDM(writeTmp('mandatory.pdm', xml, 'utf8'))[0].columns;
    assert.deepEqual(cols.map(c => [c.code, c.allowNull]), [
        ['ID', false], ['N', false], ['O', true], ['A', false], ['Y', true],
    ]);
});

test('XML 文本保真：前导零、科学计数、布尔样字面量都不被强转', () => {
    const xml = `<Model><o:Table Id="T1"><a:Name>00042</a:Name><a:Code>T</a:Code><a:Comment>00123</a:Comment><c:Columns>
<o:Column Id="C1"><a:Name>金额</a:Name><a:Code>AMT</a:Code><a:DataType>decimal(10, 2)</a:DataType><a:Default>1e3</a:Default><a:Comment>007</a:Comment></o:Column>
<o:Column Id="C2"><a:Name>flag</a:Name><a:Code>FLAG</a:Code><a:DataType>varchar(10)</a:DataType><a:Default>true</a:Default><a:Comment>true</a:Comment></o:Column>
</c:Columns></o:Table></Model>`;
    const t = parsePDM(writeTmp('fidelity.pdm', xml, 'utf8'))[0];
    assert.equal(t.name, '00042');
    assert.equal(t.comment, '00123');
    assert.deepEqual(t.columns.map(c => [c.type, c.length, c.precision, c.defaultValue, c.comment]), [
        ['decimal', 10, 2, '1e3', '金额 — 007'],
        ['varchar', 10, null, 'true', 'flag — true'],
    ]);
});

test('UTF-16LE/BE、BOM 与无 BOM 均能解码中文', () => {
    const xml = `<?xml version="1.0" encoding="utf-16"?><Model><o:Table Id="T1"><a:Name>中文表</a:Name><a:Code>T_CN</a:Code></o:Table></Model>`;
    const le = Buffer.from(xml, 'utf16le');
    const be = Buffer.from(le); be.swap16();
    const cases = [
        ['le-bom', Buffer.concat([Buffer.from([0xFF, 0xFE]), le])],
        ['be-bom', Buffer.concat([Buffer.from([0xFE, 0xFF]), be])],
        ['le-nobom', le],
        ['be-nobom', be],
    ];
    for (const [name, buf] of cases) {
        const tables = parsePDM(writeTmp(name + '.pdm', buf));
        assert.equal(tables.length, 1, name);
        assert.equal(tables[0].name, '中文表', name);
        assert.equal(tables[0].code, 'T_CN', name);
    }
});

test('PK/AK、索引与列级外键解析保持正确', () => {
    const xml = `<Model>
<o:Table Id="P"><a:Name>父表</a:Name><a:Code>PARENT</a:Code><c:Columns>
<o:Column Id="PC1"><a:Name>ID</a:Name><a:Code>ID</a:Code><a:DataType>int</a:DataType><a:Column.Mandatory>1</a:Column.Mandatory></o:Column>
</c:Columns><c:Keys><o:Key Id="K1"><a:Name>PK_PARENT</a:Name><c:Key.Columns><o:Column Ref="PC1"/></c:Key.Columns></o:Key></c:Keys><c:PrimaryKey><o:Key Ref="K1"/></c:PrimaryKey></o:Table>
<o:Table Id="C"><a:Name>子表</a:Name><a:Code>CHILD</a:Code><c:Columns>
<o:Column Id="CC1"><a:Name>PID</a:Name><a:Code>PID</a:Code><a:DataType>int</a:DataType></o:Column>
<o:Column Id="CC2"><a:Name>NAME</a:Name><a:Code>NAME</a:Code><a:DataType>varchar(20)</a:DataType></o:Column>
</c:Columns><c:Keys><o:Key Id="K2"><a:Name>AK_CHILD</a:Name><c:Key.Columns><o:Column Ref="CC1"/></c:Key.Columns></o:Key></c:Keys>
<c:Indexes><o:Index Id="I1"><a:Name>IDX_NAME</a:Name><a:Unique>1</a:Unique><c:IndexColumns><o:IndexColumn><c:Column><o:Column Ref="CC2"/></c:Column></o:IndexColumn></c:IndexColumns></o:Index></c:Indexes></o:Table>
<c:References><o:Reference Id="R1"><a:Name>FK_PARENT_CHILD</a:Name><c:ParentTable><o:Table Ref="P"/></c:ParentTable><c:ChildTable><o:Table Ref="C"/></c:ChildTable>
<c:Joins><o:ReferenceJoin><c:Object1><o:Column Ref="PC1"/></c:Object1><c:Object2><o:Column Ref="CC1"/></c:Object2></o:ReferenceJoin></c:Joins></o:Reference></c:References>
</Model>`;
    const tables = parsePDM(writeTmp('rel.pdm', xml, 'utf8'));
    const parent = tables.find(t => t.code === 'PARENT');
    const child = tables.find(t => t.code === 'CHILD');
    assert.deepEqual(parent.keys.map(k => [k.type, k.columns]), [['PK', ['ID']]]);
    assert.equal(parent.columns[0].isPrimaryKey, true);
    assert.deepEqual(child.keys.map(k => [k.type, k.columns]), [['AK', ['PID']]]);
    assert.deepEqual(child.indexes, [{ name: 'IDX_NAME', columns: ['NAME'], isUnique: true }]);
    assert.deepEqual(child.references, [{ name: 'FK_PARENT_CHILD', refTable: 'PARENT', refColumns: ['ID'], columns: ['PID'] }]);
    assert.equal(child.columns.find(c => c.code === 'PID').isForeignKey, true);
    assert.equal(child.columns.find(c => c.code === 'NAME').isForeignKey, false);
});

test('parsePDMWithMeta 返回解析时的 sourceStat，供缓存绑定', () => {
    const file = writeTmp('meta.pdm', '<Model><o:Table Id="T1"><a:Name>T</a:Name><a:Code>T</a:Code></o:Table></Model>', 'utf8');
    const r = parsePDMWithMeta(file);
    const stat = fs.statSync(file);
    assert.deepEqual(r.sourceStat, { size: stat.size, mtimeMs: stat.mtimeMs });
    assert.equal(r.tables.length, 1);
});
