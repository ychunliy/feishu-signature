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
const smsMessages = [];
let smsProviderFailure = false, smsProviderDelay;
process.env.SMS_VERIFICATION_ENABLED = 'false';
const people = { ou_z: { name: '张三', mobile: '+8613800000001' }, ou_l: { name: '李四', mobile: '+8613800000002' } };
let uploadedCount = 0;
let failWriteback = false;
let failRecordRead = false;
let contactRequests = 0;
const failedEntryRecords = new Set();
const entryUploads = [];
let failEntryUpload = false;
let paginatedFields = false;
const entryUpdates = [];
const hiddenEntryFields = new Set();
const createdEntryFields = [];
let failFieldCreation = false, fieldCreationRace = false;
let loginMobile = '+8613900000002';
const attachmentDownloads = [];
const extraFields = [{ field_name: '姓名', field_id: 'name', type: 3 }, { field_name: '手机号码', field_id: 'phone', type: 1 }, { field_name: '签字人2', field_id: 'name2', type: 1 }, { field_name: '手机号2', field_id: 'phone2', type: 13 },
  { field_name: '签字二维码', field_id: 'qr', type: 17 }, { field_name: '在线签字', field_id: 'link', type: 15 }, { field_name: '签字链接文本', field_id: 'link-text', type: 1 }];
const tableFields = [{ nameField: '姓名', phoneField: '手机号码' }, { nameField: '签字人2', phoneField: '手机号2' }];
const writtenRecords = new Map();
global.fetch = async (url, options = {}) => {
  if (String(url).startsWith('http://127.0.0.1:')) return realFetch(url, options);
  const value = String(url);
  if (value.includes('/drive/v1/medias/') && value.includes('/download')) {
    const parsed = new URL(value);
    assert.equal(parsed.origin, 'https://open.feishu.cn');
    assert.equal(options.headers.Authorization, 'Bearer token');
    attachmentDownloads.push({ path: parsed.pathname, extra: JSON.parse(parsed.searchParams.get('extra')) });
    if (parsed.pathname.includes('failed-image')) return new Response('no permission', { status: 403 });
    if (parsed.pathname.includes('oversized-image')) return new Response('oversized', { headers: { 'content-length': String(21 * 1024 * 1024) } });
    return new Response(Buffer.from(png.split(',')[1], 'base64'), { headers: { 'content-type': 'image/png' } });
  }
  if (value === 'https://dysmsapi.aliyuncs.com/') {
    const params = Object.fromEntries(new URLSearchParams(options.body));
    assert.equal(params.Action, 'SendSms'); assert.equal(params.TemplateCode, 'SMS_TEST');
    assert.ok(params.Signature); assert.equal(options.method, 'POST');
    smsMessages.push({phone:params.PhoneNumbers,code:JSON.parse(params.TemplateParam).code});
    if (smsProviderDelay) await smsProviderDelay;
    return Response.json({Code:smsProviderFailure ? 'isv.BUSINESS_LIMIT_CONTROL' : 'OK'});
  }
  if (value.includes('tenant_access_token')) return Response.json({ code: 0, tenant_access_token: 'token', expire: 7200 });
  if (value.includes('/oauth/v3/token')) {
    const body = Object.fromEntries(new URLSearchParams(options.body));
    assert.equal(body.grant_type, 'authorization_code');
    assert.equal(body.client_id, 'test');
    return Response.json({ code: 0, access_token: 'test-user-token' });
  }
  if (value.includes('/authen/v1/user_info')) return Response.json({ code: 0, data: { name: '飞书昵称不会用作匹配', mobile: loginMobile } });
  if (value.includes('/contact/v3/users/')) { contactRequests++; return Response.json({ code: 0, data: { user: people[value.split('/users/')[1].split('?')[0]] } }); }
  if (value.includes('/fields')) {
    if (options.method === 'POST') {
      const field = JSON.parse(options.body);
      assert.ok([15,17].includes(field.type));
      if (failFieldCreation) return Response.json({ code: 91403, msg: 'no permission' });
      assert.ok(hiddenEntryFields.has(field.field_name), 'never create an existing column');
      hiddenEntryFields.delete(field.field_name);
      createdEntryFields.push(field);
      if (fieldCreationRace) return Response.json({ code: 1254018, msg: 'already exists' });
      return Response.json({ code: 0, data: { field: { ...field, field_id: 'created' } } });
    }
    const items = [...extraFields, { field_name: '签字人', field_id: 'person', type: 11 }, { field_name: '签字状态', field_id: 'status', type: 1 }, { field_name: '签名图片', field_id: 'images', type: 17 }].filter(f => !hiddenEntryFields.has(f.field_name));
    if (paginatedFields) {
      assert.equal(new URL(value).searchParams.get('page_size'), '100');
      const second = new URL(value).searchParams.get('page_token') === 'next-fields';
      return Response.json({ code: 0, data: { items: second ? items.filter(f => ['签字二维码','在线签字'].includes(f.field_name)) : items.filter(f => !['签字二维码','在线签字'].includes(f.field_name)), has_more: !second, page_token: second ? undefined : 'next-fields' } });
    }
    return Response.json({ code: 0, data: { items } });
  }
  if (value.includes('/medias/upload_all')) {
    if (options.body.get('file_name').startsWith('sign-qr-')) {
      if (failEntryUpload) return Response.json({ code: 1, msg: '模拟二维码上传失败' });
      entryUploads.push({ parent: options.body.get('parent_node'), buffer: Buffer.from(await options.body.get('file').arrayBuffer()), fileName: options.body.get('file_name') });
    }
    if (failWriteback) return Response.json({ code: 1, msg: '模拟上传失败' });
    return Response.json({ code: 0, data: { file_token: `file_${++uploadedCount}` } });
  }
  if (value.includes('/records/')) {
    if (failRecordRead) return Response.json({ code: 91403, msg: '模拟表格访问权限不足' });
    const recordId = value.split('/records/')[1];
    const fields = writtenRecords.get(recordId) || { 签字人: [{ id: 'ou_z' }, { id: 'ou_l' }], 姓名: '测试记录', 签名图片: [{ file_token: 'existing_attachment' }] };
    if (options.method === 'PUT') {
      const updates = JSON.parse(options.body).fields;
      if (Object.keys(updates).some(name => ['签字二维码', '在线签字', '签字链接文本'].includes(name))) {
        entryUpdates.push({ recordId, fields: updates });
        if (failedEntryRecords.has(recordId)) return Response.json({ code: 91403, msg: '模拟签字入口编辑权限不足' });
      }
      writtenRecords.set(recordId, { ...fields, ...updates });
    }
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
  db.prepare('INSERT INTO signer_auth(token_hash,session_id,signer_id,expires_at) VALUES(?,?,?,?)').run(createHash('sha256').update(token).digest('hex'), sid, 'ou_z', Date.now() + 300000);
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
  assert.equal((await removed.json()).message, '短信验证未启用');
});

