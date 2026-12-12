import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import path from 'path';
import type { RequestHandler } from 'express';
import db, { type SessionRow } from '../db';
import { PUBLIC_URL } from './public-url';

const key = randomBytes(32);
function mac(file: string, expires: string): string {
  return createHmac('sha256', key).update(`${file}:${expires}`).digest('hex');
}
export function signatureUrl(row: SessionRow, filename: string): string {
  const file = path.basename(filename);
  const url = `${PUBLIC_URL}/uploads/${file}`;
  if (row.identity_mode !== 'hybrid' || !row.verify_identity) return url;
  const expires = String(Math.min(Date.now() + 600000, Date.parse(row.expires_at)));
  return `${url}?expires=${expires}&signature=${mac(file, expires)}`;
}

/** The legacy static file route must not bypass the scanner's record isolation. */
export const protectSignature: RequestHandler = (req, res, next) => {
  let file: string;
  try { file = path.basename(decodeURIComponent(req.path)); }
  catch { res.status(400).send('图片地址无效'); return; }
  const savedPath = path.resolve(process.cwd(), 'uploads', file);
  const privateFile = db.prepare(`SELECT 1 FROM sign_records r JOIN sessions s ON s.id=r.session_id
    WHERE r.signature_path=? COLLATE NOCASE AND s.identity_mode='hybrid' AND s.verify_identity=1 LIMIT 1`).get(savedPath);
  if (!privateFile) { next(); return; }
  const expires = typeof req.query.expires === 'string' ? req.query.expires : '';
  const signature = typeof req.query.signature === 'string' ? req.query.signature : '';
  const expected = mac(file, expires);
  if (!/^\d+$/.test(expires) || Number(expires) <= Date.now() || !/^[a-f0-9]{64}$/.test(signature)
      || !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) {
    res.status(403).send('请从本人签字页面查看回执'); return;
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
};
