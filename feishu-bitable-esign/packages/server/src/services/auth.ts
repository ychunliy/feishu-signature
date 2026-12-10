import { createHash, randomBytes } from 'crypto';
import type { Request } from 'express';
import db, { type SessionRow } from '../db';
import type { Signer } from '../../../../shared/types';
import { normalizePhone } from './workflow';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function limit(scope: string, max: number, ttl: number): void {
  const now = Date.now();
  db.prepare('DELETE FROM auth_limits WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO auth_limits(scope,count,expires_at) VALUES(?,0,?) ON CONFLICT DO NOTHING').run(scope, now + ttl);
  const result = db.prepare('UPDATE auth_limits SET count = count + 1 WHERE scope = ? AND count < ?').run(scope, max);
  if (!result.changes) throw new Error('请求过于频繁，请稍后重试');
}

export function authorizeSigner(session: SessionRow, signer: Signer, phone: unknown, ip: string): string {
  limit(`verify:${session.id}:${ip}`, 30, 300000);
  limit(`signer:${session.id}:${signer.id}`, 10, 300000);
  const entered = typeof phone === 'string' ? normalizePhone(phone) : '';
  if (!/^1\d{10}$/.test(entered)) throw new Error('请输入完整的11位手机号');
  if (!signer.phone || entered !== normalizePhone(signer.phone)) throw new Error('手机号与所选签字人的预留号码不一致');
  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM signer_auth WHERE expires_at <= ?').run(Date.now());
  db.prepare('INSERT INTO signer_auth VALUES(?,?,?,?)').run(hash(token), session.id, signer.id, Math.min(Date.now() + 1800000, Date.parse(session.expires_at)));
  return token;
}

export function requireSigner(req: Request, session: SessionRow, signerId?: string): void {
  if (!session.verify_identity) return;
  const token = req.headers.authorization?.replace(/^Bearer /, '') || req.body?.authToken;
  if (typeof token !== 'string' || !token || !signerId) throw new Error('请先完成签字人确认');
  const auth = db.prepare('SELECT * FROM signer_auth WHERE token_hash=? AND session_id=? AND signer_id=? AND expires_at>?').get(hash(token), session.id, signerId, Date.now());
  if (!auth) throw new Error('签字人确认已失效，请重新进入');
}