test('sequential signing unlocks only after every record of the previous signer is signed', async () => {
  const config = { ...body('sequential'), recordIds: ['rec_a', 'rec_b'] };
  const session = await api('/api/sessions', config);
  const id = session.data.sessionId;
  const authorize = signerId => {
    const token = `${id}:${signerId}`;
    db.prepare('INSERT INTO signer_auth(token_hash,session_id,signer_id,expires_at) VALUES(?,?,?,?)').run(createHash('sha256').update(token).digest('hex'), id, signerId, Date.now() + 300000);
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
    db.prepare('INSERT INTO signer_auth(token_hash,session_id,signer_id,expires_at) VALUES(?,?,?,?)').run(createHash('sha256').update(token).digest('hex'), id, signerId, Date.now() + 300000);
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
  assert.notEqual((await api('/api/sessions/participants', { ...config, signerFields: [{ nameField: '签名图片', phoneField: '手机号码' }] })).code, 0);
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

test('person name columns use display names and configured phones without contact access in both row modes', async () => {
  const before = contactRequests;
  const ids = ['person-z', 'person-l', 'person-z-repeat'];
  const names = ['张三', 'GR品牌部-谢彦莹', '张三'];
  for (const mode of ['multi', 'sequential']) {
    ids.forEach((id, i) => writtenRecords.set(id, { 签字人: [{ id: i === 1 ? 'ou_l' : 'ou_z', name: ' ' + names[i] + ' ', en_name: 'Ignored' }], 手机号码: i === 1 ? '+86 13900000002' : '13900000001', 签字状态: '未签', 签名图片: [] }));
    const config = { ...rowsConfig(ids), identityMode: 'hybrid', signMode: mode, rowSignerFields: { nameField: '签字人', phoneField: '手机号码' } };
    const preview = await api('/api/sessions/participants', config);
    assert.equal(preview.code, 0, preview.message);
    if (mode === 'sequential') assert.deepEqual(preview.data.map(s => s.name), names);
    else assert.deepEqual(preview.data.map(s => s.name), ['张三', '张三', 'GR品牌部-谢彦莹']);
    assert.equal(new Set(preview.data.map(s => s.id)).size, 3);
    const created = await api('/api/sessions', config);
    assert.equal(created.code, 0, created.message);
    const sid = created.data.sessionId;
    const stored = JSON.parse(db.prepare('SELECT signers FROM sessions WHERE id=?').get(sid).signers);
    assert.equal(stored.find(s => s.recordId === ids[0]).phone, '13900000001', 'must use table phone, not contact mobile');
    assert.ok(stored.every(s => !s.userId));
    assert.notEqual((await api(`/api/sessions/${sid}/verify-identity`, { name: '张三', phone: '13800000001' })).code, 0);
    const auth = await api(`/api/sessions/${sid}/verify-identity`, { name: '张三', phone: '13900000001' });
    assert.equal(auth.code, 0, auth.message);
    const own = await api(`/api/sessions/${sid}/me`, undefined, auth.data.authToken);
    assert.equal(own.code, 0);
    assert.deepEqual(own.data.records.map(r => r.recordId).sort(), [ids[0], ids[2]].sort());
    assert.notEqual((await api(`/api/sign/${sid}/sign`, { ...sign(stored[0].id), recordId: ids[1] }, auth.data.authToken)).code, 0);
    const first = stored.find(s => s.recordId === ids[0]);
    assert.equal((await api(`/api/sign/${sid}/sign`, { ...sign(first.id), recordId: ids[0] }, auth.data.authToken)).data.writebackSuccess, true);
    assert.equal(writtenRecords.get(ids[0]).签字状态, '已签');
    assert.equal(writtenRecords.get(ids[1]).签字状态, '未签');
    assert.equal(writtenRecords.get(ids[2]).签字状态, '未签');
  }
  assert.equal(contactRequests, before);
});

test('person name columns reject multiple, missing and malformed people with row context', async () => {
  const config = { ...rowsConfig(['person-valid', 'person-invalid']), rowSignerFields: { nameField: '签字人', phoneField: '手机号码' } };
  writtenRecords.set('person-valid', { 签字人: [{ id: 'ou_z', name: '张三' }], 手机号码: '13900000001' });
  for (const [value, message] of [
    [[{ id: 'ou_z', name: '张三' }, { id: 'ou_l', name: '李四' }], /第2行.*只能选择一位/],
    [[], /第2行.*姓名和完整11位手机号/], [null, /第2行.*姓名和完整11位手机号/],
    [[{ id: 'ou_z' }], /第2行.*未读取到人员姓名/], [[{ name: '  ' }], /第2行.*未读取到人员姓名/],
    [[null], /第2行.*未读取到人员姓名/], ['张三', /第2行.*人员数据无效/],
    [[{ name: '张'.repeat(101) }], /第2行.*姓名和完整11位手机号/],
  ]) {
    writtenRecords.set('person-invalid', { 签字人: value, 手机号码: '13900000002' });
    const count = db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
    for (const path of ['/api/sessions/participants', '/api/sessions']) {
      const result = await api(path, config);
      assert.notEqual(result.code, 0);
      assert.match(result.message, message);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, count);
  }
});

test('legacy paired fields also accept one person display name and reject multiple people', async () => {
  const before = contactRequests;
  writtenRecords.set('person-pair', { 签字人: [{ id: 'ou_z', name: '人事行政部-曾娟' }], 手机号码: '13900000001' });
  const config = { ...body('single'), recordIds: ['person-pair'], signerFields: [{ nameField: '签字人', phoneField: '手机号码' }], signers: [] };
  const preview = await api('/api/sessions/participants', config);
  assert.equal(preview.code, 0);
  assert.equal(preview.data[0].name, '人事行政部-曾娟');
  assert.equal((await api('/api/sessions', config)).code, 0);
  writtenRecords.get('person-pair').签字人.push({ id: 'ou_l', name: '李四' });
  assert.match((await api('/api/sessions/participants', config)).message, /只能选择一位/);
  assert.equal(contactRequests, before);
});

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

test('hybrid scanner hides the directory, matches phone with optional legacy name, and isolates every API and attachment', async () => {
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
  for (const body of [{name:'李客户',phone:'13900000001'},{name:'李客户',phone:'0002'},{phone:'13900000009'},{name:'未知',phone:'13900000002'}]) {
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
  const unlocked=(await api(`/api/sessions/${id}/records/${ids[1]}?signerId=${me.signerId}`,undefined,second)).data;
  assert.deepEqual(unlocked.allSigners.map(s=>s.name),['张客户','李客户']);
  assert.ok(unlocked.allSigners[0].isSigned && unlocked.allSigners[0].signatureUrl && unlocked.allSigners[0].signedAt);
  assert.ok(!JSON.stringify(unlocked.allSigners).includes('13900000001'));
  assert.ok(!JSON.stringify(unlocked.allSigners).includes('王客户'));
  assert.notEqual((await api(`/api/sessions/${id}/records/${ids[0]}?signerId=${firstMe.signerId}`,undefined,second)).code,0);
  assert.notEqual((await api(`/api/sessions/${id}/records/${ids[1]}?signerId=${me.signerId}`)).code,0);
  const predecessorImage=new URL(unlocked.allSigners[0].signatureUrl);
  assert.equal((await realFetch(`http://127.0.0.1:${server.address().port}`+predecessorImage.pathname+predecessorImage.search)).status,200);
  assert.equal((await api(`/api/sign/${id}/sign`,payload,second)).code,0);
  assert.notEqual((await api(`/api/sign/${id}/sign`,payload,second)).code,0);
  const third=await login('王客户','13900000003');
  const thirdMe=(await api(`/api/sessions/${id}/me`,undefined,third)).data;
  const thirdDetail=(await api(`/api/sessions/${id}/records/${ids[2]}?signerId=${thirdMe.signerId}`,undefined,third)).data;
  assert.deepEqual(thirdDetail.allSigners.map(s=>s.name),['张客户','李客户','王客户']);
  assert.ok(thirdDetail.allSigners.slice(0,2).every(s=>s.isSigned && s.signatureUrl));
  const firstDetail=(await api(`/api/sessions/${id}/records/${ids[0]}?signerId=${firstMe.signerId}`,undefined,first)).data;
  assert.deepEqual(firstDetail.allSigners.map(s=>s.name),['张客户']);
});

test('remembered table identity restores fresh session authorization after signing without another SMS', async () => {
  enableTestSms();
  try {
    await ready;
    const origin=`http://127.0.0.1:${server.address().port}`;
    const ids=['remembered-own','remembered-other'];
    writtenRecords.set(ids[0],{姓名:'记住本人',手机号码:'13900000001',签名图片:[]});
    writtenRecords.set(ids[1],{姓名:'其他签字人',手机号码:'13900000002',签名图片:[]});
    const config={...rowsConfig(ids),identityMode:'hybrid'};
    const created=await api('/api/sessions',config);
    const sid=created.data.sessionId;
    assert.equal((await api(`/api/sessions/${sid}/send-code`,{phone:'13900000001'})).code,0);
    const response=await realFetch(origin+`/api/sessions/${sid}/verify-identity`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:'13900000001',code:smsMessages.at(-1).code})});
    const verified=await response.json();
    assert.equal(verified.code,0);
    const cookies=response.headers.getSetCookie();
    const remembered=cookies.find(value=>value.startsWith('esign_table_') && value.includes('Max-Age=2592000'));
    assert.ok(remembered && remembered.includes('HttpOnly') && remembered.includes('SameSite=Lax') && remembered.includes('Path=/api'));
    assert.ok(!remembered.includes('13900000001'));
    const cookie=remembered.split(';')[0];
    const signer=(await api(`/api/sessions/${sid}/me`,undefined,verified.data.authToken)).data;
    assert.equal((await api(`/api/sign/${sid}/sign`,{...sign(signer.signerId),recordId:ids[0]},verified.data.authToken)).code,0);
    db.prepare('UPDATE identity_auth SET expires_at=0 WHERE session_id=?').run(sid);
    const smsCount=smsMessages.length;
    const resume=async(id,cookieValue=cookie,extra={})=>{
      const r=await realFetch(origin+`/api/sessions/${id}/resume-identity`,{method:'POST',headers:{'Content-Type':'application/json',cookie:cookieValue,...extra},body:'{}'});
      return r.json();
    };
    const restored=await resume(sid);
    assert.equal(restored.code,0);
    assert.ok(restored.data.authToken && restored.data.authToken!==verified.data.authToken);
    const me=(await api(`/api/sessions/${sid}/me`,undefined,restored.data.authToken)).data;
    assert.equal(me.records[0].isSigned,true);
    assert.deepEqual(me.records.map(r=>r.recordId),[ids[0]]);
    const next=await api('/api/sessions',config);
    const nextAuth=await resume(next.data.sessionId);
    assert.equal(nextAuth.code,0);
    const nextMe=(await api(`/api/sessions/${next.data.sessionId}/me`,undefined,nextAuth.data.authToken)).data;
    assert.equal(nextMe.name,'记住本人');
    assert.equal(nextMe.signerId,JSON.parse(db.prepare('SELECT signers FROM sessions WHERE id=?').get(next.data.sessionId).signers).find(s=>s.name==='记住本人').id,'resolve signer from new session');
    assert.equal(nextMe.records[0].isSigned,false);
    assert.equal((await api(`/api/sign/${next.data.sessionId}/sign`,{...sign(nextMe.signerId),recordId:ids[0]},nextAuth.data.authToken)).data.writebackSuccess,true);
    assert.equal(smsMessages.length,smsCount);
    const otherId=JSON.parse(db.prepare('SELECT signers FROM sessions WHERE id=?').get(next.data.sessionId).signers).find(s=>s.name==='其他签字人').id;
    assert.notEqual((await api(`/api/sessions/${next.data.sessionId}/records/${ids[1]}?signerId=${otherId}`,undefined,nextAuth.data.authToken)).code,0);
    for(const delta of [{tableId:'another-table'},{appToken:'another-base'}]) {
      const foreign=await api('/api/sessions',{...config,...delta});
      assert.equal(foreign.code,0,foreign.message);
      assert.equal((await resume(foreign.data.sessionId)).data,null);
    }
    for(const delta of [{姓名:'不同姓名',手机号码:'13900000001'},{姓名:'记住本人',手机号码:'13900000009'}]) {
      writtenRecords.set(ids[0],delta);
      const changed=await api('/api/sessions',config);
      assert.equal(changed.code,0,changed.message);
      assert.equal((await resume(changed.data.sessionId)).data,null);
    }
    assert.equal((await resume(sid,'')).data,null,'fresh browser must verify');
    assert.equal((await resume(sid,cookie+'tampered')).data,null);
    assert.notEqual((await resume(sid,cookie,{Origin:'https://other.example'})).code,0);
    db.prepare('UPDATE sessions SET expires_at=? WHERE id=?').run(new Date(Date.now()-1000).toISOString(),next.data.sessionId);
    assert.notEqual((await resume(next.data.sessionId)).code,0);
    const forgotten=await realFetch(origin+`/api/sessions/${sid}/forget-identity`,{method:'POST',headers:{cookie},body:'{}'});
    assert.equal((await forgotten.json()).code,0);
    assert.equal((await resume(sid)).data,null,'switching revokes remembered browser credential');
  } finally { process.env.SMS_VERIFICATION_ENABLED='false'; }
});

test('remembered identity expires and cannot reuse weaker matching after SMS is enabled', async () => {
  await ready;
  const origin=`http://127.0.0.1:${server.address().port}`;
  writtenRecords.set('remembered-policy',{姓名:'有效期测试',手机号码:'13900000001'});
  const created=await api('/api/sessions',{...rowsConfig(['remembered-policy']),identityMode:'hybrid'});
  const sid=created.data.sessionId;
  const response=await realFetch(origin+`/api/sessions/${sid}/verify-identity`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:'13900000001'})});
  assert.equal((await response.json()).code,0);
  const cookie=response.headers.getSetCookie().find(value=>value.includes('Max-Age=2592000')).split(';')[0];
  const resume=()=>realFetch(origin+`/api/sessions/${sid}/resume-identity`,{method:'POST',headers:{cookie}}).then(r=>r.json());
  process.env.SMS_VERIFICATION_ENABLED='true';
  try { assert.equal((await resume()).data,null); }
  finally { process.env.SMS_VERIFICATION_ENABLED='false'; }
  assert.ok((await resume()).data.authToken);
  const token=cookie.split('=')[1];
  db.prepare('UPDATE remembered_table_identities SET expires_at=0 WHERE token_hash=?').run(createHash('sha256').update(token).digest('hex'));
  assert.equal((await resume()).data,null);
});

