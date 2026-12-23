/**
 * 会话管理路由
 * 挂载于 /api/sessions
 *
 * 端点:
 *   POST /                              - 创建签名会话
 *   GET  /:sessionId                     - 获取会话基本信息
 *   POST /:sessionId/verify-phone        - 完整手机号匹配
 *   GET  /:sessionId/records/:recordId    - 获取记录签字页面数据
 *   GET  /:sessionId/status               - 获取会话签字状态概览
 */
import { Router, type Request, type Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import {
  getSession,
  createSession,
  getSignRecord,
  getSignRecordsBySession,
  getSignRecordsBySigner,
  getSignRecordsByRecord,
  createSignRecord,
  markRecordViewed,
  type SessionRow,
} from '../db';
import db from '../db';
import { authorizeSigner, requireSigner, getIdentitySignerIds, issueIdentityToken, matchIdentity, limit, issueManagementToken, isSessionManager } from '../services/auth';
import { smsRequired, requestSmsCode, consumeSmsCode, SMS_RETRY_SECONDS } from '../services/sms';
import { ownRecords, mySignerIds, activeSession } from '../services/identity';
import { feishuLoginEnabled } from './feishu-login';
import { validateEntryConfig, createEntryJob, writeSignEntries } from '../services/sign-entries';
import { signatureUrl as makeSignatureUrl } from '../services/signature-url';
import { rememberTableIdentity, resumeTableIdentity, forgetTableIdentity, checkRememberedOrigin } from '../services/remembered-identity';
import { resolveParticipants, resolveTableParticipants, resolveManualParticipants, resolveRowParticipants } from '../services/participants';
import { maskPhone, pendingPredecessor } from '../services/workflow';
import type { SignMode } from '../../../../shared/types';
import { generateQRCode } from '../services/qrcode';
import { getRecord, downloadRecordAttachment, RecordReadError } from '../services/bitable';
import { getTenantAccessToken } from '../services/feishu-token';
import { PUBLIC_URL as BASE_URL } from '../services/public-url';
import type {
  CreateSessionRequest,
  CreateSessionResponse,
  SessionDetail,
  SessionStatus,
  RecordSignStatus,
  FieldConfig,
  Signer,
  SignerStatus,
  VerifyPhoneResponse,
  ApiResponse,
} from '../../../../shared/types';

const router = Router();
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

// ==================== 辅助函数 ====================

/** 发送成功响应 (code=0) */
function sendSuccess<T>(res: Response, data: T): void {
  const response: ApiResponse<T> = { code: 0, message: 'success', data };
  res.json(response);
}

/** 发送错误响应 (code!=0) */
function sendError(res: Response, message: string, code = 1): void {
  const response: ApiResponse<null> = { code, message, data: null };
  res.json(response);
}

/** 解析 session 行中的 JSON 字段 */
function parseSessionRow(row: SessionRow) {
  return {
    id: row.id,
    app_token: row.app_token,
    table_id: row.table_id,
    table_name: row.table_name,
    form_name: row.form_name,
    sign_mode: row.sign_mode,
    verify_identity: !!row.verify_identity,
    fields_config: JSON.parse(row.fields_config) as FieldConfig[],
    signers: JSON.parse(row.signers) as Signer[],
    record_ids: JSON.parse(row.record_ids) as string[],
    access_token: row.access_token,
    phone_field: row.phone_field,
    status_field: row.status_field,
    signature_field: row.signature_field,
    created_at: row.created_at,
    expires_at: row.expires_at,
  };
}

/**
 * 将飞书 API 返回的字段数据 (key 为字段名) 转换为以字段 ID 为 key,
 * 且只保留选中字段。H5 前端通过 recordData[field.id] 访问数据。
 */
function transformRecordData(
  rawData: Record<string, unknown>,
  fields: FieldConfig[]
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    if (!field.selected) continue;
    // 飞书 API 返回数据 key 为字段名, 也兼容字段 ID
    const value = rawData[field.name] ?? rawData[field.id];
    if (value !== undefined) {
      result[field.id] = value;
    }
  }
  return result;
}

// ==================== 路由 ====================

