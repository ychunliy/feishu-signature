import { createHmac, randomBytes } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import type { Signer, SignerFieldPair } from '../../../../shared/types';
import { getRecord, getFields } from './bitable';
import { getTenantAccessToken } from './feishu-token';
import { getFeishuUser } from './feishu-user';
import { normalizePhone, sortSigners } from './workflow';

// Opaque IDs prevent the public signer list from exposing a guessable phone hash.
const participantKey = randomBytes(32);

function cellText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value) && value.every(item => item && typeof item.text === 'string')) {
    return value.map(item => item.text).join('').trim();
  }
  throw new Error('文本或单选姓名、手机号的单元格格式无效，每个单元格只填写一人或一个号码');
}

function nameCell(value: unknown, fieldType: number, location: string): string {
  if (fieldType !== 11) return cellText(value);
  if (value == null || (Array.isArray(value) && value.length === 0)) return '';
  if (!Array.isArray(value)) throw new Error(`${location}的人员数据无效，请重新选择该人员后读取`);
  if (value.length !== 1) throw new Error(`${location}只能选择一位人员，请将多位签字人拆到不同行`);
  const person = value[0];
  if (!person || typeof person !== 'object' || typeof person.name !== 'string' || !person.name.trim()) {
    throw new Error(`${location}未读取到人员姓名，请检查该人员后重新读取`);
  }
  return person.name.trim();
}

/** 发起人手动配置的预留名单，仅保存服务器生成的身份标识。 */
export function resolveManualParticipants(input: unknown, single: boolean, verified: boolean): Signer[] {
  if (!Array.isArray(input) || !input.length || input.length > 50) throw new Error('请配置1至50位签字人');
  if (single && input.length !== 1) throw new Error('单人签字只能配置一位签字人');
  const seen = new Set<string>();
  const signers = input.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error('签字人配置无效');
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if ((verified && !name) || name.length > 100) throw new Error('第' + (index + 1) + '位签字人请填写姓名（最多100字）');
    const phone = verified && typeof item.phone === 'string' ? normalizePhone(item.phone) : '';
    if (verified && !/^1\d{10}$/.test(phone)) throw new Error('第' + (index + 1) + '位签字人请填写完整11位手机号');
    const key = JSON.stringify([name, phone]);
    if (seen.has(key)) throw new Error('请勿重复添加同一位签字人');
    seen.add(key);
    return { id: uuidv4(), name: name || '签字人', ...(verified ? { phone } : {}) };
  });
  return sortSigners(signers);
}

/** 每行独立签字，由服务器核实身份及记录归属。 */
export async function resolveRowParticipants(appToken: string, tableId: string, recordIds: string[], pair: SignerFieldPair, preserveRowOrder = false, skipIncomplete = false): Promise<Signer[]> {
  if (!appToken || !tableId || !Array.isArray(recordIds) || !recordIds.length || recordIds.length > 1000 || recordIds.some(id => typeof id !== 'string' || !id)) throw new Error('逐行会签支持1至1000条记录');
  if (!pair || typeof pair.nameField !== 'string' || typeof pair.phoneField !== 'string' || pair.nameField === pair.phoneField) throw new Error('请选择独立的姓名列和手机号列');
  const token = await getTenantAccessToken();
  const fields = await getFields(token, appToken, tableId);
  const nameField = fields.find(f => f.field_name === pair.nameField && [1,3,11].includes(f.type));
  if (!nameField) throw new Error('姓名列必须是文本、单选或人员字段');
  if (!fields.some(f => f.field_name === pair.phoneField && [1,13].includes(f.type))) throw new Error('手机号列必须是文本或电话号码字段');
  const ids = [...new Set(recordIds)];
  const signers: Signer[] = [];
  for (let offset = 0; offset < ids.length; offset += 10) {
    const batch = await Promise.all(ids.slice(offset, offset + 10).map(async (recordId, index) => {
      const data = await getRecord(token, appToken, tableId, recordId);
      const phone = normalizePhone(cellText(data[pair.phoneField]));
      // Batch content may include business names without a signing phone number.
      // Only complete identities enter the roster; skipped rows remain shared content.
      if (skipIncomplete && !phone) return null;
      const name = nameCell(data[pair.nameField], nameField.type, `第${offset + index + 1}行「${pair.nameField}」`);
      if (skipIncomplete && !name) return null;
      if (!name || name.length > 100 || !/^1\d{10}$/.test(phone)) throw new Error(`第${offset + index + 1}行请填写姓名和完整11位手机号，修正后重新读取`);
      const id = 'row_' + createHmac('sha256', participantKey).update(JSON.stringify([appToken, tableId, recordId, name, phone])).digest('hex').slice(0, 24);
      return { id, name, phone, recordId };
    }));
    signers.push(...batch.filter((s): s is NonNullable<typeof s> => s !== null));
  }
  // Promise.all preserves the supplied view order, even when reads finish out of order.
  if (!signers.length) throw new Error('请至少在一行填写签字人员和完整11位手机号');
  return preserveRowOrder ? signers : sortSigners(signers);
}

