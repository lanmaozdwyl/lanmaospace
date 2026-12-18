import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeBackupBook, planBackupFiles} from '../lib/reader-backup.mjs';

const payload = {app:'lanmao-reader-backup', version:2, exportedAt:'2026-12-17T12:00:00Z',
    learning:[{type:'note', value:{goal:'读完这一章'}}], lastProgress:{bookId:'one', page:5}};

test('PDF 以三字节边界分块，中文标题、引号和跨块二进制均可无损还原', async () => {
    const bytes = Uint8Array.from({length:65537}, (_, i) => i % 256);
    const book = {id:'one', title:'中文 "引号"', format:'pdf', pdfData:bytes.buffer, _blobUrl:'blob:private'};
    const body = encodeBackupBook(book);
    const encoded = JSON.parse(await body.text());
    assert.equal(encoded.title, book.title);
    assert.equal('_blobUrl' in encoded, false);
    assert.deepEqual(Buffer.from(encoded.pdfDataBase64, 'base64'), Buffer.from(bytes));
    assert.equal(encodeBackupBook(book, body.size - 1), null);
    assert.equal(encodeBackupBook(book, body.size).size, body.size);
    assert.equal(encodeBackupBook({...book, pdfData:{byteLength:48 * 1024 * 1024}}, 64 * 1024 * 1024), null);
});

test('备份按实际字节分卷，首卷保留记录，每本书只出现一次，各卷独立可读', async () => {
    const entries = ['one','two','three'].map(id => ({id, title:id,
        body: encodeBackupBook({id, title:id, chapters:[{title:'起点', content:['中'.repeat(150)]}]})}));
    const whole = planBackupFiles(payload, entries).files[0];
    assert.equal(planBackupFiles(payload, entries, whole.size).files.length, 1);
    const {files, omitted} = planBackupFiles(payload, entries, 900);
    assert.equal(files.length, 3);
    assert.equal(omitted.length, 0);
    const ids = [];
    for (const [i, file] of files.entries()) {
        assert.ok(file.size <= 900);
        const data = JSON.parse(await file.text());
        assert.equal(data.app, payload.app);
        assert.equal(data.version, 2);
        assert.deepEqual(data.part, {index:i+1, count:3});
        assert.deepEqual(data.learning, i === 0 ? payload.learning : undefined);
        ids.push(...data.customBooks.map(book => book.id));
    }
    assert.deepEqual(ids, ['one','two','three']);
    assert.equal(planBackupFiles(payload, [], 50).files.length, 0);
});