/**
 * POST / - 创建签名会话
 *
 * 请求体: CreateSessionRequest
 * 响应:   CreateSessionResponse
 *
 * 逐行签字 (participantMode=rows): 会签和逐级模式每行仅创建其所属签字人的记录。
 * 兼容旧版共同签署: 为每个 recordId × 每个 signer 创建签字记录。
 * 单签模式 (signMode=single):
 *   为每个 recordId 创建一条签字记录
 */
router.post('/participants', async (req, res) => {
  try {
    const { appToken, tableId, recordIds, personField, signerFields, participantMode, rowSignerFields, signMode, batchConfirm } = req.body;
    const signers = participantMode === 'rows'
      ? await resolveRowParticipants(appToken, tableId, recordIds, rowSignerFields, signMode === 'sequential', signMode === 'sequential' && batchConfirm === true)
      : signerFields !== undefined || !personField
      ? await resolveTableParticipants(appToken, tableId, recordIds, signerFields)
      : await resolveParticipants(appToken, tableId, recordIds, personField);
    sendSuccess(res, signers.map(s => ({ id: s.id, userId: s.userId, name: s.name, maskedPhone: maskPhone(s.phone || '') })));
  } catch (err) { sendError(res, err instanceof Error ? err.message : '获取签字人失败'); }
});

