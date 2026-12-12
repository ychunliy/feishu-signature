/**
 * 签名提交路由
 * 挂载于 /api/sign
 *
 * 端点:
 *   POST /:sessionId/sign - 提交签名
 */
import { Router, type Request, type Response } from 'express';
import path from 'path';
import { randomUUID } from 'crypto';
import db from '../db';
import { requireSigner, getIdentitySignerIds } from '../services/auth';
import { pendingPredecessor } from '../services/workflow';
import { waitingMessage } from '../services/identity';
import { signatureUrl } from '../services/signature-url';
import type { Signer, SignMode } from '../../../../shared/types';
import fs from 'fs';
import {
  getSession,
  getSignRecordsBySession,
  getSignRecord,
  getSignRecordsBySigner,
  getSignRecordsByRecord,
  updateSignRecordStatus,
} from '../db';
import { uploadFile, updateRecord, getFields } from '../services/bitable';
import { getTenantAccessToken } from '../services/feishu-token';
import type {
  SubmitSignatureRequest,
  SubmitSignatureResponse,
  ApiResponse,
} from '../../../../shared/types';

const recordLocks = new Map<string, Promise<void>>();
async function withRecordLock(key: string, work: () => Promise<void>): Promise<void> {
  const previous = recordLocks.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(work);
  recordLocks.set(key, current);
  try { await current; } finally { if (recordLocks.get(key) === current) recordLocks.delete(key); }
}
const router = Router();
const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');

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

// ==================== 路由 ====================

/**
 * POST /:sessionId/sign - 提交签名
 *
 * 请求体: SubmitSignatureRequest
 * 响应:   SubmitSignatureResponse
 *
 * 流程:
 *   1. 验证 recordId 属于该会话
 *   2. 如果 verifyIdentity=true, 验证手机号核对后绑定到会话和签字人的授权凭证
 *   3. 保存签名图片 base64 到文件
 *   4. 通过 bitable service 回写: 签字状态 + 签名图片附件
 *   5. 更新 sign_records 状态为 signed
 *   6. 返回 success + receiptUrl + hasMoreRecords
 */