test('legacy verified signers can resume own records using the same table cookie', async () => {
  const created=await api('/api/sessions',manual('single'));
  const sid=created.data.sessionId;
  const signer=JSON.parse(db.prepare('SELECT signers FROM sessions WHERE id=?').get(sid).signers)[0];
  const origin=`http://127.0.0.1:${server.address().port}`;
  const response=await realFetch(origin+`/api/sessions/${sid}/verify-phone`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({signerId:signer.id,phone:signer.phone})});
  assert.equal((await response.json()).code,0);
  const cookie=response.headers.getSetCookie().find(value=>value.includes('Max-Age=2592000')).split(';')[0];
  const restored=await realFetch(origin+`/api/sessions/${sid}/resume-identity`,{method:'POST',headers:{cookie}}).then(r=>r.json());
  assert.equal(restored.code,0);
  const me=await api(`/api/sessions/${sid}/me?signerId=${restored.data.signerId}`,undefined,restored.data.authToken);
  assert.equal(me.code,0);
  assert.equal(me.data.name,signer.name);
  assert.notEqual((await api(`/api/sessions/${sid}/me?signerId=${restored.data.signerId}`)).code,0);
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

test('single signing writes QR and hyperlink into only the chosen row without changing signature or status', async () => {
  const uploadBefore = entryUploads.length;
  writtenRecords.set('entry-single', { 姓名: '张客户', 签字状态: '未签', 签名图片: [{ file_token: 'signature-kept' }], 签字二维码: [{ file_token: 'obsolete-qr' }] });
  writtenRecords.set('entry-not-chosen', { 姓名: '其他人' });
  const config = { ...manual('single', false), recordIds: ['entry-single'], writebackConfig: { statusField: '签字状态', signatureField: '签名图片', qrCodeField: '签字二维码', signLinkField: '在线签字' },
    fields: [...body('single').fields, { id: 'qr', name: '签字二维码', selected: true, type: 17 }, { id: 'link', name: '在线签字', selected: true, type: 15 }] };
  const created = await api('/api/sessions', config);
  assert.equal(created.code, 0, created.message);
  const result = created.data;
  assert.deepEqual(result.entryWriteback, { success: true, totalRecords: 1, writtenRecords: 1, failedRecords: 0, message: '签字入口已写入 1 行，可在表格中扫码或点击在线签字。' });
  const row = writtenRecords.get('entry-single');
  assert.deepEqual(row.在线签字, { text: '在线签字', link: result.shareUrl });
  assert.equal(row.签字二维码.length, 1, 'replace obsolete QR in dedicated output column');
  assert.notEqual(row.签字二维码[0].file_token, 'obsolete-qr');
  assert.deepEqual(row.签名图片, [{ file_token: 'signature-kept' }]);
  assert.equal(row.签字状态, '未签');
  assert.deepEqual(writtenRecords.get('entry-not-chosen'), { 姓名: '其他人' });
  assert.equal(entryUploads.length, uploadBefore + 1);
  assert.equal(entryUploads.at(-1).parent, config.appToken);
  const qr = await require('../dist/packages/server/src/services/qrcode').generateQRCode(result.shareUrl);
  assert.deepEqual(entryUploads.at(-1).buffer, Buffer.from(qr.split(',')[1], 'base64'), 'table QR must encode the exact public signing URL');
  assert.ok(!result.shareUrl.includes(result.managementToken));
  const info = (await api('/api/sessions/' + result.sessionId)).data;
  assert.deepEqual(info.fields.map(f => f.name), ['姓名']);
  const signed = await api('/api/sign/' + result.sessionId + '/sign', { ...sign(), recordId: 'entry-single' });
  assert.equal(signed.data.writebackSuccess, true);
  assert.deepEqual(writtenRecords.get('entry-single').在线签字, row.在线签字);
  assert.deepEqual(writtenRecords.get('entry-single').签字二维码, row.签字二维码);
});

test('multi and sequential entries write only checked rows and preserve identity isolation and sequence', async () => {
  for (const mode of ['multi', 'sequential']) {
    const ids = ['entry-z-' + mode, 'entry-l-' + mode, 'entry-w-' + mode];
    ['张客户', '李客户', '王客户'].forEach((name, i) => writtenRecords.set(ids[i], { 姓名: name, 手机号码: '1390000000' + (i + 1), 签字状态: '未签', 签名图片: [] }));
    const config = { ...rowsConfig(ids), identityMode: 'hybrid', signMode: mode,
      writebackConfig: { statusField: '签字状态', signatureField: '签名图片', qrCodeField: '签字二维码', signLinkField: '在线签字' } };
    const participants = (await api('/api/sessions/participants', config)).data;
    const uploadBefore = entryUploads.length;
    const created = await api('/api/sessions', { ...config, rowSignerIds: participants.filter(s => s.name !== '王客户').map(s => s.id) });
    assert.equal(created.code, 0, created.message);
    const sid = created.data.sessionId;
    assert.equal(created.data.entryWriteback.writtenRecords, 2);
    assert.deepEqual(writtenRecords.get(ids[0]).签字二维码, writtenRecords.get(ids[1]).签字二维码);
    assert.equal(writtenRecords.get(ids[0]).在线签字.link, created.data.shareUrl);
    assert.equal(writtenRecords.get(ids[1]).在线签字.link, created.data.shareUrl);
    assert.ok(!writtenRecords.get(ids[2]).签字二维码 && !writtenRecords.get(ids[2]).在线签字);
    assert.equal(entryUploads.length, uploadBefore + 1, 'one QR image per batch');
    const secondAuth = await api('/api/sessions/' + sid + '/verify-identity', { name: '李客户', phone: '13900000002' });
    const second = (await api('/api/sessions/' + sid + '/me', undefined, secondAuth.data.authToken)).data.records;
    assert.deepEqual(second.map(r => r.recordId), [ids[1]]);
    assert.equal(second[0].canSign, mode === 'multi');
    if (mode === 'sequential') {
      assert.notEqual((await api('/api/sign/' + sid + '/sign', { ...sign(second[0].signerId), recordId: ids[1] }, secondAuth.data.authToken)).code, 0);
      const firstAuth = await api('/api/sessions/' + sid + '/verify-identity', { name: '张客户', phone: '13900000001' });
      const first = (await api('/api/sessions/' + sid + '/me', undefined, firstAuth.data.authToken)).data.records[0];
      assert.equal((await api('/api/sign/' + sid + '/sign', { ...sign(first.signerId), recordId: ids[0] }, firstAuth.data.authToken)).data.writebackSuccess, true);
      assert.equal((await api('/api/sessions/' + sid + '/me', undefined, secondAuth.data.authToken)).data.records[0].canSign, true);
    }
    assert.equal((await api('/api/sign/' + sid + '/sign', { ...sign(second[0].signerId), recordId: ids[1] }, secondAuth.data.authToken)).data.writebackSuccess, true);
  }
});

test('QR-only and text-link-only configurations work independently without unnecessary uploads', async () => {
  for (const variant of ['qr', 'text']) {
    const uploadBefore = entryUploads.length;
    const id = 'entry-' + variant;
    writtenRecords.set(id, { 姓名: '测试' });
    const config = { ...manual('single', false), recordIds: [id], writebackConfig: { statusField: '签字状态', signatureField: '签名图片',
      ...(variant === 'qr' ? { qrCodeField: '签字二维码' } : { signLinkField: '签字链接文本' }) } };
    const created = await api('/api/sessions', config);
    assert.equal(created.code, 0);
    assert.equal(created.data.entryWriteback.success, true);
    if (variant === 'qr') {
      assert.ok(writtenRecords.get(id).签字二维码[0].file_token);
      assert.ok(!writtenRecords.get(id).签字链接文本);
      assert.equal(entryUploads.length, uploadBefore + 1);
    } else {
      assert.equal(writtenRecords.get(id).签字链接文本, created.data.shareUrl);
      assert.ok(!writtenRecords.get(id).签字二维码);
      assert.equal(entryUploads.length, uploadBefore);
    }
  }
});

test('invalid or overlapping entry columns fail before persisting or modifying any records', async () => {
  writtenRecords.set('entry-invalid', { 姓名: '客户', 手机号码: '13900000001' });
  const config = { ...rowsConfig(['entry-invalid']), writebackConfig: { statusField: '签字状态', signatureField: '签名图片' } };
  for (const mapping of [
    { qrCodeField: '签名图片' }, { qrCodeField: '不存在' }, { qrCodeField: '在线签字' },
    { signLinkField: '签字状态' }, { signLinkField: '姓名' }, { signLinkField: '手机号码' },
    { signLinkField: '不存在' }, { signLinkField: '签字二维码' }, { qrCodeField: '签字二维码', signLinkField: '签字二维码' },
    { qrCodeField: 17 }, { signLinkField: {} },
  ]) {
    const count = db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
    const uploadCount = entryUploads.length;
    const updateCount = entryUpdates.length;
    const result = await api('/api/sessions', { ...config, writebackConfig: { ...config.writebackConfig, ...mapping } });
    assert.notEqual(result.code, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, count);
    assert.equal(entryUploads.length, uploadCount);
    assert.equal(entryUpdates.length, updateCount);
  }
});

test('partial entry failures retain a working session and manager retries only failed rows using the same QR', async () => {
  const ids = ['entry-retry-ok', 'entry-retry-fail'];
  ids.forEach((id, i) => writtenRecords.set(id, { 姓名: '客户' + i, 手机号码: '1390000000' + (i + 1) }));
  const config = { ...rowsConfig(ids), identityMode: 'hybrid', writebackConfig: { statusField: '签字状态', signatureField: '签名图片', qrCodeField: '签字二维码', signLinkField: '在线签字' } };
  failedEntryRecords.add(ids[1]);
  try {
    const created = await api('/api/sessions', config);
    assert.equal(created.code, 0);
    const { sessionId: sid, managementToken, shareUrl, entryWriteback } = created.data;
    assert.equal(entryWriteback.success, false);
    assert.equal(entryWriteback.writtenRecords, 1);
    assert.equal(entryWriteback.failedRecords, 1);
    assert.equal((await api('/api/sessions/' + sid)).code, 0, 'session survives failure');
    const retryPath = '/api/sessions/' + sid + '/sign-entries/retry';
    const beforeUpdates = entryUpdates.length;
    const beforeUploads = entryUploads.length;
    const beforeSessions = db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
    assert.notEqual((await api(retryPath, {})).code, 0);
    const own = await api('/api/sessions/' + sid + '/verify-identity', { name: '客户0', phone: '13900000001' });
    assert.notEqual((await api(retryPath, {}, own.data.authToken)).code, 0);
    const another = await api('/api/sessions', { ...manual('single', false), recordIds: [ids[0]] });
    assert.notEqual((await api(retryPath, {}, another.data.managementToken)).code, 0);
    assert.equal(entryUpdates.length, beforeUpdates);
    failedEntryRecords.clear();
    const retried = await api(retryPath, {}, managementToken);
    assert.equal(retried.data.success, true);
    assert.equal(retried.data.writtenRecords, 2);
    assert.deepEqual(entryUpdates.slice(beforeUpdates).map(r => r.recordId), [ids[1]]);
    assert.equal(entryUploads.length, beforeUploads);
    assert.deepEqual(writtenRecords.get(ids[0]).签字二维码, writtenRecords.get(ids[1]).签字二维码);
    assert.equal(writtenRecords.get(ids[1]).在线签字.link, shareUrl);
    const noopUpdates = entryUpdates.length;
    assert.equal((await api(retryPath, {}, managementToken)).data.success, true);
    assert.equal(entryUpdates.length, noopUpdates, 'repeat retry does not rewrite completed rows');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, beforeSessions + 1, 'only unrelated explicit creation adds session');
    db.prepare('UPDATE sessions SET expires_at=? WHERE id=?').run(new Date(Date.now() - 1000).toISOString(), sid);
    assert.notEqual((await api(retryPath, {}, managementToken)).code, 0);
  } finally { failedEntryRecords.clear(); }
});

