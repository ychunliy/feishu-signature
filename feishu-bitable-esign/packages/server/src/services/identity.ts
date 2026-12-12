import type { Request } from 'express';
import { getSession, getSignRecordsBySession, getSignRecordsBySigner, type SessionRow } from '../db';
import type { Signer, SignMode, SignerRecordItem } from '../../../../shared/types';
import { getIdentitySignerIds } from './auth';
import { pendingPredecessor } from './workflow';

export function activeSession(id: string): SessionRow {
  const row = getSession(id);
  if (!row || Date.parse(row.expires_at) <= Date.now()) throw new Error('会话不存在或已过期');
  return row;
}

export function mySignerIds(req: Request, row: SessionRow): string[] {
  const ids = getIdentitySignerIds(req, row);
  if (!ids.length) throw new Error('请先完成本人信息核对，或重新登录');
  return ids;
}

export function ownRecords(row: SessionRow, signerIds: string[]): SignerRecordItem[] {
  const signers = JSON.parse(row.signers) as Signer[];
  const all = getSignRecordsBySession(row.id);
  return signerIds.flatMap(signerId => {
    const previous = pendingPredecessor(row.sign_mode as SignMode, signers, all, signerId);
    return getSignRecordsBySigner(row.id, signerId).map(r => ({
      signerId, recordId: r.record_id, isSigned: r.status === 'signed',
      signedAt: r.signed_at || undefined, canSign: r.status !== 'signed' && !previous,
      waitingFor: previous ? '前序签字人' : undefined,
    }));
  });
}

/** Avoid revealing another person's name even in a rejected submission. */
export function waitingMessage(row: SessionRow, name: string): string {
  return row.identity_mode === 'hybrid' ? '请等待前序签字完成，轮到您后将自动开放签名' : `请等待${name}完成签字`;
}