router.post('/', async (req: Request, res: Response) => {
  try {
    const body = req.body as CreateSessionRequest;
    if (!body.appToken || !body.tableId || !Array.isArray(body.recordIds) || !body.recordIds.length) throw new Error('请选择数据表及待签字记录');
    if (!['single','multi','sequential'].includes(body.signMode)) throw new Error('签字模式无效');
    if (!body.formName?.trim()) throw new Error('请输入确认单名称');
    if (body.identityMode !== undefined && !['hybrid', 'legacy'].includes(body.identityMode)) throw new Error('身份核对方式无效');
    const rowMode = body.participantMode === 'rows';
    if (body.batchConfirm !== undefined && typeof body.batchConfirm !== 'boolean') throw new Error('整批确认配置无效');
    const batchConfirm = body.batchConfirm === true;
    if (batchConfirm && (!rowMode || body.signMode !== 'sequential')) throw new Error('整批确认仅用于表格逐级签字');
    let contentRecordIds: string[] = [];
    const maxRecords = rowMode ? 1000 : 100;
    if (body.recordIds.length > maxRecords || body.recordIds.some(id => typeof id !== 'string' || !id)) throw new Error(`每份确认单支持1至${maxRecords}条记录`);
    if (rowMode && !['multi', 'sequential'].includes(body.signMode)) throw new Error('逐行签字人仅用于多人会签或逐级签字');
    const verified = body.signMode !== 'single' || body.verifyIdentity;
    let signers: Signer[];
    if (body.participantMode !== undefined && !['manual','rows'].includes(body.participantMode)) throw new Error('签字人配置方式无效');
    if (rowMode) {
      signers = await resolveRowParticipants(body.appToken, body.tableId, body.recordIds, body.rowSignerFields!, body.signMode === 'sequential', batchConfirm);
      if (batchConfirm) {
        const signerRows = new Set(signers.map(s => s.recordId!));
        contentRecordIds = [...new Set(body.recordIds)].filter(id => !signerRows.has(id));
        // Tables containing only signer rows can also be confirmed as one batch.
        if (!contentRecordIds.length) contentRecordIds = [...new Set(body.recordIds)];
      }
      if (body.rowSignerIds !== undefined) {
        if (!Array.isArray(body.rowSignerIds) || !body.rowSignerIds.length || body.rowSignerIds.length > 1000 || body.rowSignerIds.some(id => typeof id !== 'string' || !id)) throw new Error('请至少勾选一位签字人，最多1000位');
        const chosen = new Set(body.rowSignerIds);
        if ([...chosen].some(id => !signers.some(s => s.id === id))) throw new Error('签字人已变更，请重新读取并勾选');
        signers = signers.filter(s => chosen.has(s.id));
      }
    } else if (body.participantMode === 'manual') {
      signers = resolveManualParticipants(body.signers, body.signMode === 'single', !!verified);
    } else if (verified) {
      signers = body.signerFields !== undefined || !body.personField
        ? await resolveTableParticipants(body.appToken, body.tableId, body.recordIds, body.signerFields!)
        : await resolveParticipants(body.appToken, body.tableId, body.recordIds, body.personField);
      const chosen = new Set((body.signers || []).map(s => s.id));
      if (chosen.size) {
        if ([...chosen].some(id => !signers.some(s => s.id === id))) throw new Error('签字人已变更，请重新读取');
        signers = signers.filter(s => chosen.has(s.id));
      }
      if (!signers.length || (body.signMode === 'single' && signers.length !== 1)) throw new Error('单人模式请选择一位签字人，多人模式请至少选择一位');
    } else {
      signers = [{ id: uuidv4(), name: body.signers?.[0]?.name?.trim() || '签字人' }];
    }
    const sessionId = uuidv4();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 86400000);
    const recordIds = [...new Set(rowMode ? signers.map(s => s.recordId!) : body.recordIds)];
    // The widget's SDK connection does not prove the backend has table access.
    // Verify it before persisting a session or presenting a working QR code.
    let accessToken: string;
    try { accessToken = await getTenantAccessToken(); }
    catch (err) {
      const cause = err instanceof Error ? err.message : '';
      throw new Error(cause.includes('未配置')
        ? '后端未配置飞书应用凭证，请配置 packages/server/.env 后重启后端'
        : '后端获取飞书应用凭证失败，请检查应用配置及电脑到飞书的网络连接');
    }
    for (const recordId of rowMode ? [] : recordIds) {
      try { await getRecord(accessToken, body.appToken, body.tableId, recordId); }
      catch (err) {
        const detail = err instanceof RecordReadError ? err.message : '连接飞书失败，请检查后端网络后重试';
        if (process.env.NODE_ENV === 'development') {
          // Identifiers only: do not log request bodies, signer names, phones or tokens.
          console.error('[创建前读取检查]', { appToken: body.appToken, tableId: body.tableId, recordId, detail });
        }
        throw new Error(`后端无法读取所选记录：${detail}。请核对表格访问权限，或重新打开插件选择记录`);
      }
    }
    const shareUrl = `${BASE_URL}/h5/#/v/${sessionId}`;
    const entryConfig = await validateEntryConfig(body, accessToken);
    const qrCodeUrl = await generateQRCode(shareUrl);
    // Phone columns are verification secrets; do not publish them as H5 display fields.
    const phoneFields = new Set(verified ? body.signerFields?.map(pair => pair.phoneField) || [] : []);
    if (rowMode) phoneFields.add(body.rowSignerFields!.phoneField);
    const displayFields = (body.fields || []).filter(field => !phoneFields.has(field.name) && field.name !== entryConfig?.qrCodeField && field.name !== entryConfig?.signLinkField && !(verified && body.participantMode === 'manual' && (field.type === 13 || /手机|电话/.test(field.name))));
    db.transaction(() => {
      createSession({
        id: sessionId, app_token: body.appToken, table_id: body.tableId, table_name: body.tableName || '',
        form_name: body.formName.trim(), sign_mode: body.signMode, verify_identity: verified ? 1 : 0,
        fields_config: JSON.stringify(displayFields), signers: JSON.stringify(signers), record_ids: JSON.stringify(recordIds),
        access_token: null, phone_field: null, status_field: body.writebackConfig?.statusField || '签字状态',
        signature_field: body.writebackConfig?.signatureField || '签名图片', created_at: now.toISOString(), expires_at: expiresAt.toISOString(),
      });
      db.prepare('UPDATE sessions SET identity_mode=? WHERE id=?').run(body.identityMode || 'hybrid', sessionId);
      if (batchConfirm) db.prepare('UPDATE sessions SET content_record_ids=? WHERE id=?').run(JSON.stringify(contentRecordIds), sessionId);
      if (entryConfig) createEntryJob(sessionId, entryConfig, recordIds);
      for (const signer of signers) for (const recordId of rowMode ? [signer.recordId!] : recordIds) {
        createSignRecord({
        id: uuidv4(), session_id: sessionId, record_id: recordId, signer_id: signer.id, status: 'pending',
        signer_name: signer.name, signer_phone: signer.phone || null, signature_path: null, signed_at: null, created_at: now.toISOString(),
      });
      }
    })();
    const session = getSession(sessionId)!;
    const entryWriteback = entryConfig ? await writeSignEntries(session) : undefined;
    sendSuccess<CreateSessionResponse>(res, { sessionId, qrCodeUrl, shareUrl, managementToken: issueManagementToken(session), entryWriteback });
  } catch (err) { sendError(res, err instanceof Error ? err.message : '创建会话失败'); }
});