test('entry output columns can appear on later pages in a large production table', async () => {
  writtenRecords.set('entry-field-page', { 姓名: '客户' });
  paginatedFields = true;
  try {
    const created = await api('/api/sessions', { ...manual('single', false), recordIds: ['entry-field-page'],
      writebackConfig: { statusField: '签字状态', signatureField: '签名图片', qrCodeField: '签字二维码', signLinkField: '在线签字' } });
    assert.equal(created.code, 0, created.message);
    assert.equal(created.data.entryWriteback.success, true);
    assert.equal(writtenRecords.get('entry-field-page').在线签字.link, created.data.shareUrl);
  } finally { paginatedFields = false; }
});

test('failed QR upload remains retryable with no duplicate sessions or temporary files', async () => {
  writtenRecords.set('entry-upload-fail', { 姓名: '客户' });
  failEntryUpload = true;
  try {
    const created = await api('/api/sessions', { ...manual('single', false), recordIds: ['entry-upload-fail'],
      writebackConfig: { statusField: '签字状态', signatureField: '签名图片', qrCodeField: '签字二维码', signLinkField: '在线签字' } });
    assert.equal(created.code, 0);
    assert.equal(created.data.entryWriteback.success, false);
    assert.equal(created.data.entryWriteback.writtenRecords, 0);
    assert.ok(!writtenRecords.get('entry-upload-fail').在线签字);
    const count = db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
    failEntryUpload = false;
    const retried = await api('/api/sessions/' + created.data.sessionId + '/sign-entries/retry', {}, created.data.managementToken);
    assert.equal(retried.data.success, true);
    assert.equal(writtenRecords.get('entry-upload-fail').在线签字.link, created.data.shareUrl);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, count);
  } finally { failEntryUpload = false; }
});