router.post('/:sessionId/sign', async (req: Request, res: Response) => {
  try {
    const { sessionId } = req.params;
    const body = req.body as SubmitSignatureRequest;

    // 参数校验
    if (!body.recordId) {
      sendError(res, '缺少 recordId');
      return;
    }
    if (!body.signatureData) {
      sendError(res, '缺少签名数据');
      return;
    }
    if (!body.signerName) {
      sendError(res, '缺少签字人姓名');
      return;
    }

    // 获取会话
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

    requireSigner(req, row, body.signerId);
    // 验证 recordId 属于该会话
    const recordIds = JSON.parse(row.record_ids) as string[];
    if (!recordIds.includes(body.recordId)) {
      sendError(res, '记录不属于该会话');
      return;
    }

    // 获取签字记录 (按 signerId 或取第一条)
    const signRecord = getSignRecord(
      sessionId,
      body.recordId,
      body.signerId
    );

    if (!signRecord) {
      sendError(res, '签字记录不存在');
      return;
    }

    // 检查是否已签字
    if (signRecord.status === 'signed') {
      sendError(res, '该记录已签字, 请勿重复提交');
      return;
    }

    const previous = pendingPredecessor(row.sign_mode as SignMode, JSON.parse(row.signers) as Signer[], getSignRecordsBySession(sessionId), signRecord.signer_id || '');
    if (previous) throw new Error(waitingMessage(row, previous.name));
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(body.signatureData)) throw new Error('签名必须为PNG图片');
    const image = Buffer.from(body.signatureData.split(',')[1], 'base64');
    if (image.length > 2 * 1024 * 1024 || image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('签名图片无效或超过2MB');

    // 确保上传目录存在
    if (!fs.existsSync(UPLOADS_DIR)) {
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    }

    // 保存签名图片 (base64 -> PNG 文件)
    const fileName = `${randomUUID()}.png`;
    const filePath = path.join(UPLOADS_DIR, fileName);
    const signedAt = new Date().toISOString();
    db.transaction(() => {
      const latest = getSignRecord(sessionId, body.recordId, body.signerId);
      if (!latest || latest.status === 'signed') throw new Error('该记录已签字，请勿重复提交');
      const waiting = pendingPredecessor(row.sign_mode as SignMode, JSON.parse(row.signers) as Signer[], getSignRecordsBySession(sessionId), latest.signer_id || '');
      if (waiting) throw new Error(waitingMessage(row, waiting.name));
      fs.writeFileSync(filePath, image);
      updateSignRecordStatus(signRecord.id, 'signed', filePath, signedAt);
    })();

    // 回写到飞书 Bitable (自动获取 token)
    const statusField = row.status_field || '签字状态';
    const signatureField = row.signature_field || '签名图片';

    let writebackSuccess = false;
    await withRecordLock(`${row.app_token}:${row.table_id}:${body.recordId}`, async () => {
    try {
      const accessToken = await getTenantAccessToken();

      // Step 1: 上传签名图片附件
      await uploadFile(
        accessToken,
        row.app_token,
        row.table_id,
        body.recordId,
        signatureField,
        filePath
      );

      // Step 2: 更新签字状态字段
      let statusValue: unknown = '已签';
      const rowSigner = (JSON.parse(row.signers) as Signer[]).find(s => s.id === signRecord.signer_id);
      if (row.sign_mode !== 'single' && !rowSigner?.recordId) {
        // 会签模式: 检查该记录的所有签字人状态
        const recordSigners = getSignRecordsByRecord(sessionId, body.recordId);
        const allSigned = recordSigners.length > 0 && recordSigners.every(r => r.status === 'signed');
        const anySigned = recordSigners.some(r => r.status === 'signed');

        if (allSigned) {
          statusValue = '全部已签';
        } else if (anySigned) {
          statusValue = '部分已签';
        } else {
          statusValue = '未签';
        }
      }

      // 获取字段类型, 根据类型适配值
      // type 7 = 复选框(需要 boolean), type 1 = 文本, type 3 = 单选
      try {
        const fields = await getFields(accessToken, row.app_token, row.table_id);
        const statusFieldMeta = fields.find(f => f.field_name === statusField);
        if (statusFieldMeta && statusFieldMeta.type === 7) {
          // 复选框字段: "已签"/"全部已签" -> true, 其他 -> false
          statusValue = statusValue === '已签' || statusValue === '全部已签';
        }
      } catch (err) {
        console.error('[回写飞书] 获取字段类型失败, 使用默认字符串:', err);
      }

      await updateRecord(
        accessToken,
        row.app_token,
        row.table_id,
        body.recordId,
        { [statusField]: statusValue }
      );

      writebackSuccess = true;
      console.log(
        `[回写飞书] 成功: session=${sessionId} record=${body.recordId} status=${statusValue}`
      );
    } catch (err) {
      // 回写失败不阻断流程, 签名已本地保存
      console.error('[回写飞书] 失败:', err);
    }

    });

    // 检查是否还有未签的记录
    let hasMoreRecords = false;
    if (body.signerId) {
      const signerRecords = getSignRecordsBySigner(sessionId, body.signerId);
      hasMoreRecords = signerRecords.some(
        r => r.record_id !== body.recordId && r.status !== 'signed'
      );
    }
    if (row.identity_mode === 'hybrid' && row.verify_identity) {
      const ids = getIdentitySignerIds(req, row);
      hasMoreRecords = getSignRecordsBySession(sessionId).some(r => ids.includes(r.signer_id || '') && r.status !== 'signed');
    }

    // 构建回执 URL
    const receiptUrl = signatureUrl(row, fileName);

    const response: SubmitSignatureResponse = {
      success: true,
      message: writebackSuccess ? '签字成功，已同步回飞书表格' : '签名已保存，飞书回写失败，请联系管理员',
      writebackSuccess,
      receiptUrl,
      hasMoreRecords,
    };

    sendSuccess(res, response);
  } catch (err) {
    console.error('[提交签名] 失败:', err);
    sendError(res, err instanceof Error ? err.message : '提交签名失败');
  }
});

export default router;