router.post('/:sessionId/sign-entries/retry', async (req, res) => {
  try {
    const row = activeSession(req.params.sessionId);
    if (!isSessionManager(req, row)) throw new Error('仅创建者可以重试写入签字入口');
    sendSuccess(res, await writeSignEntries(row));
  } catch (err) { sendError(res, err instanceof Error ? err.message : '签字入口写入失败'); }
});

/**
 * GET /:sessionId - 获取会话基本信息
 */
router.get('/:sessionId', (req: Request, res: Response) => {
  try {
    const { sessionId } = req.params;
    const row = getSession(sessionId);

    if (!row) {
      sendError(res, '会话不存在');
      return;
    }

    if (new Date(row.expires_at).getTime() <= Date.now()) throw new Error('会话已过期');
    const session = parseSessionRow(row);

    if (row.identity_mode === 'hybrid' && row.verify_identity) {
      const ids = getIdentitySignerIds(req, row);
      const records = ownRecords(row, ids);
      const own = session.signers.filter(s => ids.includes(s.id));
      sendSuccess(res, {
        sessionId, formName: row.form_name, tableName: row.table_name, signMode: row.sign_mode,
        verifyIdentity: true, smsRequired: smsRequired(), identityMode: 'hybrid', feishuLoginEnabled: feishuLoginEnabled(), identityVerified: ids.length > 0,
        fields: ids.length ? session.fields_config : [], recordIds: [...new Set(records.map(r => r.recordId))],
        signers: own.map(s => {
          const mine = records.filter(r => r.signerId === s.id);
          return { id: s.id, name: s.name, maskedPhone: maskPhone(s.phone || ''), isSigned: mine.length > 0 && mine.every(r => r.isSigned),
            canSign: mine.some(r => r.canSign), waitingFor: mine.find(r => r.waitingFor)?.waitingFor };
        }),
        allSigned: records.length > 0 && records.every(r => r.isSigned), createdAt: row.created_at, expiresAt: row.expires_at,
      });
      return;
    }

    sendSuccess(res, {
      sessionId: session.id,
      formName: session.form_name,
      tableName: session.table_name,
      signMode: session.sign_mode,
      verifyIdentity: session.verify_identity,
      smsRequired: !!row.verify_identity && smsRequired(),
      fields: session.fields_config,
      recordIds: session.record_ids,
      signers: session.signers.map(s => {
        const records = getSignRecordsBySigner(session.id, s.id);
        const previous = pendingPredecessor(session.sign_mode as SignMode, session.signers, getSignRecordsBySession(session.id), s.id);
        const isSigned = records.length > 0 && records.every(r => r.status === 'signed');
        return { id: s.id, name: s.name, maskedPhone: maskPhone(s.phone || ''), isSigned, canSign: !isSigned && !previous, waitingFor: previous?.name };
      }),
      createdAt: session.created_at,
      expiresAt: session.expires_at,
    });
  } catch (err) {
    sendError(res, err instanceof Error ? err.message : '获取会话失败');
  }
});

/**
 * POST /:sessionId/verify-phone - 完整手机号匹配
 *
 * 核对预留手机号；启用短信验证时必须同时验证一次性验证码
 *
 * 请求体: { signerId: string, phone: string }
 * 响应:   VerifyPhoneResponse
 */