test('automatic entry columns are created once and reused in single, multi and sequential modes', async () => {
  const start = createdEntryFields.length;
  hiddenEntryFields.add('签字二维码'); hiddenEntryFields.add('在线签字');
  try {
    for (const mode of ['single','multi','sequential']) {
      const ids = mode === 'single' ? ['auto-single'] : ['auto-' + mode + '-1','auto-' + mode + '-2'];
      ids.forEach((id,i) => writtenRecords.set(id, { 姓名: '自动测试' + i, 手机号码: '1390000000' + (i+1) }));
      const config = mode === 'single' ? manual('single',false) : rowsConfig(ids,mode);
      const result = await api('/api/sessions', { ...config, signMode: mode, recordIds: ids,
        writebackConfig: { statusField:'签字状态',signatureField:'签名图片',autoCreateEntryFields:true } });
      assert.equal(result.code,0,result.message);
      assert.equal(result.data.entryWriteback.success,true);
      for (const id of ids) {
        assert.ok(writtenRecords.get(id).签字二维码[0].file_token);
        assert.equal(writtenRecords.get(id).在线签字.link,result.data.shareUrl);
      }
    }
    assert.deepEqual(createdEntryFields.slice(start),[{field_name:'签字二维码',type:17},{field_name:'在线签字',type:15}]);
  } finally { hiddenEntryFields.clear(); }
});

test('concurrent creators and external duplicate-field races reuse the same entry columns', async () => {
  const {validateEntryConfig}=require('../dist/packages/server/src/services/sign-entries');
  const config={...manual('single',false),writebackConfig:{statusField:'签字状态',signatureField:'签名图片',autoCreateEntryFields:true}};
  const start=createdEntryFields.length;
  hiddenEntryFields.add('签字二维码'); hiddenEntryFields.add('在线签字'); fieldCreationRace=true;
  try {
    const results=await Promise.all([validateEntryConfig(config,'token'),validateEntryConfig(config,'token')]);
    assert.ok(results.every(r=>r.qrCodeField==='签字二维码'&&r.linkType===15));
    assert.equal(createdEntryFields.length-start,2);
  } finally {hiddenEntryFields.clear();fieldCreationRace=false;}
});

test('automatic columns reject existing type conflicts before adding columns or sessions', async () => {
  const link=extraFields.find(f=>f.field_name==='在线签字');
  const oldType=link.type;link.type=17;hiddenEntryFields.add('签字二维码');
  const count=db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n,created=createdEntryFields.length;
  try {
    const result=await api('/api/sessions',{...manual('single',false),writebackConfig:{statusField:'签字状态',signatureField:'签名图片',autoCreateEntryFields:true}});
    assert.notEqual(result.code,0);assert.match(result.message,/在线签字列必须/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n,count);
    assert.equal(createdEntryFields.length,created);
  } finally {link.type=oldType;hiddenEntryFields.clear();}
});

test('failed automatic creation reports permission requirements and retries reuse a partially added column', async () => {
  const config={...manual('single',false),writebackConfig:{statusField:'签字状态',signatureField:'签名图片',autoCreateEntryFields:true}};
  hiddenEntryFields.add('在线签字'); failFieldCreation=true;
  const count=db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n,created=createdEntryFields.length;
  try {
    const failed=await api('/api/sessions',config);
    assert.notEqual(failed.code,0);assert.match(failed.message,/新增字段权限/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n,count);
    failFieldCreation=false;
    const result=await api('/api/sessions',config);
    assert.equal(result.code,0,result.message);
    assert.deepEqual(createdEntryFields.slice(created),[{field_name:'在线签字',type:15}]);
  } finally {hiddenEntryFields.clear();failFieldCreation=false;}
});

test('automatic mode preserves protected identity columns and validates its flag', async () => {
  const created=createdEntryFields.length;
  for(const autoCreateEntryFields of [true,'true']) {
    const result=await api('/api/sessions',{...manual('single',false),writebackConfig:{statusField:'签字二维码',signatureField:'签名图片',autoCreateEntryFields}});
    assert.notEqual(result.code,0);
  }
  assert.equal(createdEntryFields.length,created);
});

function enableTestSms() {
  Object.assign(process.env, {SMS_VERIFICATION_ENABLED:'true',ALIYUN_SMS_ACCESS_KEY_ID:'test-id',ALIYUN_SMS_ACCESS_KEY_SECRET:'test-secret',
    ALIYUN_SMS_SIGN_NAME:'测试签字',ALIYUN_SMS_TEMPLATE_CODE:'SMS_TEST',SMS_CODE_SECRET:'test-pepper-for-isolated-tests-32-characters',
    SMS_DAILY_LIMIT:'100',SMS_PHONE_DAILY_LIMIT:'10',SMS_IP_DAILY_LIMIT:'50'});
  db.prepare("DELETE FROM auth_limits WHERE scope LIKE 'sms:%'").run(); db.prepare('DELETE FROM sms_challenges').run();
  smsMessages.length=0; smsProviderFailure=false;
}
async function smsSession(mode='multi', legacy=false) {
  const config={...manual(mode),identityMode:legacy?'legacy':'hybrid',recordIds:['sms-'+mode]};
  const result=await api('/api/sessions',config);assert.equal(result.code,0,result.message);
  return {id:result.data.sessionId,config,signers:JSON.parse(db.prepare('SELECT signers FROM sessions WHERE id=?').get(result.data.sessionId).signers)};
}
const smsPath=(id,suffix)=>'/api/sessions/'+id+'/'+suffix;
const identity={name:'张客户',phone:'13900000001'};
const resetCooldown=()=>db.prepare("DELETE FROM auth_limits WHERE scope LIKE 'sms:cooldown:%'").run();

