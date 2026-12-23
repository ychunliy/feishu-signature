import { Router } from 'express';
import { createHash, randomBytes } from 'crypto';
import db from '../db';
import { activeSession } from '../services/identity';
import { issueIdentityToken, limit, matchIdentity } from '../services/auth';
import { normalizePhone } from '../services/workflow';
import { PUBLIC_URL } from '../services/public-url';
import { rememberTableIdentity, checkRememberedOrigin } from '../services/remembered-identity';

const router = Router();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const cookieName = 'esign_feishu_login';
const cookiePath = `${new URL(PUBLIC_URL).pathname.replace(/\/$/, '')}/api/auth/feishu`;
const callbackUrl = `${PUBLIC_URL}/api/auth/feishu/callback`;
export function feishuLoginEnabled(): boolean {
  return process.env.FEISHU_OAUTH_ENABLED === 'true' && !!process.env.FEISHU_APP_ID && !!process.env.FEISHU_APP_SECRET;
}
function browserCookie(cookie?: string): string {
  return cookie?.split(';').map(p => p.trim()).find(p => p.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) || '';
}
function setBrowserCookie(res: import('express').Response, value: string): void {
  res.cookie(cookieName, value, { httpOnly: true, secure: PUBLIC_URL.startsWith('https:'), sameSite: 'lax', path: cookiePath, maxAge: 600000 });
}
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer'); next(); });

router.get('/start/:sessionId', (req, res) => {
  try {
    const row = activeSession(req.params.sessionId);
    if (row.identity_mode !== 'hybrid' || !row.verify_identity || !feishuLoginEnabled()) throw new Error('飞书登录暂未配置，请返回使用姓名和手机号核对');
    limit(`feishu-login:${row.id}:${req.ip}`, 30, 300000);
    const state = randomBytes(32).toString('hex');
    const browser = randomBytes(32).toString('hex');
    db.prepare('DELETE FROM feishu_login_states WHERE expires_at<=?').run(Date.now());
    db.prepare('INSERT INTO feishu_login_states VALUES(?,?,?,?,?)').run(hash(state), row.id, hash(browser), callbackUrl, Date.now() + 600000);
    setBrowserCookie(res, browser);
    const url = new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize');
    url.search = new URLSearchParams({ client_id: process.env.FEISHU_APP_ID!, response_type: 'code', redirect_uri: callbackUrl, state, scope: 'contact:user.phone:readonly' }).toString();
    res.redirect(url.href);
  } catch (e) { res.status(400).send(e instanceof Error ? e.message : '无法发起飞书登录'); }
});

router.get('/callback', async (req, res) => {
  let sessionId = '';
  try {
    if (!feishuLoginEnabled()) throw new Error('飞书登录未启用');
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const browser = browserCookie(req.headers.cookie);
    const saved = db.prepare('SELECT * FROM feishu_login_states WHERE state_hash=? AND expires_at>?').get(hash(state), Date.now()) as { session_id: string; browser_hash: string; redirect_uri: string } | undefined;
    if (!state || !browser || !saved || saved.browser_hash !== hash(browser)) throw new Error('登录校验已失效，请重新扫码');
    db.prepare('DELETE FROM feishu_login_states WHERE state_hash=?').run(hash(state));
    sessionId = saved.session_id;
    const row = activeSession(sessionId);
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (!code || req.query.error) throw new Error('未完成飞书授权，可使用姓名和手机号核对');
    const response = await fetch('https://accounts.feishu.cn/oauth/v3/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: process.env.FEISHU_APP_ID!, client_secret: process.env.FEISHU_APP_SECRET!, code, redirect_uri: saved.redirect_uri }).toString(),
    });
    const token = await response.json() as { code?: number; access_token?: string };
    if (!response.ok || (token.code !== undefined && token.code !== 0) || !token.access_token) throw new Error('飞书登录失败，请重试或使用姓名和手机号核对');
    const userResponse = await fetch('https://open.feishu.cn/open-apis/authen/v1/user_info', {
      headers: { Authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(15000),
    });
    const user = await userResponse.json() as { code: number; data?: { mobile?: string } };
    if (!userResponse.ok || user.code !== 0 || !user.data?.mobile || !/^1\d{10}$/.test(normalizePhone(user.data.mobile))) throw new Error('无法读取飞书手机号，请使用姓名和手机号核对');
    const matched = matchIdentity(row, user.data.mobile);
    const ticket = randomBytes(32).toString('hex');
    db.prepare('DELETE FROM feishu_login_results WHERE expires_at<=?').run(Date.now());
    db.prepare('INSERT INTO feishu_login_results VALUES(?,?,?,?,?)').run(hash(ticket), row.id, hash(browser), JSON.stringify(matched.map(s => s.id)), Date.now() + 60000);
    // Only a short-lived, single-use and browser-bound ticket enters the fragment.
    res.redirect(`${PUBLIC_URL}/h5/#/v/${sessionId}?loginCode=${ticket}`);
  } catch (e) {
    const message = e instanceof Error ? e.message : '飞书登录失败，请使用姓名和手机号核对';
    if (sessionId) res.redirect(`${PUBLIC_URL}/h5/#/v/${sessionId}?loginError=${encodeURIComponent(message)}`);
    else res.status(400).send(message);
  }
});

router.post('/exchange', (req, res) => {
  try {
    checkRememberedOrigin(req);
    const row = activeSession(String(req.body.sessionId || ''));
    const browser = browserCookie(req.headers.cookie);
    const code = typeof req.body.code === 'string' ? req.body.code : '';
    const saved = db.prepare('SELECT * FROM feishu_login_results WHERE code_hash=? AND session_id=? AND expires_at>?').get(hash(code), row.id, Date.now()) as { browser_hash: string; signer_ids: string } | undefined;
    if (!feishuLoginEnabled() || !browser || !saved || saved.browser_hash !== hash(browser)) throw new Error('飞书登录已失效，请重新登录或使用姓名和手机号核对');
    db.prepare('DELETE FROM feishu_login_results WHERE code_hash=?').run(hash(code));
    const authToken = issueIdentityToken(row, JSON.parse(saved.signer_ids), 'feishu');
    rememberTableIdentity(req, res, row, JSON.parse(saved.signer_ids), 'feishu');
    res.clearCookie(cookieName, { path: cookiePath });
    res.json({ code: 0, message: 'success', data: { authToken } });
  } catch (e) { res.json({ code: 1, message: e instanceof Error ? e.message : '登录失败', data: null }); }
});

export default router;