router.post('/:sessionId/send-code', async (req, res) => {
  try {
    const row = activeSession(req.params.sessionId);
    if (!smsRequired()) throw new Error('短信验证未启用');
    if (!row.verify_identity) throw new Error('此确认单未预留手机号，请联系制表人重新生成');
    limit('sms:request:' + (req.ip || 'unknown'), 30, 300000);
    let matched: Signer[];
    if (row.identity_mode === 'hybrid') {
      matched = matchIdentity(row, req.body.phone, typeof req.body.name === 'string' ? req.body.name : undefined);
    } else {
      const signer = (JSON.parse(row.signers) as Signer[]).find(s => s.id === req.body.signerId);
      if (!signer || typeof req.body.phone !== 'string') throw new Error('手机号与预留信息不一致');
      matched = [signer];
    }
    await requestSmsCode(row, matched, req.body.phone, req.ip || 'unknown');
    sendSuccess(res, { retryAfter: SMS_RETRY_SECONDS, expiresIn: 300 });
  } catch (e) { sendError(res, e instanceof Error ? e.message : '短信发送失败'); }
});

router.post('/:sessionId/verify-phone', (req, res) => {
  try {
    checkRememberedOrigin(req);
    const row = getSession(req.params.sessionId);
    if (!row || new Date(row.expires_at).getTime() <= Date.now()) throw new Error('会话不存在或已过期');
    if (row.identity_mode === 'hybrid' && row.verify_identity) throw new Error('请使用完整手机号核对');
    const signers = JSON.parse(row.signers) as Signer[];
    const signer = row.verify_identity ? signers.find(s => s.id === req.body.signerId) : signers[0];
    if (!signer) throw new Error('请选择签字人');
    const previous = pendingPredecessor(row.sign_mode as SignMode, signers, getSignRecordsBySession(row.id), signer.id);
    if (previous) throw new Error(`请等待${previous.name}完成签字`);
    if (row.verify_identity && smsRequired()) consumeSmsCode(row, [signer], req.body.phone, req.body.code);
    const authToken = row.verify_identity ? authorizeSigner(row, signer, req.body.phone, req.ip || 'unknown', smsRequired()) : undefined;
    if (row.verify_identity) rememberTableIdentity(req, res, row, [signer.id], smsRequired() ? 'sms' : 'match');
    sendSuccess<VerifyPhoneResponse>(res, {
      verified: true, authToken, formName: row.form_name, signMode: row.sign_mode as SignMode,
      signer: { signerId: signer.id, name: signer.name, phone: signer.phone ? maskPhone(signer.phone) : '', records: getSignRecordsBySigner(row.id, signer.id).map(r => ({
        recordId: r.record_id, isSigned: r.status === 'signed', signedAt: r.signed_at || undefined,
      })) },
    });
  } catch (err) { sendError(res, err instanceof Error ? err.message : '验证失败'); }
});

/** The public scanner never receives a directory of names or phone numbers. */
router.post('/:sessionId/verify-identity', (req, res) => {
  try {
    checkRememberedOrigin(req);
    const row = activeSession(req.params.sessionId);
    if (!row.verify_identity || row.identity_mode !== 'hybrid') throw new Error('此确认单不支持该核对方式');
    limit(`identity:${row.id}:${req.ip}`, 30, 300000);
    const signers = matchIdentity(row, req.body.phone, typeof req.body.name === 'string' ? req.body.name : undefined);
    consumeSmsCode(row, signers, req.body.phone, req.body.code);
    const authToken = issueIdentityToken(row, signers.map(s => s.id), smsRequired() ? 'sms' : 'match');
    rememberTableIdentity(req, res, row, signers.map(s => s.id), smsRequired() ? 'sms' : 'match');
    sendSuccess(res, { authToken });
  } catch (e) { sendError(res, e instanceof Error ? e.message : '核对失败'); }
});

router.post('/:sessionId/resume-identity', (req, res) => {
  try {
    const row = activeSession(req.params.sessionId);
    limit(`remembered:${req.ip}`, 60, 300000);
    sendSuccess(res, resumeTableIdentity(req, row));
  } catch (e) { sendError(res, e instanceof Error ? e.message : '自动识别失败'); }
});
router.post('/:sessionId/forget-identity', (req, res) => {
  try {
    const row = activeSession(req.params.sessionId);
    forgetTableIdentity(req, res, row);
    sendSuccess(res, { forgotten: true });
  } catch (e) { sendError(res, e instanceof Error ? e.message : '切换签字人失败'); }
});

