import { createHash, randomBytes } from 'crypto';
import type { Request, Response } from 'express';
import db, { type SessionRow } from '../db';
import type { Signer } from '../../../../shared/types';
import { PUBLIC_URL } from './public-url';
import { normalizePhone } from './workflow';
import { authorizeSigner, issueIdentityToken } from './auth';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const lifetime = 30 * 24 * 60 * 60 * 1000;
const cookiePath = `${new URL(PUBLIC_URL).pathname.replace(/\/$/, '')}/api`;
function cookieName(row: SessionRow): string { return 'esign_table_' + hash(JSON.stringify([row.app_token, row.table_id])).slice(0, 24); }
function cookieToken(req: Request, row: SessionRow): string {
  return req.headers.cookie?.split(';').map(p => p.trim()).find(p => p.startsWith(cookieName(row) + '='))?.slice(cookieName(row).length + 1) || '';
}
function options() { return { httpOnly: true, secure: PUBLIC_URL.startsWith('https:'), sameSite: 'lax' as const, path: cookiePath }; }
export function checkRememberedOrigin(req: Request): void {
  if (req.headers.origin && req.headers.origin !== new URL(PUBLIC_URL).origin) throw new Error('请从签字页面操作');
}
export function forgetTableIdentity(req: Request, res: Response, row: SessionRow): void {
  checkRememberedOrigin(req);
  const token = cookieToken(req, row);
  if (token) db.prepare('DELETE FROM remembered_table_identities WHERE token_hash=? AND app_token=? AND table_id=?').run(hash(token), row.app_token, row.table_id);
  res.clearCookie(cookieName(row), options());
}
export function rememberTableIdentity(req: Request, res: Response, row: SessionRow, signerIds: string[], method: 'match' | 'sms' | 'feishu'): void {
  if (!row.verify_identity || !row.app_token || !row.table_id) return;
  checkRememberedOrigin(req);
  const signers = (JSON.parse(row.signers) as Signer[]).filter(s => signerIds.includes(s.id));
  const signer = signers[0];
  if (!signer?.phone || !/^1\d{10}$/.test(normalizePhone(signer.phone)) || !signers.length
      || signers.some(s => s.name.trim() !== signer.name.trim() || !s.phone || normalizePhone(s.phone) !== normalizePhone(signer.phone!))) return;
  forgetTableIdentity(req, res, row);
  db.prepare('DELETE FROM remembered_table_identities WHERE expires_at<=?').run(Date.now());
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO remembered_table_identities VALUES(?,?,?,?,?,?,?)').run(hash(token), row.app_token, row.table_id, normalizePhone(signer.phone), signer.name.trim(), method, Date.now() + lifetime);
  res.cookie(cookieName(row), token, { ...options(), maxAge: lifetime });
}
export function resumeTableIdentity(req: Request, row: SessionRow): { authToken: string; signerId: string } | null {
  checkRememberedOrigin(req);
  if (!row.verify_identity) return null;
  const token = cookieToken(req, row);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const saved = db.prepare('SELECT * FROM remembered_table_identities WHERE token_hash=? AND app_token=? AND table_id=? AND expires_at>?')
    .get(hash(token), row.app_token, row.table_id, Date.now()) as { phone: string; signer_name: string; auth_method: 'sms' | 'feishu' | 'match' } | undefined;
  if (!saved || (process.env.SMS_VERIFICATION_ENABLED === 'true' && saved.auth_method === 'match')
      || (row.identity_mode !== 'hybrid' && process.env.SMS_VERIFICATION_ENABLED === 'true' && saved.auth_method !== 'sms')) return null;
  // Re-resolve identities against this session. Never reuse old signer IDs or
  // grant another name that happens to share the remembered phone number.
  const signers = (JSON.parse(row.signers) as Signer[]).filter(s => s.phone && normalizePhone(s.phone) === saved.phone && s.name.trim() === saved.signer_name);
  if (!signers.length) return null;
  const authToken = row.identity_mode === 'hybrid'
    ? issueIdentityToken(row, signers.map(s => s.id), saved.auth_method)
    : authorizeSigner(row, signers[0], saved.phone, req.ip || 'unknown', saved.auth_method === 'sms');
  return { authToken, signerId: signers[0].id };
}
