import type { Signer, SignMode } from '../../../../shared/types';
import type { SignRecordRow } from '../db';

export function sortSigners(signers: Signer[]): Signer[] {
  const collator = new Intl.Collator('zh-Hans-CN-u-co-pinyin', { sensitivity: 'base' });
  return [...signers].sort((a, b) => collator.compare(a.name.trim(), b.name.trim()) || a.id.localeCompare(b.id));
}

export function pendingPredecessor(mode: SignMode, signers: Signer[], records: SignRecordRow[], signerId: string): Signer | undefined {
  if (mode !== 'sequential') return undefined;
  const index = signers.findIndex(s => s.id === signerId);
  if (index < 0) throw new Error('签字人不属于此确认单');
  return signers.slice(0, index).find(s => records.some(r => r.signer_id === s.id && r.status !== 'signed'));
}

export function normalizePhone(value: string): string {
  return value.replace(/[\s()-]/g, '').replace(/^\+?86(?=1\d{10}$)/, '');
}

export function maskPhone(phone: string): string {
  return phone.length >= 7 ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : '未获取';
}
