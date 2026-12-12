const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const express = require('express');
process.env.DB_PATH = ':memory:';
Object.assign(process.env, { FEISHU_APP_ID: 'test', FEISHU_APP_SECRET: 'test' });
const db = require('../dist/packages/server/src/db').default;
const { sortSigners, pendingPredecessor } = require('../dist/packages/server/src/services/workflow');
const { authorizeSigner, requireSigner } = require('../dist/packages/server/src/services/auth');
const { normalizePublicUrl } = require('../dist/packages/server/src/services/public-url');
const realFetch = global.fetch;
const people = { ou_z: { name: '张三', mobile: '+8613800000001' }, ou_l: { name: '李四', mobile: '+8613800000002' } };
let uploadedCount = 0;
let failWriteback = false;
let failRecordRead = false;
let contactRequests = 0;
let loginMobile = '+8613900000002';
const extraFields = [{ field_name: '姓名', field_id: 'name', type: 3 }, { field_name: '手机号码', field_id: 'phone', type: 1 }, { field_name: '签字人2', field_id: 'name2', type: 1 }, { field_name: '手机号2', field_id: 'phone2', type: 13 }];
const tableFields = [{ nameField: '姓名', phoneField: '手机号码' }, { nameField: '签字人2', phoneField: '手机号2' }];
const writtenRecords = new Map();
global.fetch = async (url, options = {}) => {
  if (String(url).startsWith('http://127.0.0.1:')) return realFetch(url, options);
  const value = String(url);
  if (value.includes('tenant_access_token')) return Response.json({ code: 0, tenant_access_token: 'token', expire: 7200 });
  if (value.includes('/oauth/v3/token')) {
    const body = Object.fromEntries(new URLSearchParams(options.body));
    assert.equal(body.grant_type, 'authorization_code');
    assert.equal(body.client_id, 'test');
    return Response.json({ code: 0, access_token: 'test-user-token' });
  }
  if (value.includes('/authen/v1/user_info')) return Response.json({ code: 0, data: { name: '飞书昵称不会用作匹配', mobile: loginMobile } });
  if (value.includes('/contact/v3/users/')) { contactRequests++; return Response.json({ code: 0, data: { user: people[value.split('/users/')[1].split('?')[0]] } }); }
  if (value.includes('/fields')) return Response.json({ code: 0, data: { items: [...extraFields, { field_name: '签字人', field_id: 'person', type: 11 }, { field_name: '签字状态', field_id: 'status', type: 1 }, { field_name: '签名图片', field_id: 'images', type: 17 }] } });
  if (value.includes('/medias/upload_all')) {
    if (failWriteback) return Response.json({ code: 1, msg: '模拟上传失败' });
    return Response.json({ code: 0, data: { file_token: `file_${++uploadedCount}` } });
  }
  if (value.includes('/records/')) {
    if (failRecordRead) return Response.json({ code: 91403, msg: '模拟表格访问权限不足' });
    const recordId = value.split('/records/')[1];
    const fields = writtenRecords.get(recordId) || { 签字人: [{ id: 'ou_z' }, { id: 'ou_l' }], 姓名: '测试记录', 签名图片: [{ file_token: 'existing_attachment' }] };
    if (options.method === 'PUT') writtenRecords.set(recordId, { ...fields, ...JSON.parse(options.body).fields });
    return Response.json({ code: 0, data: { record: { fields: writtenRecords.get(recordId) || fields } } });
  }
  throw new Error(`Unexpected external request: ${value}`);
};
const app = express();
app.use(express.json({ limit: '3mb' }));
app.use('/api/sessions', require('../dist/packages/server/src/routes/sessions').default);
app.use('/api/sign', require('../dist/packages/server/src/routes/sign').default);
app.use('/api/auth/feishu', require('../dist/packages/server/src/routes/feishu-login').default);
app.use('/uploads', require('../dist/packages/server/src/services/signature-url').protectSignature, express.static(require('node:path').resolve('uploads')));
const server = app.listen(0, '127.0.0.1');
const ready = new Promise(resolve => server.once('listening', resolve));
async function api(path, data, token) {
  await ready;
  const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: data === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  return res.json();
}
const body = (mode, verifyIdentity = true) => ({ identityMode: 'legacy', appToken: 'app', tableId: 'table', tableName: '测试', fields: [{ id: 'name', name: '姓名', type: 1, selected: true, order: 0 }], recordIds: ['rec'], formName: '测试确认单', signMode: mode, verifyIdentity, personField: '签字人', signers: mode === 'single' && verifyIdentity ? [{ id: 'ou_l' }] : [] });
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ5kAAAAASUVORK5CYII=';
const sign = (signerId) => ({ recordId: 'rec', signerId, signerName: '伪造姓名', signatureData: png });

test('pinyin ordering and sequential predecessors', () => {
  const signers = sortSigners([{ id: 'z', name: '张三' }, { id: 'l', name: '李四' }, { id: 'w', name: '王五' }]);
  assert.deepEqual(signers.map(s => s.name), ['李四', '王五', '张三']);
  assert.equal(pendingPredecessor('sequential', signers, [{ signer_id: 'l', status: 'pending' }], 'z').id, 'l');
  assert.equal(pendingPredecessor('multi', signers, [{ signer_id: 'l', status: 'pending' }], 'z'), undefined);
});

test('public URLs preserve deployment prefixes and reject unusable production addresses', () => {
  assert.equal(normalizePublicUrl('https://www.geeksdom.com.cn/esign///', true), 'https://www.geeksdom.com.cn/esign');
  for (const value of ['http://localhost:3001', 'https://localhost', 'https://127.0.0.1', 'https://192.168.1.2', 'https://0.0.0.0', 'https://user:password@example.com', 'https://example.com/?x=1', 'https://example.com/#test']) {
    assert.throws(() => normalizePublicUrl(value, true));
  }
});

test('backend cannot create a QR session when Feishu record access fails', async () => {
  const before = db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count;
  failRecordRead = true;
  try {
    const result = await api('/api/sessions', body('single', false));
    assert.notEqual(result.code, 0);
    assert.match(result.message, /后端无法读取/);
    assert.match(result.message, /91403/);
    assert.ok(!result.message.includes('模拟表格访问权限不足'));
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count, before);
  } finally { failRecordRead = false; }
});

