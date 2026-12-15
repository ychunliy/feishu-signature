import db, { type SessionRow } from '../db';
import type { CreateSessionRequest, EntryWritebackResult } from '../../../../shared/types';
import { createField, getFields, updateRecord, uploadMedia } from './bitable';
import { getTenantAccessToken } from './feishu-token';
import { generateQRCode } from './qrcode';
import { PUBLIC_URL } from './public-url';

interface EntryConfig {
  qrCodeField?: string;
  signLinkField?: string;
  linkType?: number;
}
interface EntryJob { config: string; qr_file_token: string | null; pending_records: string }

// Serialize field creation for a table, including requests from different signing modes.
const fieldPreparation = new Map<string, Promise<unknown>>();

/** Validate before creating a session: output columns must never overwrite identities or signatures. */
export async function validateEntryConfig(body: CreateSessionRequest, token: string): Promise<EntryConfig | undefined> {
  const input = body.writebackConfig;
  if (!input) return;
  if (input.autoCreateEntryFields !== undefined && typeof input.autoCreateEntryFields !== 'boolean') throw new Error('自动创建签字入口列配置无效');
  for (const value of [input.qrCodeField, input.signLinkField]) {
    if (value !== undefined && (typeof value !== 'string' || value.length > 200)) throw new Error('签字入口列配置无效');
  }
  const qrCodeField = input.autoCreateEntryFields ? '签字二维码' : input.qrCodeField || undefined;
  const signLinkField = input.autoCreateEntryFields ? '在线签字' : input.signLinkField || undefined;
  if (!qrCodeField && !signLinkField) return;
  const protectedFields = new Set([
    input.statusField || '签字状态', input.signatureField || '签名图片',
    body.rowSignerFields?.nameField, body.rowSignerFields?.phoneField,
    body.personField, body.phoneField,
    ...(body.signerFields || []).flatMap(pair => [pair.nameField, pair.phoneField]),
  ].filter(Boolean));
  if (qrCodeField && signLinkField && qrCodeField === signLinkField) throw new Error('二维码列和在线签字列不能使用同一列');
  if ([qrCodeField, signLinkField].some(name => name && protectedFields.has(name))) throw new Error('签字入口请使用独立列，不能与姓名、手机号、签字状态或签名图片列相同');
  const prepare = async (): Promise<EntryConfig> => {
    let fields = await getFields(token, body.appToken, body.tableId);
    // Check both existing columns before adding either, so a type conflict has no schema side effects.
    const qr = fields.find(f => f.field_name === qrCodeField);
    const link = fields.find(f => f.field_name === signLinkField);
    if (qrCodeField && ((qr && qr.type !== 17) || (!qr && !input.autoCreateEntryFields))) throw new Error('签字二维码列必须是附件字段，请修改同名列类型或手动选择其他附件列');
    if (signLinkField && ((link && ![1, 15].includes(link.type)) || (!link && !input.autoCreateEntryFields))) throw new Error('在线签字列必须是超链接或文本字段，请修改同名列类型或手动选择其他列');
    if (input.autoCreateEntryFields) {
      for (const [name, type] of [[qrCodeField!, 17], [signLinkField!, 15]] as const) {
        if (fields.some(f => f.field_name === name)) continue;
        try { await createField(token, body.appToken, body.tableId, name, type); }
        catch (err) {
          // A concurrent creator outside this process may have created the same column.
          fields = await getFields(token, body.appToken, body.tableId);
          const existing = fields.find(f => f.field_name === name);
          if (!existing || !(type === 17 ? existing.type === 17 : [1, 15].includes(existing.type))) throw err;
          continue;
        }
        fields = await getFields(token, body.appToken, body.tableId);
        const added = fields.find(f => f.field_name === name);
        if (!added || !(type === 17 ? added.type === 17 : [1, 15].includes(added.type))) throw new Error(`「${name}」列创建后尚不可用，请刷新表格后重试`);
      }
    }
    return { qrCodeField, signLinkField, linkType: fields.find(f => f.field_name === signLinkField)?.type };
  };
  if (!input.autoCreateEntryFields) return prepare();
  const key = JSON.stringify([body.appToken, body.tableId]);
  const previous = fieldPreparation.get(key);
  const pending = (previous || Promise.resolve()).catch(() => undefined).then(prepare);
  fieldPreparation.set(key, pending);
  try { return await pending; }
  finally { if (fieldPreparation.get(key) === pending) fieldPreparation.delete(key); }
}

export function createEntryJob(sessionId: string, config: EntryConfig, recordIds: string[]): void {
  db.prepare('INSERT INTO session_entry_writes(session_id,config,pending_records) VALUES(?,?,?)')
    .run(sessionId, JSON.stringify(config), JSON.stringify(recordIds));
}

const running = new Map<string, Promise<EntryWritebackResult>>();
export function writeSignEntries(row: SessionRow): Promise<EntryWritebackResult> {
  const previous = running.get(row.id);
  if (previous) return previous;
  const promise = performWrite(row).finally(() => running.delete(row.id));
  running.set(row.id, promise);
  return promise;
}

async function performWrite(row: SessionRow): Promise<EntryWritebackResult> {
  const job = db.prepare('SELECT * FROM session_entry_writes WHERE session_id=?').get(row.id) as EntryJob | undefined;
  if (!job) throw new Error('此确认单未配置表格签字入口');
  const config = JSON.parse(job.config) as EntryConfig;
  let pending = JSON.parse(job.pending_records) as string[];
  const total = (JSON.parse(row.record_ids) as string[]).length;
  const result = (): EntryWritebackResult => ({
    success: pending.length === 0, totalRecords: total, writtenRecords: total - pending.length, failedRecords: pending.length,
    message: pending.length
      ? `确认单已创建，签字入口已写入 ${total - pending.length}/${total} 行；请检查表格编辑权限和网络，再点击重试。`
      : `签字入口已写入 ${total} 行，可在表格中扫码或点击在线签字。`,
  });
  if (!pending.length) return result();
  try {
    const token = await getTenantAccessToken();
    const shareUrl = `${PUBLIC_URL}/h5/#/v/${row.id}`;
    let qrToken = job.qr_file_token;
    if (config.qrCodeField && !qrToken) {
      const image = await generateQRCode(shareUrl);
      qrToken = await uploadMedia(token, row.app_token, `sign-qr-${row.id}.png`, Buffer.from(image.split(',')[1], 'base64'));
      db.prepare('UPDATE session_entry_writes SET qr_file_token=? WHERE session_id=?').run(qrToken, row.id);
    }
    const fields: Record<string, unknown> = {};
    // Dedicated output columns contain the current session, rather than accumulating outdated QR codes.
    if (config.qrCodeField) fields[config.qrCodeField] = [{ file_token: qrToken }];
    if (config.signLinkField) fields[config.signLinkField] = config.linkType === 15 ? { text: '在线签字', link: shareUrl } : shareUrl;
    const targets = [...pending];
    for (let offset = 0; offset < targets.length; offset += 5) {
      await Promise.all(targets.slice(offset, offset + 5).map(async recordId => {
        try {
          await updateRecord(token, row.app_token, row.table_id, recordId, fields);
          pending = pending.filter(id => id !== recordId);
          db.prepare('UPDATE session_entry_writes SET pending_records=? WHERE session_id=?').run(JSON.stringify(pending), row.id);
        } catch { /* Keep only failed rows for an idempotent manager retry. */ }
      }));
    }
  } catch { /* The session and remaining rows survive a failed upload or token request. */ }
  return result();
}