router.get('/:sessionId/me', (req, res) => {
  try {
    const row = activeSession(req.params.sessionId);
    if (row.identity_mode !== 'hybrid') {
      const signerId = typeof req.query.signerId === 'string' ? req.query.signerId : '';
      requireSigner(req, row, signerId);
      const signer = (JSON.parse(row.signers) as Signer[]).find(s => s.id === signerId);
      if (!signer) throw new Error('请选择签字人');
      sendSuccess(res, { signerId, name: signer.name, phone: maskPhone(signer.phone || ''), records: ownRecords(row, [signerId]) });
      return;
    }
    const ids = mySignerIds(req, row);
    const signer = (JSON.parse(row.signers) as Signer[]).find(s => s.id === ids[0])!;
    sendSuccess(res, { signerId: signer.id, name: signer.name, phone: maskPhone(signer.phone || ''), records: ownRecords(row, ids) });
  } catch (e) { sendError(res, e instanceof Error ? e.message : '获取本人记录失败'); }
});

router.get('/:sessionId/my-records', (req, res) => {
  try {
    const row = getSession(req.params.sessionId);
    if (!row || new Date(row.expires_at).getTime() <= Date.now()) throw new Error('会话不存在或已过期');
    if (row.identity_mode === 'hybrid' && row.verify_identity) {
      sendSuccess(res, ownRecords(row, mySignerIds(req, row)));
      return;
    }
    const signerId = String(req.query.signerId || '');
    requireSigner(req, row, signerId);
    sendSuccess(res, getSignRecordsBySigner(row.id, signerId).map(r => ({ recordId: r.record_id, isSigned: r.status === 'signed', signedAt: r.signed_at || undefined })));
  } catch (err) { sendError(res, err instanceof Error ? err.message : '获取记录失败'); }
});

/**
 * GET /:sessionId/records/:recordId - 获取记录签字页面数据
 *
 * 查询参数: ?signerId=xxx (会签模式下指定签字人)
 *
 * 返回 SessionDetail, 额外包含 signatureUrl 字段 (已签字时)
 */