/** 兼容旧版同一行多组字段的确认单。 */
export async function resolveTableParticipants(appToken: string, tableId: string, recordIds: string[], pairs: SignerFieldPair[]): Promise<Signer[]> {
  if (!appToken || !tableId || !Array.isArray(recordIds) || !recordIds.length || recordIds.length > 100 || recordIds.some(id => typeof id !== 'string' || !id)) throw new Error('请选择待确认记录');
  if (!Array.isArray(pairs) || !pairs.length || pairs.length > 50 || pairs.some(pair => !pair || typeof pair.nameField !== 'string' || !pair.nameField || typeof pair.phoneField !== 'string' || !pair.phoneField)) throw new Error('请选择每位签字人的姓名字段和手机号字段');
  if (new Set(pairs.map(pair => pair.phoneField)).size !== pairs.length) throw new Error('每组签字人请使用独立的手机号字段');
  const token = await getTenantAccessToken();
  const fields = await getFields(token, appToken, tableId);
  for (const pair of pairs) {
    if (pair.nameField === pair.phoneField) throw new Error('姓名和手机号不能选择同一字段');
    if (!fields.some(field => field.field_name === pair.nameField && [1, 3, 11].includes(field.type))) throw new Error(`「${pair.nameField}」必须是文本、单选或人员字段`);
    if (!fields.some(field => field.field_name === pair.phoneField && [1, 13].includes(field.type))) throw new Error(`「${pair.phoneField}」必须是文本或电话号码字段`);
  }
  const signers = new Map<string, Signer>();
  for (const recordId of recordIds) {
    const data = await getRecord(token, appToken, tableId, recordId);
    for (const pair of pairs) {
      const name = nameCell(data[pair.nameField], fields.find(field => field.field_name === pair.nameField)!.type, `「${pair.nameField}」`);
      const phone = normalizePhone(cellText(data[pair.phoneField]));
      if (!name && !phone) continue;
      if (!name || !phone) throw new Error(`「${pair.nameField}」与「${pair.phoneField}」必须同时填写，或同时留空`);
      if (!/^1\d{10}$/.test(phone)) throw new Error(`「${pair.phoneField}」请填写完整的11位手机号，每格只填一个号码`);
      const id = 'table_' + createHmac('sha256', participantKey).update(JSON.stringify([appToken, tableId, name, phone])).digest('hex').slice(0, 24);
      signers.set(id, { id, name, phone });
    }
  }
  if (!signers.size) throw new Error('所选记录尚未填写签字人姓名和预留手机号');
  if (signers.size > 50) throw new Error('每份确认单最多支持50位签字人');
  return sortSigners([...signers.values()]);
}

export async function resolveParticipants(appToken: string, tableId: string, recordIds: string[], personField: string): Promise<Signer[]> {
  if (!appToken || !tableId || !personField || !Array.isArray(recordIds) || !recordIds.length || recordIds.length > 100 || recordIds.some(id => typeof id !== 'string' || !id)) throw new Error('请选择记录及飞书人员字段');
  const token = await getTenantAccessToken();
  const fields = await getFields(token, appToken, tableId);
  const field = fields.find(f => f.field_name === personField && f.type === 11);
  if (!field) throw new Error('签字人来源必须是飞书人员类型字段');
  const ids = new Set<string>();
  for (const recordId of recordIds) {
    const data = await getRecord(token, appToken, tableId, recordId);
    const people = data[personField];
    if (Array.isArray(people)) for (const person of people) {
      if (person && typeof person === 'object' && typeof person.id === 'string') ids.add(person.id);
    }
  }
  if (!ids.size) throw new Error('所选记录的人员字段为空，请先在飞书表格中选择签字人');
  if (ids.size > 50) throw new Error('每份确认单最多支持50位签字人');
  const signers: Signer[] = [];
  for (const id of ids) {
    const user = await getFeishuUser(id);
    signers.push({ id, userId: id, name: user.name, phone: user.phone });
  }
  return sortSigners(signers);
}