test('four modes, full phone matching, scoped authorization and sequence enforcement', async () => {
  const plain = await api('/api/sessions', body('single', false));
  assert.equal(plain.code, 0);
  const plainId = plain.data.sessionId;
  const unlocked = await api(`/api/sessions/${plainId}/verify-phone`, {});
  assert.equal(unlocked.data.verified, true);
  const plainSubmit = await api(`/api/sign/${plainId}/sign`, sign(unlocked.data.signer.signerId));
  assert.equal(plainSubmit.code, 0);
  assert.equal(plainSubmit.data.writebackSuccess, true);
  assert.equal(writtenRecords.get('rec').签字状态, '已签');
  assert.equal(writtenRecords.get('rec').签名图片[0].file_token, 'existing_attachment');
  assert.notEqual((await api(`/api/sign/${plainId}/sign`, sign(unlocked.data.signer.signerId))).code, 0);

  const single = await api('/api/sessions', body('single'));
  assert.equal(single.code, 0);
  const id = single.data.sessionId;
  assert.notEqual((await api(`/api/sessions/${id}/records/rec?signerId=ou_l`)).code, 0);
  assert.notEqual((await api(`/api/sign/${id}/sign`, sign('ou_l'))).code, 0);
  for (const phone of ['', '0002', '13800000001', 13800000002]) {
    assert.notEqual((await api(`/api/sessions/${id}/verify-phone`, { signerId: 'ou_l', phone })).code, 0);
  }
  assert.notEqual((await api(`/api/sessions/${id}/verify-phone`, { signerId: 'ou_l', code: '123456' })).code, 0);
  const verified = await api(`/api/sessions/${id}/verify-phone`, { signerId: 'ou_l', phone: '13800000002' });
  assert.equal(verified.code, 0);
  assert.ok(verified.data.authToken);
  assert.equal(verified.data.signer.phone, '138****0002');
  assert.equal((await api(`/api/sessions/${id}/records/rec?signerId=ou_l`, undefined, verified.data.authToken)).code, 0);
  assert.notEqual((await api(`/api/sessions/${id}/records/rec?signerId=ou_z`, undefined, verified.data.authToken)).code, 0);
  const info = await api(`/api/sessions/${id}`);
  assert.equal(info.data.signers[0].phone, undefined);
  assert.match(info.data.signers[0].maskedPhone, /\*\*\*\*/);

  const seq = await api('/api/sessions', body('sequential', false));
  assert.equal(seq.code, 0);
  const sid = seq.data.sessionId;
  const seqInfo = await api(`/api/sessions/${sid}`);
  assert.deepEqual(seqInfo.data.signers.map(s => s.name), ['李四', '张三']);
  assert.equal(seqInfo.data.verifyIdentity, true);
  assert.equal(seqInfo.data.signers[0].canSign, true);
  assert.equal(seqInfo.data.signers[1].canSign, false);
  assert.equal(seqInfo.data.signers[1].waitingFor, '李四');
  assert.match((await api(`/api/sessions/${sid}/verify-phone`, { signerId: 'ou_z', phone: '13800000001' })).message, /等待李四/);
  // Seed authorization only in isolated test storage to exercise a direct bypass attempt.
  const token = 'second-signer-test-token';
  db.prepare('INSERT INTO signer_auth VALUES(?,?,?,?)').run(createHash('sha256').update(token).digest('hex'), sid, 'ou_z', Date.now() + 300000);
  assert.match((await api(`/api/sign/${sid}/sign`, sign('ou_z'), token)).message, /等待李四/);
  const first = await api(`/api/sessions/${sid}/verify-phone`, { signerId: 'ou_l', phone: '13800000002' });
  assert.equal((await api(`/api/sign/${sid}/sign`, sign('ou_l'), first.data.authToken)).code, 0);
  assert.equal(writtenRecords.get('rec').签字状态, '部分已签');
  assert.equal((await api(`/api/sessions/${sid}`)).data.signers[1].canSign, true);
  assert.notEqual((await api(`/api/sign/${id}/sign`, sign('ou_l'), first.data.authToken)).code, 0);

  const multi = await api('/api/sessions', body('multi', false));
  assert.equal(multi.code, 0);
  const mid = multi.data.sessionId;
  const second = await api(`/api/sessions/${mid}/verify-phone`, { signerId: 'ou_z', phone: '13800000001' });
  const responses = await Promise.all([api(`/api/sign/${mid}/sign`, sign('ou_z'), second.data.authToken), api(`/api/sign/${mid}/sign`, sign('ou_z'), second.data.authToken)]);
  assert.equal(responses.filter(r => r.code === 0).length, 1);
  const before = writtenRecords.get('rec').签名图片.length;
  const other = await api(`/api/sessions/${mid}/verify-phone`, { signerId: 'ou_l', phone: '13800000002' });
  assert.equal((await api(`/api/sign/${mid}/sign`, sign('ou_l'), other.data.authToken)).data.writebackSuccess, true);
  assert.equal(writtenRecords.get('rec').签名图片.length, before + 1);
  assert.equal(writtenRecords.get('rec').签字状态, '全部已签');
  const status = await api(`/api/sessions/${mid}/status`);
  assert.equal(status.data.signedCount, 1);
  assert.deepEqual(status.data.records[0].signers.map(s => s.name), ['李四', '张三']);
});

test('directory phones are authoritative, masked and require permissions; plain mode needs no directory', async () => {
  const participants = await api('/api/sessions/participants', body('multi'));
  assert.equal(participants.code, 0);
  assert.deepEqual(participants.data.map(s => s.maskedPhone), ['138****0002', '138****0001']);
  assert.ok(participants.data.every(s => !('phone' in s)));
  const configured = await api('/api/sessions', { ...body('single'), signers: [{ id: 'ou_l', phone: '13999999999' }] });
  assert.equal(configured.code, 0);
  const path = '/api/sessions/' + configured.data.sessionId + '/verify-phone';
  assert.notEqual((await api(path, { signerId: 'ou_l', phone: '13999999999' })).code, 0);
  assert.equal((await api(path, { signerId: 'ou_l', phone: '+86 13800000002' })).code, 0);
  const mobile = people.ou_l.mobile;
  delete people.ou_l.mobile;
  try {
    const blocked = await api('/api/sessions', body('single'));
    assert.match(blocked.message, /手机号读取权限/);
    const plain = await api('/api/sessions', body('single', false));
    assert.equal(plain.code, 0);
    assert.equal((await api('/api/sessions/' + plain.data.sessionId + '/records/rec')).code, 0);
  } finally { people.ou_l.mobile = mobile; }
  await ready;
  const removed = await realFetch('http://127.0.0.1:' + server.address().port + path.replace('verify-phone','send-code'), { method: 'POST' });
  assert.equal(removed.status, 404);
});

test('sequential signing unlocks only after every record of the previous signer is signed', async () => {
  const config = { ...body('sequential'), recordIds: ['rec_a', 'rec_b'] };
  const session = await api('/api/sessions', config);
  const id = session.data.sessionId;
  const authorize = signerId => {
    const token = `${id}:${signerId}`;
    db.prepare('INSERT INTO signer_auth VALUES(?,?,?,?)').run(createHash('sha256').update(token).digest('hex'), id, signerId, Date.now() + 300000);
    return token;
  };
  const firstToken = authorize('ou_l');
  const secondToken = authorize('ou_z');
  const submit = (recordId, signerId, token) => api(`/api/sign/${id}/sign`, { ...sign(signerId), recordId }, token);
  assert.equal((await submit('rec_a', 'ou_l', firstToken)).code, 0);
  assert.match((await submit('rec_a', 'ou_z', secondToken)).message, /等待李四/);
  const progress = await api(`/api/sessions/${id}/status`);
  assert.equal(progress.data.records[0].signers[1].waitingFor, '李四');
  assert.equal((await submit('rec_b', 'ou_l', firstToken)).code, 0);
  assert.equal((await submit('rec_a', 'ou_z', secondToken)).code, 0);
  assert.equal((await submit('rec_b', 'ou_z', secondToken)).code, 0);
  assert.equal((await api(`/api/sessions/${id}/status`)).data.signedCount, 2);
});