test('SMS: Alibaba RPC request matches a fixed signature and safely encodes template variables',()=>{
  enableTestSms();
  try {
    const {buildSmsRequest}=require('../dist/packages/server/src/services/sms');
    const encoded=buildSmsRequest('13900000001','012345','fixed-nonce',new Date('2026-12-14T01:02:03.000Z'));
    const params=new URLSearchParams(encoded);
    assert.equal(params.get('Signature'),'4FJUwBmzB4eAarbTvSgLaNrwud8=');
    assert.equal(params.get('Timestamp'),'2026-12-14T01:02:03Z');
    assert.equal(params.get('SignName'),'测试签字');
    assert.deepEqual(JSON.parse(params.get('TemplateParam')),{code:'012345'});
    assert.equal(params.has('AccessKeySecret'),false);
  } finally {process.env.SMS_VERIFICATION_ENABLED='false';}
});

test('SMS: server-verified Feishu identity still opens only own rows without sending SMS',async()=>{
  enableTestSms();process.env.FEISHU_OAUTH_ENABLED='true';
  try {
    const {id,signers}=await smsSession();
    const origin=`http://127.0.0.1:${server.address().port}`;
    const start=await realFetch(origin+`/api/auth/feishu/start/${id}`,{redirect:'manual'});
    const state=new URL(start.headers.get('location')).searchParams.get('state');
    const cookie=start.headers.get('set-cookie').split(';')[0];
    loginMobile='+8613900000002';
    const complete=await realFetch(origin+`/api/auth/feishu/callback?state=${state}&code=provider-test-code`,{redirect:'manual',headers:{cookie}});
    const ticket=complete.headers.get('location').split('loginCode=')[1];
    assert.ok(ticket);
    const exchange=await realFetch(origin+'/api/auth/feishu/exchange',{method:'POST',headers:{'Content-Type':'application/json',cookie},body:JSON.stringify({sessionId:id,code:ticket})}).then(r=>r.json());
    assert.equal(exchange.code,0,exchange.message);
    const token=exchange.data.authToken;
    assert.equal(db.prepare('SELECT auth_method FROM identity_auth WHERE token_hash=?').get(createHash('sha256').update(token).digest('hex')).auth_method,'feishu');
    const me=await api(smsPath(id,'me'),undefined,token);
    assert.equal(me.code,0,me.message);assert.equal(me.data.name,'李客户');
    assert.ok(me.data.records.every(row=>row.signerId===signers.find(s=>s.name==='李客户').id));
    assert.notEqual((await api(smsPath(id,'records/sms-multi')+'?signerId='+signers.find(s=>s.name==='张客户').id,undefined,token)).code,0);
    assert.equal(smsMessages.length,0);
  } finally {process.env.FEISHU_OAUTH_ENABLED='false';process.env.SMS_VERIFICATION_ENABLED='false';}
});

test('SMS: account credentials fail closed and no network request happens before a valid match',async()=>{
  enableTestSms();
  try{
    const {id}=await smsSession();
    assert.equal((await api('/api/sessions/'+id)).data.smsRequired,true);
    const key=process.env.ALIYUN_SMS_ACCESS_KEY_SECRET;delete process.env.ALIYUN_SMS_ACCESS_KEY_SECRET;
    assert.match((await api(smsPath(id,'send-code'),identity)).message,/未配置/);
    process.env.ALIYUN_SMS_ACCESS_KEY_SECRET=key;
    for(const data of [{...identity,name:'其他人'},{...identity,phone:'13900000009'},{...identity,phone:13900000001}])assert.notEqual((await api(smsPath(id,'send-code'),data)).code,0);
    assert.equal(smsMessages.length,0);
    assert.notEqual((await api(smsPath(id,'verify-identity'),identity)).code,0);
    assert.notEqual((await api(smsPath(id,'verify-phone'),{...identity,signerId:'anything'})).code,0);
    assert.equal((await api('/api/sessions',{...manual('single',false),identityMode:'hybrid'})).code,0);
  }finally{process.env.SMS_VERIFICATION_ENABLED='false';}
});

test('SMS: code is hashed, single-use, required at API level and reveals only own rows',async()=>{
  enableTestSms();
  try{
    const {id,signers,config}=await smsSession();
    const sent=await api(smsPath(id,'send-code'),{...identity,phone:'+86 139-0000-0001'});
    assert.equal(sent.code,0,sent.message);assert.equal(sent.data.retryAfter,60);assert.equal(sent.data.expiresIn,300);
    assert.equal('code' in sent.data,false);assert.equal(smsMessages.length,1);assert.equal(smsMessages[0].phone,identity.phone);
    const code=smsMessages[0].code;assert.match(code,/^\d{6}$/);
    const stored=db.prepare('SELECT * FROM sms_challenges').get();
    assert.equal(stored.code_hash.length,64);assert.notEqual(stored.code_hash,createHash('sha256').update(code).digest('hex'));
    assert.equal(Object.values(stored).includes(code),false);
    const bad=code==='000000'?'000001':'000000';
    assert.notEqual((await api(smsPath(id,'verify-identity'),{...identity,code:bad})).code,0);
    assert.notEqual((await api(smsPath(id,'records/'+config.recordIds[0])+'?signerId='+signers[0].id)).code,0);
    const verified=await api(smsPath(id,'verify-identity'),{...identity,code});assert.equal(verified.code,0,verified.message);
    const token=verified.data.authToken;
    assert.equal(db.prepare('SELECT auth_method FROM identity_auth WHERE token_hash=?').get(createHash('sha256').update(token).digest('hex')).auth_method,'sms');
    assert.notEqual((await api(smsPath(id,'verify-identity'),{...identity,code})).code,0);
    const info=await api('/api/sessions/'+id,undefined,token);assert.deepEqual(info.data.signers.map(s=>s.name),[identity.name]);
    const me=await api(smsPath(id,'me'),undefined,token);assert.equal(me.code,0);assert.equal(me.data.phone,'139****0001');
    const ownSigner=signers.find(s=>s.name===identity.name),otherSigner=signers.find(s=>s.name!==identity.name);
    assert.notEqual((await api(smsPath(id,'records/'+config.recordIds[0])+'?signerId='+otherSigner.id,undefined,token)).code,0);
    assert.equal((await api('/api/sign/'+id+'/sign',{...sign(ownSigner.id),recordId:config.recordIds[0]},token)).code,0);
  }finally{process.env.SMS_VERIFICATION_ENABLED='false';}
});

test('SMS: code bound to session and identity; fifth incorrect attempt locks it; expiry and resend invalidate old code',async()=>{
  enableTestSms();
  try{
    const a=await smsSession(),b=await smsSession();
    await api(smsPath(a.id,'send-code'),identity);const first=smsMessages.at(-1).code;
    assert.notEqual((await api(smsPath(b.id,'verify-identity'),{...identity,code:first})).code,0);
    assert.notEqual((await api(smsPath(a.id,'verify-identity'),{name:'李客户',phone:'13900000002',code:first})).code,0);
    const wrong=first==='000000'?'000001':'000000';
    for(let i=0;i<5;i++)assert.notEqual((await api(smsPath(a.id,'verify-identity'),{...identity,code:wrong})).code,0);
    assert.notEqual((await api(smsPath(a.id,'verify-identity'),{...identity,code:first})).code,0);
    resetCooldown();await api(smsPath(a.id,'send-code'),identity);const second=smsMessages.at(-1).code;
    const row=db.prepare('SELECT * FROM sms_challenges').get();assert.equal(row.attempts,0);
    if(second!==first)assert.notEqual((await api(smsPath(a.id,'verify-identity'),{...identity,code:first})).code,0);
    db.prepare('UPDATE sms_challenges SET expires_at=?').run(Date.now()-1);
    assert.notEqual((await api(smsPath(a.id,'verify-identity'),{...identity,code:second})).code,0);
  }finally{process.env.SMS_VERIFICATION_ENABLED='false';}
});

