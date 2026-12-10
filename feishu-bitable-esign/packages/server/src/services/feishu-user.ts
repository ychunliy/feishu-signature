import { getTenantAccessToken } from './feishu-token';
import { normalizePhone } from './workflow';

export async function getFeishuUser(userId: string): Promise<{ name: string; phone: string }> {
  if (!/^[\w-]+$/.test(userId)) throw new Error('飞书用户标识无效');
  const token = await getTenantAccessToken();
  const type = userId.startsWith('ou_') ? 'open_id' : 'user_id';
  const res = await fetch(`https://open.feishu.cn/open-apis/contact/v3/users/${encodeURIComponent(userId)}?user_id_type=${type}`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
  });
  const json = await res.json() as { code: number; msg: string; data?: { user?: { name: string; mobile?: string } } };
  if (!res.ok || json.code !== 0 || !json.data?.user) throw new Error('无法读取飞书用户，请检查通讯录权限及应用可见范围');
  const phone = normalizePhone(json.data.user.mobile || '');
  if (!/^1\d{10}$/.test(phone)) throw new Error('无法读取该用户的飞书手机号，请检查手机号读取权限及号码配置');
  return { name: json.data.user.name, phone };
}