test('simultaneous signers preserve every attachment during writeback', async () => {
  const session = await api('/api/sessions', { ...body('multi'), recordIds: ['concurrent'] });
  const id = session.data.sessionId;
  const results = await Promise.all(['ou_z', 'ou_l'].map(signerId => {
    const token = `${id}:${signerId}`;
    db.prepare('INSERT INTO signer_auth VALUES(?,?,?,?)').run(createHash('sha256').update(token).digest('hex'), id, signerId, Date.now() + 300000);
    return api(`/api/sign/${id}/sign`, { ...sign(signerId), recordId: 'concurrent' }, token);
  }));
  assert.ok(results.every(result => result.code === 0 && result.data.writebackSuccess));
  assert.equal(writtenRecords.get('concurrent').签名图片.length, 3);
  assert.equal(writtenRecords.get('concurrent').签字状态, '全部已签');
});

test('writeback failure keeps the signature and reports the failure accurately', async () => {
  const session = await api('/api/sessions', body('single', false));
  failWriteback = true;
  try {
    const result = await api(`/api/sign/${session.data.sessionId}/sign`, sign());
    assert.equal(result.code, 0);
    assert.equal(result.data.success, true);
    assert.equal(result.data.writebackSuccess, false);
    assert.match(result.data.message, /回写失败/);
    assert.equal((await api(`/api/sessions/${session.data.sessionId}/status`)).data.signedCount, 1);
    const row = db.prepare('SELECT * FROM sign_records WHERE session_id=?').get(session.data.sessionId);
    assert.ok(require('node:fs').existsSync(row.signature_path));
  } finally { failWriteback = false; }
});

test('wrong full numbers are rate limited and expired or cross-signer tokens cannot authorize', async () => {
  const created = await api('/api/sessions', body('multi'));
  const session = db.prepare('SELECT * FROM sessions WHERE id=?').get(created.data.sessionId);
  const signer = JSON.parse(session.signers)[0];
  for (let i = 0; i < 10; i++) assert.throws(() => authorizeSigner(session, signer, '13999999999', 'limit-test'), /不一致/);
  assert.throws(() => authorizeSigner(session, signer, signer.phone, 'another-ip'), /频繁/);
  db.prepare('DELETE FROM auth_limits WHERE scope=?').run('signer:' + session.id + ':' + signer.id);
  const token = authorizeSigner(session, signer, signer.phone, 'expiry-test');
  const req = { headers: { authorization: 'Bearer ' + token } };
  assert.doesNotThrow(() => requireSigner(req, session, signer.id));
  assert.throws(() => requireSigner(req, session, 'ou_z'), /失效/);
  db.prepare('UPDATE signer_auth SET expires_at=? WHERE token_hash=?').run(Date.now() - 1, createHash('sha256').update(token).digest('hex'));
  assert.throws(() => requireSigner(req, session, signer.id), /失效/);
});

test('external signers use reserved table phones without directory access and cannot override them', async () => {
  const before = contactRequests;
  writtenRecords.set('external', { 姓名: '张客户', 手机号码: '+86 13900000001', 签字人2: [{ type: 'text', text: '李客户' }], 手机号2: '13900000002' });
  const config = { ...body('multi'), recordIds: ['external'], signerFields: tableFields,
    fields: [...body('multi').fields, { id: 'phone', name: '手机号码', type: 1, selected: true, order: 1 }] };
  const participants = await api('/api/sessions/participants', config);
  assert.equal(participants.code, 0);
  assert.deepEqual(participants.data.map(s => s.name), ['李客户', '张客户']);
  assert.ok(participants.data.every(s => !s.phone && !s.userId));
  const li = participants.data[0].id;
  const zhang = participants.data[1].id;
  const created = await api('/api/sessions', { ...config, signers: participants.data.map(s => ({ ...s, phone: '13888888888', name: '伪造姓名' })) });
  assert.equal(created.code, 0);
  const id = created.data.sessionId;
  const info = await api(`/api/sessions/${id}`);
  assert.deepEqual(info.data.signers.map(s => s.name), ['李客户', '张客户']);
  assert.ok(!JSON.stringify(info).includes('13900000001'));
  assert.ok(info.data.fields.every(f => f.name !== '手机号码'));
  assert.notEqual((await api(`/api/sessions/${id}/verify-phone`, { signerId: zhang, phone: '13888888888' })).code, 0);
  assert.notEqual((await api(`/api/sessions/${id}/verify-phone`, { signerId: zhang, phone: '0001' })).code, 0);
  const authorized = await api(`/api/sessions/${id}/verify-phone`, { signerId: zhang, phone: '13900000001' });
  assert.equal(authorized.code, 0);
  assert.equal((await api(`/api/sign/${id}/sign`, { ...sign(zhang), recordId: 'external' }, authorized.data.authToken)).data.writebackSuccess, true);
  const other = await api(`/api/sessions/${id}/verify-phone`, { signerId: li, phone: '13900000002' });
  assert.equal((await api(`/api/sign/${id}/sign`, { ...sign(li), recordId: 'external' }, other.data.authToken)).data.writebackSuccess, true);
  assert.equal(writtenRecords.get('external').签字状态, '全部已签');
  assert.equal(contactRequests, before);
  // A changed reserved number requires re-reading signers and a new session; existing QR keeps its snapshot.
  writtenRecords.get('external').手机号码 = '13900000003';
  const stale = await api('/api/sessions', { ...config, signers: participants.data });
  assert.match(stale.message, /签字人已变更/);
  const single = await api('/api/sessions', { ...config, signMode: 'single', signerFields: tableFields.slice(0, 1), signers: [] });
  assert.equal(single.code, 0);
  const refreshed = await api(`/api/sessions/${single.data.sessionId}`);
  assert.equal((await api(`/api/sessions/${single.data.sessionId}/verify-phone`, { signerId: refreshed.data.signers[0].id, phone: '13900000003' })).code, 0);
});

test('table signer mappings reject invalid or incomplete cells and skip empty pairs', async () => {
  const config = { ...body('single'), recordIds: ['invalid-table'], signerFields: tableFields, signers: [] };
  const read = () => api('/api/sessions/participants', config);
  writtenRecords.set('invalid-table', { 姓名: '王客户', 手机号码: '13700000001' });
  assert.equal((await read()).data.length, 1);
  assert.notEqual((await api('/api/sessions/participants', { ...config, signerFields: [] })).code, 0);
  assert.notEqual((await api('/api/sessions/participants', { ...config, signerFields: [{ nameField: '签字人', phoneField: '手机号码' }] })).code, 0);
  assert.notEqual((await api('/api/sessions/participants', { ...config, signerFields: [tableFields[0], tableFields[0]] })).code, 0);
  for (const value of ['', 13700000001, '0001', '13700000001,13800000001']) {
    writtenRecords.get('invalid-table').手机号码 = value;
    assert.notEqual((await read()).code, 0);
  }
  writtenRecords.get('invalid-table').手机号码 = '13700000001';
  writtenRecords.get('invalid-table').手机号2 = '13700000002';
  assert.match((await read()).message, /同时填写/);
});