test('SMS: concurrent sends reserve once; pending codes cannot verify; failure never falls back to name/phone',async()=>{
  enableTestSms();
  try{
    const {id}=await smsSession();let release;smsProviderDelay=new Promise(resolve=>release=resolve);
    const first=api(smsPath(id,'send-code'),identity);
    while(!smsMessages.length)await new Promise(resolve=>setTimeout(resolve,5));
    assert.notEqual((await api(smsPath(id,'verify-identity'),{...identity,code:smsMessages[0].code})).code,0);
    const repeat=await api(smsPath(id,'send-code'),identity);assert.notEqual(repeat.code,0);assert.equal(smsMessages.length,1);
    release();assert.equal((await first).code,0);smsProviderDelay=undefined;
    resetCooldown();smsProviderFailure=true;
    assert.notEqual((await api(smsPath(id,'send-code'),identity)).code,0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM sms_challenges').get().n,0);
    assert.notEqual((await api(smsPath(id,'verify-identity'),{...identity,code:smsMessages.at(-1).code})).code,0);
  }finally{smsProviderDelay=undefined;process.env.SMS_VERIFICATION_ENABLED='false';}
});

test('SMS: phone cooldown and global/phone/IP daily quotas persist across sessions',async()=>{
  enableTestSms();
  try{
    const a=await smsSession(),b=await smsSession();
    assert.equal((await api(smsPath(a.id,'send-code'),identity)).code,0);
    assert.notEqual((await api(smsPath(b.id,'send-code'),identity)).code,0);
    assert.equal(smsMessages.length,1);
    for(const key of ['SMS_DAILY_LIMIT','SMS_PHONE_DAILY_LIMIT','SMS_IP_DAILY_LIMIT']) {
      enableTestSms();process.env[key]='1';
      assert.equal((await api(smsPath(a.id,'send-code'),identity)).code,0);
      resetCooldown();assert.notEqual((await api(smsPath(b.id,'send-code'),identity)).code,0);assert.equal(smsMessages.length,1);
    }
  }finally{process.env.SMS_VERIFICATION_ENABLED='false';}
});

test('SMS: old phone-only tokens are revoked, legacy verification requires SMS, plain sessions remain usable',async()=>{
  enableTestSms();
  try{
    const {id,signers}=await smsSession('single',true);
    const old=authorizeSigner;
    process.env.SMS_VERIFICATION_ENABLED='false';
    const row=db.prepare('SELECT * FROM sessions WHERE id=?').get(id);
    const oldToken=old(row,signers[0],identity.phone,'test');
    const plain=await api('/api/sessions',manual('single',false));
    const hybrid=await smsSession();
    const oldHybrid=(await api(smsPath(hybrid.id,'verify-identity'),identity)).data.authToken;
    process.env.SMS_VERIFICATION_ENABLED='true';
    assert.notEqual((await api(smsPath(id,'my-records')+'?signerId='+signers[0].id,undefined,oldToken)).code,0);
    assert.notEqual((await api(smsPath(hybrid.id,'me'),undefined,oldHybrid)).code,0);
    assert.equal((await api('/api/sessions/'+plain.data.sessionId)).code,0);
    assert.equal((await api(smsPath(plain.data.sessionId,'verify-phone'),{})).code,0);
    assert.notEqual((await api(smsPath(id,'verify-phone'),{signerId:signers[0].id,phone:identity.phone})).code,0);
    const sent=await api(smsPath(id,'send-code'),{signerId:signers[0].id,phone:identity.phone});assert.equal(sent.code,0);
    const verified=await api(smsPath(id,'verify-phone'),{signerId:signers[0].id,phone:identity.phone,code:smsMessages.at(-1).code});assert.equal(verified.code,0,verified.message);
    assert.equal((await api(smsPath(id,'my-records')+'?signerId='+signers[0].id,undefined,verified.data.authToken)).code,0);
  }finally{process.env.SMS_VERIFICATION_ENABLED='false';}
});

test('plain single signs and writes back without SMS while verified sessions still require it', async () => {
  enableTestSms();
  try {
    const config = { ...manual('single', false), identityMode: 'hybrid', recordIds: ['plain-sms-exempt'] };
    const created = await api('/api/sessions', config);
    assert.equal(created.code, 0, created.message);
    const sid = created.data.sessionId;
    const info = await api('/api/sessions/' + sid);
    assert.equal(info.data.verifyIdentity, false);
    assert.equal(info.data.smsRequired, false);
    const detail = await api(`/api/sessions/${sid}/records/plain-sms-exempt`);
    assert.equal(detail.code, 0, detail.message);
    const signed = await api(`/api/sign/${sid}/sign`, { ...sign(), recordId: 'plain-sms-exempt' });
    assert.equal(signed.code, 0, signed.message);
    assert.equal(signed.data.writebackSuccess, true);
    assert.equal(writtenRecords.get('plain-sms-exempt').签字状态, '已签');
    assert.equal(smsMessages.length, 0);
  } finally { process.env.SMS_VERIFICATION_ENABLED = 'false'; }
});

test('batch sequential: incomplete identities remain shared business rows, phone-only SMS, scoped writeback and ordering', async () => {
  enableTestSms();
  try {
    const ids = ['batch-content-1', 'batch-content-2', 'batch-person-1', 'batch-person-2'];
    writtenRecords.set(ids[0], { 姓名: '业务经办人（不参与签字）', 手机号码: '', 用途: '货款' });
    writtenRecords.set(ids[1], { 手机号码: '13900000003', 用途: '报销' });
    writtenRecords.set(ids[2], { 姓名: '张客户', 手机号码: '13900000001' });
    writtenRecords.set(ids[3], { 姓名: '李客户', 手机号码: '13900000002' });
    const config = { ...rowsConfig(ids), identityMode: 'hybrid', signMode: 'sequential', batchConfirm: true,
      fields: [{ id: 'purpose', name: '用途', type: 1, selected: true, order: 0 },
        { id: 'phone', name: '手机号码', type: 1, selected: true, order: 1 }],
      writebackConfig: { statusField: '签字状态', signatureField: '签名图片', autoCreateEntryFields: true } };
    const roster = await api('/api/sessions/participants', config);
    assert.equal(roster.code, 0, roster.message);
    assert.deepEqual(roster.data.map(s => s.name), ['张客户', '李客户']);
    const created = await api('/api/sessions', config);
    assert.equal(created.code, 0, created.message);
    const sid = created.data.sessionId;
    assert.equal(created.data.entryWriteback.totalRecords, 2);
    assert.ok(!writtenRecords.get(ids[0]).在线签字);
    const stored = db.prepare('SELECT * FROM sessions WHERE id=?').get(sid);
    assert.deepEqual(JSON.parse(stored.content_record_ids), ids.slice(0, 2));
    const signers = JSON.parse(stored.signers);
    assert.equal((await api(`/api/sessions/${sid}`)).data.signers.length, 0);
    const tokens = [];
    for (let i = 0; i < 2; i++) {
      const identity = { phone: signers[i].phone };
      assert.equal((await api(`/api/sessions/${sid}/send-code`, identity)).code, 0);
      assert.notEqual((await api(`/api/sessions/${sid}/verify-identity`, identity)).code, 0);
      const auth = await api(`/api/sessions/${sid}/verify-identity`, { ...identity, code: smsMessages.at(-1).code });
      assert.equal(auth.code, 0, auth.message);
      tokens.push(auth.data.authToken);
      const mine = await api(`/api/sessions/${sid}/me`, undefined, tokens[i]);
      assert.deepEqual(mine.data.records.map(r => r.recordId), [ids[i + 2]]);
      const detail = await api(`/api/sessions/${sid}/records/${ids[i + 2]}?signerId=${signers[i].id}`, undefined, tokens[i]);
      assert.equal(detail.code, 0, detail.message);
      assert.deepEqual(detail.data.batchRecords.map(r => r.recordData.purpose), ['货款', '报销']);
      assert.equal(detail.data.fields.some(f => f.id === 'phone'), false);
      assert.equal(detail.data.canSign, i === 0);
      assert.deepEqual(detail.data.allSigners.map(s => s.name), [signers[i].name], 'unsigned predecessors stay hidden');
      const progress = await api(`/api/sessions/${sid}/records/${ids[i + 2]}?signerId=${signers[i].id}&progressOnly=1`, undefined, tokens[i]);
      assert.equal(progress.code, 0);
      assert.equal(progress.data.batchRecords, undefined, 'polling does not reread the whole batch');
      assert.notEqual((await api(`/api/sessions/${sid}/records/${ids[3-i]}?signerId=${signers[1-i].id}`, undefined, tokens[i])).code, 0);
    }
    const submit = i => api(`/api/sign/${sid}/sign`, { ...sign(signers[i].id), recordId: ids[i+2] }, tokens[i]);
    assert.notEqual((await submit(1)).code, 0);
    assert.equal((await submit(0)).data.writebackSuccess, true);
    assert.equal(writtenRecords.get(ids[2]).签字状态, '已签');
    assert.ok(!writtenRecords.get(ids[3]).签字状态);
    const secondProgress = await api(`/api/sessions/${sid}/records/${ids[3]}?signerId=${signers[1].id}&progressOnly=1`, undefined, tokens[1]);
    assert.equal(secondProgress.code, 0);
    assert.equal(secondProgress.data.canSign, true);
    assert.deepEqual(secondProgress.data.allSigners.map(s => s.name), ['张客户', '李客户']);
    assert.ok(secondProgress.data.allSigners[0].isSigned && secondProgress.data.allSigners[0].signatureUrl && secondProgress.data.allSigners[0].signedAt);
    assert.equal(secondProgress.data.batchRecords, undefined);
    const firstProgress = await api(`/api/sessions/${sid}/records/${ids[2]}?signerId=${signers[0].id}`, undefined, tokens[0]);
    assert.deepEqual(firstProgress.data.allSigners.map(s => s.name), ['张客户']);
    assert.notEqual((await api(`/api/sign/${sid}/sign`, { ...sign(signers[0].id), recordId: ids[0] }, tokens[0])).code, 0);
    assert.equal((await submit(1)).data.writebackSuccess, true);
    assert.equal(writtenRecords.get(ids[3]).签字状态, '已签');
    for (const id of ids.slice(0, 2)) { assert.ok(!writtenRecords.get(id).签名图片); assert.ok(!writtenRecords.get(id).签字状态); }
    const status = await api(`/api/sessions/${sid}/status`, undefined, created.data.managementToken);
    assert.equal(status.data.signedCount, 2);
    assert.equal((await api('/api/sessions/participants', { ...config, batchConfirm: false })).code, 1);
    writtenRecords.set(ids[0], { 姓名: '缺少手机号' });
    assert.equal((await api('/api/sessions/participants', config)).code, 0);
    writtenRecords.set(ids[0], { 手机号码: '13900000003' });
    assert.equal((await api('/api/sessions/participants', config)).code, 0);
    writtenRecords.set(ids[0], { 姓名: '手机号格式错误', 手机号码: '123' });
    assert.notEqual((await api('/api/sessions/participants', config)).code, 0);
    writtenRecords.set(ids[0], {}); writtenRecords.set(ids[2], {}); writtenRecords.set(ids[3], {});
    assert.notEqual((await api('/api/sessions/participants', config)).code, 0);
    assert.notEqual((await api('/api/sessions', { ...config, signMode: 'multi' })).code, 0);
  } finally { process.env.SMS_VERIFICATION_ENABLED = 'false'; }
});

test('batch attachment display retains columns and limits downloads to authorized visible record fields', async () => {
  const ids = ['preview-content', 'preview-signer-1', 'preview-signer-2'];
  const image = token => [{ name: 'existing-signature.png', type: 'image/png', file_token: token }];
  writtenRecords.set(ids[0], { 用途: '保留业务内容', 签名图片: image('content-image'), 签字状态: '原始状态', 业务附件: image('invoice-image'), 隐藏附件: image('hidden-image') });
  writtenRecords.set(ids[1], { 姓名: '签字人甲', 手机号码: '13900000001', 签名图片: image('own-image') });
  writtenRecords.set(ids[2], { 姓名: '签字人乙', 手机号码: '13900000002', 签名图片: image('other-image') });
  const config = { ...rowsConfig(ids), identityMode: 'hybrid', signMode: 'sequential', batchConfirm: true,
    fields: [{ id: 'purpose', name: '用途', type: 1, selected: true, order: 0 },
      { id: 'signature', name: '签名图片', type: 17, selected: true, order: 1 },
      { id: 'status', name: '签字状态', type: 1, selected: true, order: 2 },
      { id: 'invoice', name: '业务附件', type: 17, selected: true, order: 3 },
      { id: 'hidden', name: '隐藏附件', type: 17, selected: false, order: 4 }] };
  const created = await api('/api/sessions', config);
  assert.equal(created.code, 0, created.message);
  const sid = created.data.sessionId;
  const row = db.prepare('SELECT * FROM sessions WHERE id=?').get(sid);
  const signers = JSON.parse(row.signers);
  const { issueIdentityToken } = require('../dist/packages/server/src/services/auth');
  const token = issueIdentityToken(row, [signers[0].id]);
  const otherToken = issueIdentityToken(row, [signers[1].id]);
  const detail = await api(`/api/sessions/${sid}/records/${ids[1]}?signerId=${signers[0].id}`, undefined, token);
  assert.deepEqual(detail.data.fields, config.fields, 'keep original selected fields, order and types');
  assert.deepEqual(detail.data.batchRecords[0].recordData.signature, image('content-image'));
  assert.equal(detail.data.batchRecords[0].recordData.status, '原始状态');
  const download = async (recordId, fieldId, fileToken, auth = token, signerId = signers[0].id) => {
    await ready;
    return fetch(`http://127.0.0.1:${server.address().port}/api/sessions/${sid}/attachments/${recordId}/${fieldId}/${fileToken}?signerId=${signerId}`, { headers: auth ? { Authorization: `Bearer ${auth}` } : {} });
  };
  let response = await download(ids[0], 'signature', 'content-image');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(png.split(',')[1], 'base64'));
  assert.deepEqual(attachmentDownloads.at(-1).extra, { bitablePerm: { tableId: 'table', attachments: { signature: { [ids[0]]: ['content-image'] } } } });
  assert.equal((await download(ids[1], 'signature', 'own-image')).status, 200);
  assert.equal((await download(ids[0], 'invoice', 'invoice-image', otherToken, signers[1].id)).status, 200, 'waiting signer may preview shared content');
  const before = attachmentDownloads.length;
  for (const args of [[ids[0], 'signature', 'content-image', ''], [ids[2], 'signature', 'other-image'],
    [ids[0], 'hidden', 'hidden-image'], [ids[0], 'purpose', 'content-image'], [ids[0], 'signature', 'arbitrary-token'],
    [ids[0], 'signature', 'content-image', token, signers[1].id], ['unselected', 'signature', 'content-image']]) {
    assert.equal((await download(...args)).status, 403);
  }
  assert.equal(attachmentDownloads.length, before, 'reject unauthorized downloads before contacting storage');
  for (const file of ['failed-image', 'oversized-image']) {
    writtenRecords.set(ids[0], { 签名图片: image(file) });
    response = await download(ids[0], 'signature', file);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).message, '附件暂时无法加载，请确认登录状态及表格权限');
  }
});

test('SMS: shared sequential entrance still enforces previous signer after SMS verification',async()=>{
  enableTestSms();
  try{
    const {id,signers,config}=await smsSession('sequential');
    const tokens=new Map();
    for(const signer of signers){
      const data={name:signer.name,phone:signer.phone};
      assert.equal((await api(smsPath(id,'send-code'),data)).code,0);
      const result=await api(smsPath(id,'verify-identity'),{...data,code:smsMessages.at(-1).code});assert.equal(result.code,0,result.message);
      tokens.set(signer.id,result.data.authToken);
    }
    const submit=i=>api('/api/sign/'+id+'/sign',{...sign(signers[i].id),recordId:config.recordIds[0]},tokens.get(signers[i].id));
    assert.notEqual((await submit(1)).code,0);
    assert.equal((await submit(0)).code,0);
    assert.equal((await submit(1)).code,0);
  }finally{process.env.SMS_VERIFICATION_ENABLED='false';}
});

after(async () => { global.fetch = realFetch; await new Promise(resolve => server.close(resolve)); db.close(); });