// Attachment access has the same identity and record scope as the confirmation page.
router.get('/:sessionId/attachments/:recordId/:fieldId/:fileToken', async (req, res) => {
  try {
    const { sessionId, recordId, fieldId, fileToken } = req.params;
    const row = activeSession(sessionId);
    const signerId = typeof req.query.signerId === 'string' ? req.query.signerId : undefined;
    requireSigner(req, row, signerId);
    const records = getSignRecordsBySession(sessionId);
    const mine = records.filter(r => !signerId || r.signer_id === signerId);
    const contentIds = JSON.parse(row.content_record_ids || '[]') as string[];
    if (!mine.length || !(mine.some(r => r.record_id === recordId) || contentIds.includes(recordId))) throw new Error('记录不属于当前签字人');
    const field = (JSON.parse(row.fields_config) as FieldConfig[]).find(f => f.id === fieldId && f.selected && f.type === 17);
    if (!field) throw new Error('附件字段未显示');
    const token = await getTenantAccessToken();
    const data = await getRecord(token, row.app_token, row.table_id, recordId);
    const value = data[field.name] ?? data[field.id];
    const file = Array.isArray(value) ? value.find(v => v && typeof v === 'object' && v.file_token === fileToken) : undefined;
    if (!file) throw new Error('附件不存在');
    const bytes = await downloadRecordAttachment(token, row.table_id, recordId, fieldId, fileToken);
    // Only raster images render inline. Other attachments download rather than execute.
    const filename = typeof file.name === 'string' ? file.name : '附件';
    const extension = filename.split('.').pop()?.toLowerCase() || '';
    const mimeTypes: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif' };
    const contentType = mimeTypes[extension] || (/^image\/(png|jpeg|gif|webp|bmp|avif)$/.test(file.type || '') ? file.type : 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', contentType);
    if (contentType === 'application/octet-stream') res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.send(bytes);
  } catch { res.status(403).json({ code: 1, message: '附件暂时无法加载，请确认登录状态及表格权限', data: null }); }
});

router.get(
  '/:sessionId/records/:recordId',
  async (req: Request, res: Response) => {
    try {
      const { sessionId, recordId } = req.params;
      const signerId = req.query.signerId as string | undefined;
      const row = getSession(sessionId);

      if (!row) {
        sendError(res, '会话不存在');
        return;
      }

      // 检查会话是否过期
      if (new Date(row.expires_at) < new Date()) {
        sendError(res, '会话已过期');
        return;
      }

      // 验证 recordId 属于该会话
      const recordIds = JSON.parse(row.record_ids) as string[];
      if (!recordIds.includes(recordId)) {
        sendError(res, '记录不属于该会话');
        return;
      }

      const session = parseSessionRow(row);

      requireSigner(req, row, signerId);
      // 获取签字记录 (按 signerId 或取第一条)
      const signRecord = getSignRecord(sessionId, recordId, signerId);

      if (!signRecord) {
        sendError(res, '签字记录不存在');
        return;
      }

      // 标记为已查看
      markRecordViewed(sessionId, recordId, signerId);

      // 从飞书获取记录数据 (自动获取 token)
      let recordData: Record<string, unknown> = {};
      let batchRecords: SessionDetail['batchRecords'];
      try {
        const accessToken = await getTenantAccessToken();
        const rawData = await getRecord(
          accessToken,
          session.app_token,
          session.table_id,
          recordId
        );
        recordData = transformRecordData(rawData, session.fields_config);
        if (row.content_record_ids && req.query.progressOnly !== '1') {
          const ids = JSON.parse(row.content_record_ids) as string[];
          batchRecords = [];
          // Only authenticated signers can read the shared content; never expand
          // their signing/writeback record IDs to include other signers' rows.
          for (let i = 0; i < ids.length; i += 10) {
            batchRecords.push(...await Promise.all(ids.slice(i, i + 10).map(async id => ({
              recordId: id,
              recordData: transformRecordData(await getRecord(accessToken, session.app_token, session.table_id, id), session.fields_config),
            }))));
          }
        }
      } catch (err) {
        console.error('[获取飞书记录] 失败:', err);
        throw new Error('无法读取飞书记录，请联系管理员检查应用配置和表格权限');
      }

      // 当前签字人
      const currentSigner: Signer | undefined = signRecord.signer_name
        ? {
            id: signRecord.signer_id || recordId,
            name: signRecord.signer_name,
            maskedPhone: maskPhone(signRecord.signer_phone || ''),
          }
        : undefined;

      const isSigned = signRecord.status === 'signed';

      // 已签字时返回签名图片 URL
      const signatureUrl =
        isSigned && signRecord.signature_path
          ? makeSignatureUrl(row, signRecord.signature_path)
          : undefined;

      // 会签保持原记录可见范围；逐级签字另附前序已完成签名，
      // 仅在当前签字人通过 requireSigner 后返回姓名、图片及时间。
      let allSigners: SignerStatus[] | undefined;
      if (session.sign_mode !== 'single') {
        const allRecords = getSignRecordsByRecord(sessionId, recordId).filter(r => row.identity_mode !== 'hybrid' || !row.verify_identity || getIdentitySignerIds(req, row).includes(r.signer_id || ''));
        if (session.sign_mode === 'sequential') {
          const currentIndex = session.signers.findIndex(s => s.id === signRecord.signer_id);
          const predecessors = new Set(session.signers.slice(0, Math.max(0, currentIndex)).map(s => s.id));
          for (const previousRecord of getSignRecordsBySession(sessionId)) {
            if (predecessors.has(previousRecord.signer_id || '') && previousRecord.status === 'signed' && previousRecord.signature_path
                && !allRecords.some(r => r.signer_id === previousRecord.signer_id)) {
              allRecords.push(previousRecord);
            }
          }
        }
        allSigners = allRecords.sort((a,b) => session.signers.findIndex(s => s.id === a.signer_id) - session.signers.findIndex(s => s.id === b.signer_id)).map(r => ({
          signerId: r.signer_id || '',
          name: r.signer_name || '',
          isSigned: r.status === 'signed',
          signedAt: r.signed_at || undefined,
          signatureUrl: r.signature_path
            ? makeSignatureUrl(row, r.signature_path)
            : undefined,
        }));
      }

      const previous = pendingPredecessor(session.sign_mode as SignMode, session.signers, getSignRecordsBySession(sessionId), signRecord.signer_id || '');
      const detail: SessionDetail & { signatureUrl?: string } = {
        sessionId,
        formName: session.form_name,
        signMode: session.sign_mode as SignMode,
        verifyIdentity: session.verify_identity,
        fields: session.fields_config,
        recordData,
        ...(batchRecords ? { batchRecords } : {}),
        recordId,
        currentSigner,
        isSigned,
        signedAt: signRecord.signed_at || undefined,
        allSigners,
        signatureUrl,
        canSign: !isSigned && !previous,
        waitingFor: previous ? (row.identity_mode === 'hybrid' ? '前序签字人' : previous.name) : undefined,
      };

      sendSuccess(res, detail);
    } catch (err) {
      sendError(
        res,
        err instanceof Error ? err.message : '获取记录数据失败'
      );
    }
  }
);

/**
 * GET /:sessionId/status - 获取会话签字状态概览
 *
 * 返回 SessionStatus
 */
router.get('/:sessionId/status', (req: Request, res: Response) => {
  try {
    const { sessionId } = req.params;
    const row = getSession(sessionId);

    if (!row) {
      sendError(res, '会话不存在');
      return;
    }

    const session = parseSessionRow(row);
    const signRecords = getSignRecordsBySession(sessionId);
    if (row.identity_mode === 'hybrid' && row.verify_identity && !isSessionManager(req, row)) {
      const mine = ownRecords(row, mySignerIds(req, row));
      sendSuccess(res, { sessionId, totalRecords: mine.length, signedCount: mine.filter(r => r.isSigned).length,
        records: mine.map(r => ({ recordId: r.recordId, status: r.isSigned ? 'signed' : 'pending', signedAt: r.signedAt, canSign: r.canSign, waitingFor: r.waitingFor })) });
      return;
    }

    // 会签模式: 每条记录可能有多个签字人
    if (session.sign_mode !== 'single') {
      // 按 recordId 分组
      const recordMap = new Map<string, SignerStatus[]>();
      for (const r of signRecords) {
        if (!recordMap.has(r.record_id)) {
          recordMap.set(r.record_id, []);
        }
        recordMap.get(r.record_id)!.push({
          signerId: r.signer_id || '',
          name: r.signer_name || '',
          isSigned: r.status === 'signed',
          canSign: r.status !== 'signed' && !pendingPredecessor(session.sign_mode as SignMode, session.signers, signRecords, r.signer_id || ''),
          waitingFor: pendingPredecessor(session.sign_mode as SignMode, session.signers, signRecords, r.signer_id || '')?.name,
          signedAt: r.signed_at || undefined,
          signatureUrl: r.signature_path
            ? makeSignatureUrl(row, r.signature_path)
            : undefined,
        });
      }

      const records: RecordSignStatus[] = session.record_ids.map(recordId => {
        const signers = (recordMap.get(recordId) || []).sort((a,b) => session.signers.findIndex(s => s.id === a.signerId) - session.signers.findIndex(s => s.id === b.signerId));
        const allSigned = signers.length > 0 && signers.every(s => s.isSigned);
        const anySigned = signers.some(s => s.isSigned);
        return {
          recordId,
          status: allSigned ? 'signed' : anySigned ? 'viewed' : 'pending',
          signers,
        };
      });

      const status: SessionStatus = {
        sessionId,
        totalRecords: session.record_ids.length,
        signedCount: records.filter(r => r.status === 'signed').length,
        records,
      };

      sendSuccess(res, status);
      return;
    }

    // 单签模式
    const records: RecordSignStatus[] = signRecords.map((r) => ({
      recordId: r.record_id,
      status: r.status as 'pending' | 'viewed' | 'signed' | 'rejected',
      signedAt: r.signed_at || undefined,
      signerName: r.signer_name || undefined,
      signatureUrl: r.signature_path
        ? makeSignatureUrl(row, r.signature_path)
        : undefined,
    }));

    const status: SessionStatus = {
      sessionId,
      totalRecords: signRecords.length,
      signedCount: signRecords.filter((r) => r.status === 'signed').length,
      records,
    };

    sendSuccess(res, status);
  } catch (err) {
    sendError(res, err instanceof Error ? err.message : '获取状态失败');
  }
});

export default router;
