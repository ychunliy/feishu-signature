import { createHash, randomBytes } from 'crypto';
import type { Request } from 'express';
import db, { type SessionRow } from '../db';
import type { Signer } from '../../../../shared/types';
import { normalizePhone } from './workflow';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export function limit(scope: string, max: number, ttl: number): void {
  const now = Date.now();
  db.prepare('DELETE FROM auth_limits WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO auth_limits(scope,count,expires_at) VALUES(?,0,?) ON CONFLICT DO NOTHING').run(scope, now + ttl);
  const result = db.prepare('UPDATE auth_limits SET count = count + 1 WHERE scope = ? AND count < ?').run(scope, max);
  if (!result.changes) throw new Error('请求过于频繁，请稍后重试');
}

export function authorizeSigner(session: SessionRow, signer: Signer, phone: unknown, ip: string, smsVerified = false): string {
  limit(`verify:${session.id}:${ip}`, 30, 300000);
  limit(`signer:${session.id}:${signer.id}`, 10, 300000);
  const entered = typeof phone === 'string' ? normalizePhone(phone) : '';
  if (!/^1\d{10}$/.test(entered)) throw new Error('请输入完整的11位手机号');
  if (!signer.phone || entered !== normalizePhone(signer.phone)) throw new Error('手机号与所选签字人的预留号码不一致');
  if (process.env.SMS_VERIFICATION_ENABLED === 'true' && !smsVerified) throw new Error('请先完成短信验证码验证');
  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM signer_auth WHERE expires_at <= ?').run(Date.now());
  db.prepare('INSERT INTO signer_auth(token_hash,session_id,signer_id,expires_at,auth_method) VALUES(?,?,?,?,?)').run(hash(token), session.id, signer.id, Math.min(Date.now() + 1800000, Date.parse(session.expires_at)), smsVerified ? 'sms' : 'match');
  return token;
}

export function requireSigner(req: Request, session: SessionRow, signerId?: string): void {
  if (!session.verify_identity) {
    if (process.env.SMS_VERIFICATION_ENABLED === 'true') throw new Error('此确认单未预留手机号，请联系制表人重新生成');
    return;
  }
  if (session.identity_mode === 'hybrid') {
    if (!signerId || !getIdentitySignerIds(req, session).includes(signerId)) throw new Error('请先完成本人信息核对');
    return;
  }
  const token = req.headers.authorization?.replace(/^Bearer /, '') || req.body?.authToken;
  if (typeof token !== 'string' || !token || !signerId) throw new Error('请先完成签字人确认');
  const auth = db.prepare('SELECT * FROM signer_auth WHERE token_hash=? AND session_id=? AND signer_id=? AND expires_at>? AND (?=0 OR auth_method=\'sms\')').get(hash(token), session.id, signerId, Date.now(), process.env.SMS_VERIFICATION_ENABLED === 'true' ? 1 : 0);
  if (!auth) throw new Error('签字人确认已失效，请重新进入');
}

export function getIdentitySignerIds(req: Request, session: SessionRow): string[] {
  const token = req.headers.authorization?.replace(/^Bearer /, '');
  if (!token) return [];
  const auth = db.prepare("SELECT signer_ids FROM identity_auth WHERE token_hash=? AND session_id=? AND expires_at>? AND (?=0 OR auth_method IN ('sms','feishu'))")
    .get(hash(token), session.id, Date.now(), process.env.SMS_VERIFICATION_ENABLED === 'true' ? 1 : 0) as { signer_ids: string } | undefined;
  return auth ? JSON.parse(auth.signer_ids) : [];
}

export function issueIdentityToken(session: SessionRow, signerIds: string[], method: 'match' | 'sms' | 'feishu' = 'match'): string {
  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM identity_auth WHERE expires_at<=?').run(Date.now());
  db.prepare('INSERT INTO identity_auth(token_hash,session_id,signer_ids,expires_at,auth_method) VALUES(?,?,?,?,?)').run(hash(token), session.id, JSON.stringify(signerIds), Math.min(Date.now() + 1800000, Date.parse(session.expires_at)), method);
  return token;
}

export function matchIdentity(session: SessionRow, phone: unknown, name?: unknown): Signer[] {
  const entered = typeof phone === 'string' ? normalizePhone(phone) : '';
  const enteredName = typeof name === 'string' ? name.trim() : '';
  if (!/^1\d{10}$/.test(entered) || (name !== undefined && (!enteredName || enteredName.length > 100))) throw new Error('请输入本人姓名和完整11位手机号');
  const signers = JSON.parse(session.signers) as Signer[];
  const matches = signers.filter(s => s.phone && normalizePhone(s.phone) === entered && (name === undefined || s.name.trim() === enteredName));
  if (!matches.length) throw new Error('未匹配到本人签字记录，请核对预留信息或联系制表人');
  // One phone must not automatically unlock multiple differently named people.
  if (name === undefined && new Set(matches.map(s => s.name.trim())).size > 1) throw new Error('此手机号对应多个姓名，请改用姓名和手机号核对');
  return matches;
}

export function issueManagementToken(session: SessionRow): string {
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO session_managers VALUES(?,?,?)').run(hash(token), session.id, Date.parse(session.expires_at));
  return token;
}

export function isSessionManager(req: Request, session: SessionRow): boolean {
  const token = req.headers.authorization?.replace(/^Bearer /, '');
  return !!token && !!db.prepare('SELECT 1 FROM session_managers WHERE token_hash=? AND session_id=? AND expires_at>?').get(hash(token), session.id, Date.now());
}