test('table sequential signers unlock in pinyin order after predecessor finishes', async () => {
  writtenRecords.set('external-seq', { 姓名: '张客户', 手机号码: '13600000001', 签字人2: '李客户', 手机号2: '13600000002' });
  const created = await api('/api/sessions', { ...body('sequential'), recordIds: ['external-seq'], signerFields: tableFields, signers: [] });
  assert.equal(created.code, 0);
  const id = created.data.sessionId;
  const info = (await api(`/api/sessions/${id}`)).data;
  const [first, second] = info.signers;
  assert.deepEqual(info.signers.map(s => s.name), ['李客户', '张客户']);
  assert.match((await api(`/api/sessions/${id}/verify-phone`, { signerId: second.id, phone: '13600000001' })).message, /等待李客户/);
  const auth = await api(`/api/sessions/${id}/verify-phone`, { signerId: first.id, phone: '13600000002' });
  assert.equal((await api(`/api/sign/${id}/sign`, { ...sign(first.id), recordId: 'external-seq' }, auth.data.authToken)).code, 0);
  assert.equal((await api(`/api/sessions/${id}/verify-phone`, { signerId: second.id, phone: '13600000001' })).code, 0);
});

const manual = (mode, verifyIdentity = true) => ({ ...body(mode, verifyIdentity), participantMode: 'manual', recordIds: ['manual-' + mode + '-' + verifyIdentity],
  signers: mode === 'single' ? [{ id: 'injected', name: '张客户', phone: '+86 139-0000-0001', userId: 'forged', recordId: 'other' }]
    : [{ id: 'same', name: '张客户', phone: '13900000001' }, { id: 'same', name: '李客户', phone: '13900000002' }] });

test('manual plain signature needs no name, phone or directory and ignores client identities', async () => {
  const before = contactRequests;
  const config = { ...manual('single', false), signers: [{ id: 'injected', name: '', phone: 'invalid', userId: 'forged', recordId: 'other' }] };
  const created = await api('/api/sessions', config);
  assert.equal(created.code, 0);
  const id = created.data.sessionId;
  const signer = JSON.parse(db.prepare('SELECT signers FROM sessions WHERE id=?').get(id).signers)[0];
  assert.equal(signer.name, '签字人');
  assert.notEqual(signer.id, 'injected');
  assert.ok(!signer.phone && !signer.userId && !signer.recordId);
  const submitted = await api(`/api/sign/${id}/sign`, { ...sign(signer.id), recordId: config.recordIds[0] });
  assert.equal(submitted.data.writebackSuccess, true);
  assert.equal(writtenRecords.get(config.recordIds[0]).签字状态, '已签');
  assert.equal(contactRequests, before);
});

test('manual verified signature validates full reserved number and masks configuration', async () => {
  const before = contactRequests;
  const config = manual('single');
  config.fields.push({ id: 'phone', name: '手机号码', type: 1, selected: true, order: 1 });
  const created = await api('/api/sessions', config);
  assert.equal(created.code, 0);
  const id = created.data.sessionId;
  const info = (await api(`/api/sessions/${id}`)).data;
  const signer = info.signers[0];
  assert.notEqual(signer.id, 'injected');
  assert.equal(signer.maskedPhone, '139****0001');
  assert.ok(!JSON.stringify(info).includes('13900000001'));
  assert.ok(info.fields.every(f => f.name !== '手机号码'));
  for (const phone of ['0001', '13900000002', 13900000001]) assert.notEqual((await api(`/api/sessions/${id}/verify-phone`, { signerId: signer.id, phone })).code, 0);
  const auth = await api(`/api/sessions/${id}/verify-phone`, { signerId: signer.id, phone: '13900000001' });
  assert.equal(auth.code, 0);
  assert.equal((await api(`/api/sign/${id}/sign`, { ...sign(signer.id), recordId: config.recordIds[0] }, auth.data.authToken)).data.writebackSuccess, true);
  assert.equal(contactRequests, before);
});

test('manual list rejects missing, malformed, duplicate and excessive signer configuration', async () => {
  const config = manual('multi');
  for (const signers of [[], [null], [{ name: '张三', phone: '0001' }], [{ name: '', phone: '13900000001' }], [config.signers[0], config.signers[0]], Array(51).fill(config.signers[0])]) {
    assert.notEqual((await api('/api/sessions', { ...config, signers })).code, 0);
  }
  assert.notEqual((await api('/api/sessions', { ...config, signMode: 'single' })).code, 0);
  assert.notEqual((await api('/api/sessions', { ...config, participantMode: 'invalid' })).code, 0);
});

