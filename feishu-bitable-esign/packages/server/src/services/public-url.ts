/** All shared links must retain the site's deployment prefix, such as /esign. */
export function normalizePublicUrl(value: string, production = false): string {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('BASE_URL 必须是完整的 HTTP(S) 服务地址，不能包含密码、查询参数或锚点');
  }
  const host = url.hostname.toLowerCase();
  if (production && (url.protocol !== 'https:' || host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '0.0.0.0' || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host))) {
    throw new Error('生产环境 BASE_URL 必须使用手机可访问的公网 HTTPS 地址');
  }
  return url.href.replace(/\/+$/, '');
}

export const PUBLIC_URL = normalizePublicUrl(
  process.env.BASE_URL || 'http://localhost:3001',
  process.env.NODE_ENV === 'production',
);
