import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import db, { type SessionRow } from '../db';
import type { Signer } from '../../../../shared/types';
import { limit } from './auth';
import { normalizePhone } from './workflow';

const TTL = 300000;
export const SMS_RETRY_SECONDS = 60;
export function smsRequired(): boolean { return process.env.SMS_VERIFICATION_ENABLED === 'true'; }
function settings() {
  const key = process.env.ALIYUN_SMS_ACCESS_KEY_ID?.trim();
  const secret = process.env.ALIYUN_SMS_ACCESS_KEY_SECRET?.trim();
  const sign = process.env.ALIYUN_SMS_SIGN_NAME?.trim();
  const template = process.env.ALIYUN_SMS_TEMPLATE_CODE?.trim();
  const pepper = process.env.SMS_CODE_SECRET || '';
  if (!key || !secret || !sign || !template || pepper.length < 32) throw new Error('短信验证尚未配置完成，请联系管理员');
  return { key, secret, sign, template, pepper };
}
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
/** Alibaba Cloud RPC signature v1. No code/phone/credential is logged. */
export function buildSmsRequest(phone: string, code: string, nonce = randomBytes(24).toString('hex'), now = new Date()) {
  const cfg = settings();
  const values: Record<string, string> = {
    AccessKeyId: cfg.key, Action: 'SendSms', Format: 'JSON', Version: '2017-05-25',
    SignatureMethod: 'HMAC-SHA1', SignatureVersion: '1.0', SignatureNonce: nonce,
    Timestamp: now.toISOString().replace(/\.\d{3}Z$/, 'Z'), RegionId: 'cn-hangzhou',
    PhoneNumbers: phone, SignName: cfg.sign, TemplateCode: cfg.template, TemplateParam: JSON.stringify({ code }),
  };
  const canonical = Object.keys(values).sort().map(k => encode(k) + '=' + encode(values[k])).join('&');
  const signature = createHmac('sha1', cfg.secret + '&').update('POST&%2F&' + encode(canonical)).digest('base64');
  return new URLSearchParams({ ...values, Signature: signature }).toString();
}
async function sendSms(phone: string, code: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch('https://dysmsapi.aliyuncs.com/', { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: buildSmsRequest(phone, code), signal: AbortSignal.timeout(15000) });
    const data = await response.json() as { Code?: string };
    if (response.ok && data.Code === 'OK') return;
    // Keep operational diagnostics to the provider's symbolic error code only.
    console.error('[SMS] SendSms failed', typeof data.Code === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(data.Code) ? data.Code : 'provider_error');
  } catch { console.error('[SMS] SendSms failed: network_or_response_error'); }
  throw new Error('短信发送失败，请稍后重试或联系管理员');
}
function positiveLimit(name: string, fallback: number): number {
  const value = process.env[name];
  if (!value) return fallback;
  if (!/^[1-9]\d{0,5}$/.test(value)) throw new Error('短信发送限额配置无效，请联系管理员');
  return Number(value);
}
function context(session: SessionRow, signers: Signer[], phone: unknown) {
  const cfg = settings();
  const normalized = typeof phone === 'string' ? normalizePhone(phone) : '';
  if (!/^1\d{10}$/.test(normalized) || !signers.length || signers.some(s => !s.phone || normalizePhone(s.phone) !== normalized)) throw new Error('手机号与预留信息不一致');
  const keyed = (s: string) => createHmac('sha256', cfg.pepper).update(s).digest('hex');
  return { phone: normalized, keyed, key: keyed(JSON.stringify([session.id, signers.map(s => s.id).sort(), normalized])) };
}
interface Challenge { nonce: string; code_hash: string; expires_at: number; attempts: number; state: string }
export async function requestSmsCode(session: SessionRow, signers: Signer[], phone: unknown, ip: string): Promise<void> {
  if (!smsRequired()) throw new Error('短信验证未启用');
  const ctx = context(session, signers, phone);
  const now = Date.now();
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  const nonce = randomBytes(24).toString('hex');
  // Daily quotas reset at midnight in China. Reserve before calling the provider;
  // failed/timeout sends still consume quota because delivery may have occurred.
  const offset = 8 * 3600000;
  const day = Math.floor((now + offset) / 86400000);
  const untilMidnight = (day + 1) * 86400000 - offset - now;
  db.transaction(() => {
    db.prepare('DELETE FROM sms_challenges WHERE expires_at<=?').run(now);
    limit('sms:cooldown:' + ctx.keyed(ctx.phone), 1, SMS_RETRY_SECONDS * 1000);
    limit('sms:phone:' + day + ':' + ctx.keyed(ctx.phone), positiveLimit('SMS_PHONE_DAILY_LIMIT', 10), untilMidnight);
    limit('sms:ip:' + day + ':' + sha256(ip), positiveLimit('SMS_IP_DAILY_LIMIT', 50), untilMidnight);
    limit('sms:total:' + day, positiveLimit('SMS_DAILY_LIMIT', 100), untilMidnight);
    db.prepare('INSERT INTO sms_challenges(challenge_key,nonce,code_hash,expires_at,attempts,state) VALUES(?,?,?,?,0,?) ON CONFLICT(challenge_key) DO UPDATE SET nonce=excluded.nonce,code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0,state=excluded.state')
      .run(ctx.key, nonce, ctx.keyed(nonce + ':' + code), Math.min(now + TTL, Date.parse(session.expires_at)), 'sending');
  })();
  try {
    await sendSms(ctx.phone, code);
    db.prepare('UPDATE sms_challenges SET state=? WHERE challenge_key=? AND nonce=?').run('ready', ctx.key, nonce);
  } catch (e) {
    db.prepare('DELETE FROM sms_challenges WHERE challenge_key=? AND nonce=?').run(ctx.key, nonce);
    throw e;
  }
}
/** Single-use and bound to this session, normalized phone and matched signer IDs. */
export function consumeSmsCode(session: SessionRow, signers: Signer[], phone: unknown, code: unknown): void {
  if (!smsRequired()) return;
  const ctx = context(session, signers, phone);
  const row = db.prepare('SELECT * FROM sms_challenges WHERE challenge_key=?').get(ctx.key) as Challenge | undefined;
  if (!row || row.state !== 'ready' || row.expires_at <= Date.now() || row.attempts >= 5) throw new Error('验证码已失效，请重新获取');
  db.prepare('UPDATE sms_challenges SET attempts=attempts+1 WHERE challenge_key=?').run(ctx.key);
  const supplied = typeof code === 'string' && /^\d{6}$/.test(code) ? ctx.keyed(row.nonce + ':' + code) : '';
  if (!supplied || !timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(row.code_hash, 'hex'))) throw new Error('验证码错误，请重新输入');
  db.prepare('DELETE FROM sms_challenges WHERE challenge_key=?').run(ctx.key);
}