test('manual co-signers share one record, append images and expose signed content in pinyin order', async () => {
  const before = contactRequests;
  const config = manual('multi');
  const created = await api('/api/sessions', config);
  assert.equal(created.code, 0);
  const id = created.data.sessionId;
  const info = (await api(`/api/sessions/${id}`)).data;
  assert.deepEqual(info.signers.map(s => s.name), ['李客户', '张客户']);
  assert.equal(new Set(info.signers.map(s => s.id)).size, 2);
  assert.ok(info.signers.every(s => s.id !== 'same'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sign_records WHERE session_id=? AND record_id=?').get(id, config.recordIds[0]).n, 2);
  const tokens = [];
  for (const [index, s] of info.signers.entries()) {
    const phone = s.name === '李客户' ? '13900000002' : '13900000001';
    const auth = await api(`/api/sessions/${id}/verify-phone`, { signerId: s.id, phone });
    tokens.push(auth.data.authToken);
    assert.equal((await api(`/api/sign/${id}/sign`, { ...sign(s.id), recordId: config.recordIds[0] }, auth.data.authToken)).data.writebackSuccess, true);
    assert.equal(writtenRecords.get(config.recordIds[0]).签字状态, index ? '全部已签' : '部分已签');
  }
  assert.equal(writtenRecords.get(config.recordIds[0]).签名图片.length, 3);
  const detail = await api(`/api/sessions/${id}/records/${config.recordIds[0]}?signerId=${info.signers[0].id}`, undefined, tokens[0]);
  assert.deepEqual(detail.data.allSigners.map(s => s.name), ['李客户', '张客户']);
  assert.ok(detail.data.allSigners.every(s => s.isSigned && s.signatureUrl && s.signedAt));
  assert.equal(contactRequests, before);
});

test('manual writeback adapts checkbox completion and single-select status', async () => {
  for (const fieldType of [7, 3]) {
    extraFields.unshift({ field_name: '签字状态', field_id: 'status-type-test', type: fieldType });
    try {
      const config = { ...manual('multi'), recordIds: ['field-type-' + fieldType] };
      const created = await api('/api/sessions', config);
      const id = created.data.sessionId;
      const signers = JSON.parse(db.prepare('SELECT signers FROM sessions WHERE id=?').get(id).signers);
      for (const [index, signer] of signers.entries()) {
        const row = db.prepare('SELECT * FROM sessions WHERE id=?').get(id);
        const token = authorizeSigner(row, signer, signer.phone, 'field-type');
        const result = await api(`/api/sign/${id}/sign`, { ...sign(signer.id), recordId: config.recordIds[0] }, token);
        assert.equal(result.data.writebackSuccess, true);
        assert.equal(writtenRecords.get(config.recordIds[0]).签字状态, fieldType === 7 ? !!index : index ? '全部已签' : '部分已签');
      }
    } finally { extraFields.shift(); }
  }
});

test('manual sequential signing enforces predecessor before phone verification and submit', async () => {
  const config = manual('sequential');
  const created = await api('/api/sessions', config);
  const id = created.data.sessionId;
  const [first, second] = (await api(`/api/sessions/${id}`)).data.signers;
  assert.equal(first.name, '李客户');
  assert.equal(second.canSign, false);
  assert.match((await api(`/api/sessions/${id}/verify-phone`, { signerId: second.id, phone: '13900000001' })).message, /等待李客户/);
  const row = db.prepare('SELECT * FROM sessions WHERE id=?').get(id);
  const secondSigner = JSON.parse(row.signers).find(s => s.id === second.id);
  const bypass = authorizeSigner(row, secondSigner, secondSigner.phone, 'manual-seq');
  assert.match((await api(`/api/sign/${id}/sign`, { ...sign(second.id), recordId: config.recordIds[0] }, bypass)).message, /等待李客户/);
  const auth = await api(`/api/sessions/${id}/verify-phone`, { signerId: first.id, phone: '13900000002' });
  assert.equal((await api(`/api/sign/${id}/sign`, { ...sign(first.id), recordId: config.recordIds[0] }, auth.data.authToken)).code, 0);
  assert.equal((await api(`/api/sessions/${id}`)).data.signers[1].canSign, true);
  assert.equal((await api(`/api/sign/${id}/sign`, { ...sign(second.id), recordId: config.recordIds[0] }, bypass)).data.writebackSuccess, true);
  assert.equal(writtenRecords.get(config.recordIds[0]).签字状态, '全部已签');
});

const rowsConfig = ids => ({ ...body('multi'), participantMode: 'rows', rowSignerFields: { nameField: '姓名', phoneField: '手机号码' }, recordIds: ids,
  fields: [...body('multi').fields, { id: 'phone', name: '手机号码', type: 1, selected: true, order: 1 }],
  signers: [{ id: 'forged', name: '伪造', phone: '13888888888', recordId: ids[1] }] });

test('row co-signing binds each signer to their own row and immediately writes only that row', async () => {
  const before = contactRequests;
  writtenRecords.set('rows-z', { 姓名: '张客户', 手机号码: '13900000001', 签字状态: '未签', 签名图片: [{ file_token: 'old-z' }] });
  writtenRecords.set('rows-l', { 姓名: '李客户', 手机号码: '13900000002', 签字状态: '未签', 签名图片: [] });
  const config = rowsConfig(['rows-z','rows-l']);
  const participants = await api('/api/sessions/participants',config);
  assert.equal(participants.code,0);
  assert.deepEqual(participants.data.map(s=>s.name),['李客户','张客户']);
  assert.ok(participants.data.every(s=>!s.phone && !s.recordId));
  const created = await api('/api/sessions',config);
  assert.equal(created.code,0);
  const id = created.data.sessionId;
  const info = (await api(`/api/sessions/${id}`)).data;
  assert.ok(!JSON.stringify(info).includes('13900000001'));
  assert.equal(info.signers.every(s=>s.isSigned),false);
  assert.ok(info.fields.every(f=>f.name!=='手机号码'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sign_records WHERE session_id=?').get(id).n,2);
  const first = info.signers[0], second = info.signers[1];
  const auth = await api(`/api/sessions/${id}/verify-phone`,{signerId:first.id,phone:'13900000002'});
  assert.deepEqual(auth.data.signer.records.map(r=>r.recordId),['rows-l']);
  assert.notEqual((await api(`/api/sessions/${id}/records/rows-z?signerId=${first.id}`,undefined,auth.data.authToken)).code,0);
  assert.notEqual((await api(`/api/sign/${id}/sign`,{...sign(first.id),recordId:'rows-z'},auth.data.authToken)).code,0);
  assert.equal((await api(`/api/sign/${id}/sign`,{...sign(first.id),recordId:'rows-l'},auth.data.authToken)).data.writebackSuccess,true);
  assert.equal(writtenRecords.get('rows-l').签字状态,'已签');
  assert.equal(writtenRecords.get('rows-l').签名图片.length,1);
  assert.equal(writtenRecords.get('rows-z').签字状态,'未签');
  assert.deepEqual(writtenRecords.get('rows-z').签名图片,[{file_token:'old-z'}]);
  const progress = (await api(`/api/sessions/${id}/status`)).data;
  assert.equal(progress.signedCount,1);
  assert.equal(progress.totalRecords,2);
  assert.equal((await api(`/api/sessions/${id}`)).data.signers[1].isSigned,false);
  const auth2 = await api(`/api/sessions/${id}/verify-phone`,{signerId:second.id,phone:'13900000001'});
  assert.equal((await api(`/api/sign/${id}/sign`,{...sign(second.id),recordId:'rows-z'},auth2.data.authToken)).data.writebackSuccess,true);
  assert.equal(writtenRecords.get('rows-z').签字状态,'已签');
  assert.equal(writtenRecords.get('rows-z').签名图片.length,2);
  assert.equal((await api(`/api/sessions/${id}`)).data.signers.every(s=>s.isSigned),true);
  assert.equal(contactRequests,before);
});

test('row co-signing validates every row and retains distinct records for identical people',async()=>{
  writtenRecords.set('same-a',{姓名:'同名客户',手机号码:'13900000001'});
  writtenRecords.set('same-b',{姓名:'同名客户',手机号码:'13900000001'});
  const config = rowsConfig(['same-a','same-b','same-a']);
  const created = await api('/api/sessions',config);
  assert.equal(created.code,0);
  const signers = JSON.parse(db.prepare('SELECT signers FROM sessions WHERE id=?').get(created.data.sessionId).signers);
  assert.equal(signers.length,2);
  assert.equal(new Set(signers.map(s=>s.id)).size,2);
  assert.deepEqual(signers.map(s=>s.recordId).sort(),['same-a','same-b']);
  for (const phone of ['', '12345']) {
    writtenRecords.get('same-b').手机号码=phone;
    const before = db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
    const rejected = await api('/api/sessions',config);
    assert.notEqual(rejected.code,0);
    assert.match(rejected.message,/第2行/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n,before);
  }
  assert.notEqual((await api('/api/sessions',{...config,signMode:'single'})).code,0);
  assert.notEqual((await api('/api/sessions',{...config,rowSignerFields:{nameField:'姓名',phoneField:'姓名'}})).code,0);
});

test('row co-signing supports more than 100 rows and checks each completed checkbox immediately',async()=>{
  const ids = Array.from({length:101},(_,i)=>'bulk-row-'+i);
  for (const recordId of ids) writtenRecords.set(recordId,{姓名:'客户'+recordId,手机号码:'13900000001',签字状态:false});
  extraFields.unshift({field_name:'签字状态',field_id:'row-checkbox',type:7});
  try {
    const created = await api('/api/sessions',rowsConfig(ids));
    assert.equal(created.code,0);
    const id = created.data.sessionId;
    const row = db.prepare('SELECT * FROM sessions WHERE id=?').get(id);
    const signer = JSON.parse(row.signers)[0];
    const token = authorizeSigner(row,signer,signer.phone,'rows-checkbox');
    assert.equal((await api(`/api/sign/${id}/sign`,{...sign(signer.id),recordId:signer.recordId},token)).data.writebackSuccess,true);
    assert.equal(writtenRecords.get(signer.recordId).签字状态,true);
    assert.ok(ids.filter(recordId=>recordId!==signer.recordId).every(recordId=>writtenRecords.get(recordId).签字状态===false));
    assert.equal((await api(`/api/sessions/${id}/status`)).data.signedCount,1);
    assert.notEqual((await api('/api/sessions',rowsConfig(Array(1001).fill('bulk-row-0')))).code,0);
  } finally {extraFields.shift();}
});

test('row sequential signing enforces table row order and writes each signature to its own row immediately', async () => {
  writtenRecords.set('rowseq-z', { 姓名: '张客户', 手机号码: '13500000001', 签字状态: '未签', 签名图片: [] });
  writtenRecords.set('rowseq-l', { 姓名: '李客户', 手机号码: '13500000002', 签字状态: '未签', 签名图片: [] });
  const config = { ...rowsConfig(['rowseq-z', 'rowseq-l']), signMode: 'sequential' };
  const preview = await api('/api/sessions/participants', config);
  assert.deepEqual(preview.data.map(s => s.name), ['张客户', '李客户']);
  const created = await api('/api/sessions', config);
  assert.equal(created.code, 0);
  const id = created.data.sessionId;
  const info = (await api(`/api/sessions/${id}`)).data;
  const [first, second] = info.signers;
  assert.deepEqual(info.signers.map(s => s.name), ['张客户', '李客户']);
  assert.equal(second.canSign, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sign_records WHERE session_id=?').get(id).n, 2);
  assert.match((await api(`/api/sessions/${id}/verify-phone`, { signerId: second.id, phone: '13500000002' })).message, /等待张客户/);
  const session = db.prepare('SELECT * FROM sessions WHERE id=?').get(id);
  const secondSigner = JSON.parse(session.signers).find(s => s.id === second.id);
  const bypass = authorizeSigner(session, secondSigner, secondSigner.phone, 'row-sequential');
  assert.match((await api(`/api/sign/${id}/sign`, { ...sign(second.id), recordId: 'rowseq-l' }, bypass)).message, /等待张客户/);
  const auth = await api(`/api/sessions/${id}/verify-phone`, { signerId: first.id, phone: '13500000001' });
  assert.deepEqual(auth.data.signer.records.map(r => r.recordId), ['rowseq-z']);
  assert.notEqual((await api(`/api/sign/${id}/sign`, { ...sign(first.id), recordId: 'rowseq-l' }, auth.data.authToken)).code, 0);
  assert.equal((await api(`/api/sign/${id}/sign`, { ...sign(first.id), recordId: 'rowseq-z' }, auth.data.authToken)).data.writebackSuccess, true);
  assert.equal(writtenRecords.get('rowseq-z').签字状态, '已签');
  assert.equal(writtenRecords.get('rowseq-z').签名图片.length, 1);
  assert.equal(writtenRecords.get('rowseq-l').签字状态, '未签');
  assert.equal(writtenRecords.get('rowseq-l').签名图片.length, 0);
  assert.equal((await api(`/api/sessions/${id}/status`)).data.signedCount, 1);
  assert.equal((await api(`/api/sessions/${id}`)).data.signers[1].canSign, true);
  const auth2 = await api(`/api/sessions/${id}/verify-phone`, { signerId: second.id, phone: '13500000002' });
  assert.deepEqual(auth2.data.signer.records.map(r => r.recordId), ['rowseq-l']);
  assert.equal((await api(`/api/sign/${id}/sign`, { ...sign(second.id), recordId: 'rowseq-l' }, auth2.data.authToken)).data.writebackSuccess, true);
  assert.equal(writtenRecords.get('rowseq-l').签字状态, '已签');
  assert.equal(writtenRecords.get('rowseq-l').签名图片.length, 1);
  assert.equal((await api(`/api/sessions/${id}/status`)).data.signedCount, 2);
  assert.equal((await api(`/api/sessions/${id}`)).data.signers.every(s => s.isSigned), true);
});

test('checked row signers alone determine assignment, sequential order and whole-session completion', async () => {
  for (const mode of ['multi', 'sequential']) {
    const ids = ['pick-l-' + mode, 'pick-w-' + mode, 'pick-z-' + mode];
    ['李客户', '王客户', '张客户'].forEach((name, i) => writtenRecords.set(ids[i], { 姓名: name, 手机号码: '1390000000' + (i + 1), 签字状态: '未签', 签名图片: [] }));
    const config = { ...rowsConfig(mode === 'sequential' ? [...ids].reverse() : ids), signMode: mode };
    const participants = (await api('/api/sessions/participants', config)).data;
    const checked = participants.filter(s => s.name !== '李客户');
    for (const rowSignerIds of [[], ['unknown'], 'invalid', [null]]) {
      const count = db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
      assert.notEqual((await api('/api/sessions', { ...config, rowSignerIds })).code, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, count);
    }
    const created = await api('/api/sessions', { ...config, rowSignerIds: checked.map(s => s.id).reverse() });
    assert.equal(created.code, 0);
    const id = created.data.sessionId;
    let info = (await api(`/api/sessions/${id}`)).data;
    assert.deepEqual(info.signers.map(s => s.name), mode === 'sequential' ? ['张客户', '王客户'] : ['王客户', '张客户']);
    assert.deepEqual([...info.recordIds].sort(), ids.slice(1).sort());
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sign_records WHERE session_id=?').get(id).n, 2);
    assert.equal(info.signers[0].canSign, true, 'unchecked predecessor must not block');
    if (mode === 'sequential') assert.equal(info.signers[1].canSign, false);
    for (const [i, signer] of info.signers.entries()) {
      const recordIndex = mode === 'sequential' ? 2 - i : i + 1;
      const auth = await api(`/api/sessions/${id}/verify-phone`, { signerId: signer.id, phone: '1390000000' + (recordIndex + 1) });
      assert.equal(auth.code, 0);
      assert.deepEqual(auth.data.signer.records.map(r => r.recordId), [ids[recordIndex]]);
      const submitted = await api(`/api/sign/${id}/sign`, { ...sign(signer.id), recordId: ids[recordIndex] }, auth.data.authToken);
      assert.equal(submitted.data.writebackSuccess, true);
      assert.equal(writtenRecords.get(ids[0]).签字状态, '未签');
      const status = (await api(`/api/sessions/${id}/status`)).data;
      assert.equal(status.totalRecords, 2);
      assert.equal(status.signedCount, i + 1);
    }
    info = (await api(`/api/sessions/${id}`)).data;
    assert.equal(info.signers.every(s => s.isSigned), true);
    assert.equal(writtenRecords.get(ids[0]).签名图片.length, 0);
    writtenRecords.get(ids[1]).手机号码 = '13900000009';
    assert.match((await api('/api/sessions', { ...config, rowSignerIds: checked.map(s => s.id) })).message, /签字人已变更/);
  }
});

test('hybrid scanner hides the directory, matches name and phone, and isolates every API and attachment', async () => {
  writtenRecords.set('private-z', { 姓名: '张客户', 手机号码: '13900000001', 签名图片: [] });
  writtenRecords.set('private-l', { 姓名: '李客户', 手机号码: '13900000002', 签名图片: [] });
  const config = { ...rowsConfig(['private-z','private-l']) };
  delete config.identityMode; // New callers default to the private scanner.
  const created = await api('/api/sessions', config);
  assert.equal(created.code, 0);
  const id = created.data.sessionId;
  const info = (await api(`/api/sessions/${id}`)).data;
  assert.equal(info.identityMode, 'hybrid');
  assert.deepEqual(info.signers, []);
  assert.deepEqual(info.fields, []);
  assert.deepEqual(info.recordIds, []);
  assert.equal(info.identityVerified, false);
  const raw = JSON.stringify(info);
  for (const secret of ['张客户','李客户','13900000001','139****0001','private-z','private-l']) assert.ok(!raw.includes(secret));
  const signed = JSON.parse(db.prepare('SELECT signers FROM sessions WHERE id=?').get(id).signers);
  const z = signed.find(s=>s.name==='张客户'), l = signed.find(s=>s.name==='李客户');
  assert.notEqual((await api(`/api/sessions/${id}/status`)).code, 0);
  assert.notEqual((await api(`/api/sessions/${id}/verify-phone`, {signerId:l.id,phone:l.phone})).code, 0);
  for (const body of [{name:'李客户',phone:'13900000001'},{name:'李客户',phone:'0002'},{phone:'13900000002'},{name:'未知',phone:'13900000002'}]) {
    const result = await api(`/api/sessions/${id}/verify-identity`,body);
    assert.notEqual(result.code,0);
    assert.ok(!JSON.stringify(result).includes('张客户'));
  }
  const auth = await api(`/api/sessions/${id}/verify-identity`, {name:' 李客户 ',phone:'+86 13900000002',signerId:z.id});
  assert.equal(auth.code,0);
  const token=auth.data.authToken;
  const me=(await api(`/api/sessions/${id}/me`,undefined,token)).data;
  assert.equal(me.name,'李客户');
  assert.deepEqual(me.records.map(r=>r.recordId),['private-l']);
  assert.equal(me.phone,'139****0002');
  assert.notEqual((await api(`/api/sessions/${id}/records/private-z?signerId=${z.id}`,undefined,token)).code,0);
  assert.notEqual((await api(`/api/sign/${id}/sign`,{...sign(z.id),recordId:'private-z'},token)).code,0);
  const status=(await api(`/api/sessions/${id}/status`,undefined,token)).data;
  assert.deepEqual(status.records.map(r=>r.recordId),['private-l']);
  const manager=(await api(`/api/sessions/${id}/status`,undefined,created.data.managementToken)).data;
  assert.equal(manager.records.length,2);
  assert.notEqual((await api(`/api/sessions/${id}/me`,undefined,created.data.managementToken)).code,0);
  const result=await api(`/api/sign/${id}/sign`,{...sign(l.id),recordId:'private-l'},token);
  assert.equal(result.data.writebackSuccess,true);
  const detail=(await api(`/api/sessions/${id}/records/private-l?signerId=${l.id}`,undefined,token)).data;
  assert.ok(detail.allSigners.every(s=>s.signerId===l.id));
  const receipt=new URL(result.data.receiptUrl);
  await ready;
  const origin=`http://127.0.0.1:${server.address().port}`;
  assert.equal((await realFetch(origin+receipt.pathname)).status,403);
  const encodedPath=receipt.pathname.replace(/\/(.)\.?(?=[^/]*$)/,(_whole,ch)=>'/%'+ch.charCodeAt(0).toString(16));
  assert.equal((await realFetch(origin+encodedPath)).status,403);
  assert.equal((await realFetch(origin+receipt.pathname.toUpperCase().replace('/UPLOADS/','/uploads/'))).status,403);
  assert.equal((await realFetch(origin+receipt.pathname+receipt.search)).status,200);
  assert.equal((await realFetch(origin+receipt.pathname+'?expires='+Date.now()+'&signature='+'0'.repeat(64))).status,403);
  const ownInfo=(await api(`/api/sessions/${id}`,undefined,token)).data;
  assert.equal(ownInfo.allSigned,true);
  assert.equal(ownInfo.signers.length,1);
  assert.ok(!JSON.stringify(ownInfo).includes('张客户'));
  db.prepare('UPDATE identity_auth SET expires_at=0 WHERE session_id=?').run(id);
  assert.notEqual((await api(`/api/sessions/${id}/me`,undefined,token)).code,0);
});

test('hybrid sequential verification is allowed early but only the correct row unlocks after predecessors', async () => {
  const ids=['hybrid-first','hybrid-second','hybrid-third'];
  ids.forEach((id,i)=>writtenRecords.set(id,{姓名:['张客户','李客户','王客户'][i],手机号码:'1390000000'+(i+1),签名图片:[]}));
  const created=await api('/api/sessions',{...rowsConfig(ids),identityMode:'hybrid',signMode:'sequential'});
  const id=created.data.sessionId;
  const login=async(name,phone)=>(await api(`/api/sessions/${id}/verify-identity`,{name,phone})).data.authToken;
  const second=await login('李客户','13900000002');
  let me=(await api(`/api/sessions/${id}/me`,undefined,second)).data;
  assert.equal(me.records[0].canSign,false);
  assert.equal(me.records[0].waitingFor,'前序签字人');
  const payload={...sign(me.signerId),recordId:ids[1]};
  const blocked=await api(`/api/sign/${id}/sign`,payload,second);
  assert.match(blocked.message,/前序/);
  assert.ok(!blocked.message.includes('张客户'));
  const detail=(await api(`/api/sessions/${id}/records/${ids[1]}?signerId=${me.signerId}`,undefined,second)).data;
  assert.equal(detail.canSign,false);
  assert.ok(!JSON.stringify(detail).includes('张客户'));
  const first=await login('张客户','13900000001');
  const firstMe=(await api(`/api/sessions/${id}/me`,undefined,first)).data;
  assert.equal((await api(`/api/sign/${id}/sign`,{...sign(firstMe.signerId),recordId:ids[0]},first)).code,0);
  me=(await api(`/api/sessions/${id}/me`,undefined,second)).data;
  assert.equal(me.records[0].canSign,true);
  assert.equal((await api(`/api/sign/${id}/sign`,payload,second)).code,0);
  assert.notEqual((await api(`/api/sign/${id}/sign`,payload,second)).code,0);
});

test('hybrid identity includes every matching row and never grants differently named people sharing a phone', async () => {
  const ids=['repeat-a','repeat-b','shared-phone'];
  ids.forEach((id,i)=>writtenRecords.set(id,{姓名:i===2?'其他客户':'同名客户',手机号码:'13900000001',签名图片:[]}));
  const created=await api('/api/sessions',{...rowsConfig(ids),identityMode:'hybrid'});
  const id=created.data.sessionId;
  const auth=await api(`/api/sessions/${id}/verify-identity`,{name:'同名客户',phone:'13900000001'});
  const me=(await api(`/api/sessions/${id}/me`,undefined,auth.data.authToken)).data;
  assert.deepEqual(me.records.map(r=>r.recordId).sort(),ids.slice(0,2));
  const submit=await api(`/api/sign/${id}/sign`,{...sign(me.records[0].signerId),recordId:me.records[0].recordId},auth.data.authToken);
  assert.equal(submit.data.hasMoreRecords,true);
  const {matchIdentity}=require('../dist/packages/server/src/services/auth');
  const row=db.prepare('SELECT * FROM sessions WHERE id=?').get(id);
  assert.throws(()=>matchIdentity(row,'13900000001'),/多个姓名/);
  const remoteSigner=JSON.parse(row.signers).find(s=>s.name==='其他客户');
  assert.notEqual((await api(`/api/sessions/${id}/records/shared-phone?signerId=${remoteSigner.id}`,undefined,auth.data.authToken)).code,0);
});

test('hybrid Feishu login binds browser and session, resolves server phone, and consumes codes once', async () => {
  process.env.FEISHU_OAUTH_ENABLED='true';
  writtenRecords.set('login-z',{姓名:'张客户',手机号码:'13900000001'});
  writtenRecords.set('login-l',{姓名:'李客户',手机号码:'13900000002'});
  const created=await api('/api/sessions',{...rowsConfig(['login-z','login-l']),identityMode:'hybrid'});
  const id=created.data.sessionId;
  const origin=`http://127.0.0.1:${server.address().port}`;
  const start=await realFetch(origin+`/api/auth/feishu/start/${id}`,{redirect:'manual'});
  const location=new URL(start.headers.get('location'));
  assert.equal(location.hostname,'accounts.feishu.cn');
  assert.equal(location.searchParams.get('client_id'),'test');
  const state=location.searchParams.get('state');
  const cookie=start.headers.get('set-cookie').split(';')[0];
  const callback=`/api/auth/feishu/callback?state=${state}&code=server-issued-code`;
  const wrong=await realFetch(origin+callback,{redirect:'manual'});
  assert.equal(wrong.status,400);
  loginMobile='+8613900000002';
  const complete=await realFetch(origin+callback,{redirect:'manual',headers:{cookie}});
  const target=complete.headers.get('location');
  assert.ok(target.includes(`/h5/#/v/${id}?loginCode=`));
  assert.ok(!target.includes('13900000002'));
  const code=target.split('loginCode=')[1];
  const exchange=async(cookieValue)=>realFetch(origin+'/api/auth/feishu/exchange',{method:'POST',headers:{'Content-Type':'application/json',cookie:cookieValue},body:JSON.stringify({sessionId:id,code})}).then(r=>r.json());
  assert.notEqual((await exchange('')).code,0);
  const auth=await exchange(cookie);
  assert.equal(auth.code,0);
  const me=(await api(`/api/sessions/${id}/me`,undefined,auth.data.authToken)).data;
  assert.equal(me.name,'李客户');
  assert.deepEqual(me.records.map(r=>r.recordId),['login-l']);
  assert.notEqual((await exchange(cookie)).code,0);
  assert.equal((await realFetch(origin+callback,{redirect:'manual',headers:{cookie}})).status,400);
  process.env.FEISHU_OAUTH_ENABLED='false';
});

test('hybrid phone matching is rate limited without exposing the participant directory', async () => {
  writtenRecords.set('rate-l',{姓名:'李客户',手机号码:'13900000002'});
  const created=await api('/api/sessions',{...rowsConfig(['rate-l']),identityMode:'hybrid'});
  const id=created.data.sessionId;
  for(let i=0;i<30;i++) assert.notEqual((await api(`/api/sessions/${id}/verify-identity`,{name:'不匹配',phone:'13900000000'})).code,0);
  assert.match((await api(`/api/sessions/${id}/verify-identity`,{name:'李客户',phone:'13900000002'})).message,/频繁/);
});

test('hybrid Feishu authorization denial, missing phone, unmatched identity and expired states allow manual fallback', async () => {
  process.env.FEISHU_OAUTH_ENABLED='true';
  writtenRecords.set('login-fallback',{姓名:'李客户',手机号码:'13900000002'});
  const created=await api('/api/sessions',{...rowsConfig(['login-fallback']),identityMode:'hybrid'});
  const id=created.data.sessionId;
  const origin=`http://127.0.0.1:${server.address().port}`;
  for(const mode of ['denied','missing','unmatched','expired']) {
    const start=await realFetch(origin+`/api/auth/feishu/start/${id}`,{redirect:'manual'});
    const state=new URL(start.headers.get('location')).searchParams.get('state');
    const cookie=start.headers.get('set-cookie').split(';')[0];
    if(mode==='expired') db.prepare('UPDATE feishu_login_states SET expires_at=0 WHERE state_hash=?').run(createHash('sha256').update(state).digest('hex'));
    loginMobile=mode==='missing'?'':'+8613900000009';
    const result=await realFetch(origin+`/api/auth/feishu/callback?state=${state}&${mode==='denied'?'error=access_denied':'code=test-code'}`,{redirect:'manual',headers:{cookie}});
    if(mode==='expired') assert.equal(result.status,400);
    else {
      assert.ok(result.headers.get('location').includes('loginError='));
      assert.ok(!result.headers.get('location').includes('loginCode='));
    }
  }
  const manual=await api(`/api/sessions/${id}/verify-identity`,{name:'李客户',phone:'13900000002'});
  assert.equal(manual.code,0);
  process.env.FEISHU_OAUTH_ENABLED='false';
});

after(async () => { global.fetch = realFetch; await new Promise(resolve => server.close(resolve)); db.close(); });
