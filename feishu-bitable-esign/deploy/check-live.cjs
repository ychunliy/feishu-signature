// Prints configuration status, never credential values or record contents.
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../packages/server/.env') });
const { normalizePublicUrl } = require('../packages/server/dist/packages/server/src/services/public-url');
const target = { appToken: process.env.CHECK_APP_TOKEN || 'NHA4bp7eSaA6W1szKMVcrp8xnjc', tableId: process.env.CHECK_TABLE_ID || 'tblJ8I1x9bNXpsqa' };
const args = new Set(process.argv.slice(2));
async function main() {
  const publicUrl = normalizePublicUrl(process.env.BASE_URL || '', true);
  if (!/^cli_[a-zA-Z0-9]+$/.test(process.env.FEISHU_APP_ID || '') || !process.env.FEISHU_APP_SECRET || /your_|请填写/i.test(process.env.FEISHU_APP_SECRET)) {
    throw new Error('请在服务器 .env 填写有效的飞书 App ID 和 App Secret');
  }
  const h5 = path.resolve(__dirname, '../packages/h5/dist/index.html');
  if (!fs.existsSync(h5)) throw new Error('缺少 H5 构建文件');
  console.log('公网地址、应用凭证格式和 H5 文件检查通过：' + publicUrl);
  if (process.env.SMS_VERIFICATION_ENABLED === 'true') {
    for (const name of ['ALIYUN_SMS_ACCESS_KEY_ID','ALIYUN_SMS_ACCESS_KEY_SECRET','ALIYUN_SMS_SIGN_NAME','ALIYUN_SMS_TEMPLATE_CODE']) {
      if (!process.env[name]?.trim()) throw new Error('短信验证已启用，但缺少 ' + name);
    }
    if ((process.env.SMS_CODE_SECRET || '').length < 32) throw new Error('SMS_CODE_SECRET 至少需要32字符');
    for (const name of ['SMS_DAILY_LIMIT','SMS_PHONE_DAILY_LIMIT','SMS_IP_DAILY_LIMIT']) {
      if (process.env[name] && !/^[1-9]\d{0,5}$/.test(process.env[name])) throw new Error(name + ' 必须为1至999999的整数');
    }
    console.log('短信配置格式检查通过（未发送短信，签名与模板状态需在阿里云核对）');
  }
  if (args.has('--local')) return;
  if (args.has('--public')) {
    const healthResponse = await fetch(publicUrl + '/health', { signal: AbortSignal.timeout(15000) });
    if (!healthResponse.ok) throw new Error('公网健康检查 HTTP ' + healthResponse.status);
    const health = await healthResponse.json();
    if (health.status !== 'ok' || health.version !== 'batch-sequential-v1' || health.publicUrl !== publicUrl) throw new Error('公网服务版本或 BASE_URL 不匹配');
    const page = await fetch(publicUrl + '/h5/', { signal: AbortSignal.timeout(15000) });
    if (!page.ok) throw new Error('公网 H5 页面无法访问');
    const html = await page.text();
    const script = html.match(/<script[^>]+src="([^"]+)"/);
    if (!script) throw new Error('公网 H5 页面缺少脚本');
    const asset = await fetch(new URL(script[1], publicUrl + '/h5/'), { signal: AbortSignal.timeout(15000) });
    if (!asset.ok || !/javascript/.test(asset.headers.get('content-type') || '')) throw new Error('公网 H5 脚本无法加载');
    const localH5Script = fs.readFileSync(h5, 'utf8').match(/<script[^>]+src="([^"]+)"/);
    if (!localH5Script || script[1] !== localH5Script[1] || !Buffer.from(await asset.arrayBuffer()).equals(fs.readFileSync(path.resolve(path.dirname(h5), localH5Script[1])))) throw new Error('公网 H5 脚本与本次更新包不一致，请检查部署目录或缓存');
    const widgetPage = await fetch(publicUrl + '/widget/', { signal: AbortSignal.timeout(15000) });
    if (!widgetPage.ok) throw new Error('公网插件页面无法访问');
    const widgetHtml = await widgetPage.text();
    const widgetScript = widgetHtml.match(/<script[^>]+src="([^"]+)"/);
    if (!widgetScript) throw new Error('公网插件页面缺少脚本');
    const widgetAsset = await fetch(new URL(widgetScript[1], publicUrl + '/widget/'), { signal: AbortSignal.timeout(15000) });
    if (!widgetAsset.ok || !/javascript/.test(widgetAsset.headers.get('content-type') || '')) throw new Error('公网插件脚本无法加载');
    const widgetIndex = path.resolve(__dirname, '../packages/widget/dist/index.html');
    const localWidgetScript = fs.readFileSync(widgetIndex, 'utf8').match(/<script[^>]+src="([^"]+)"/);
    if (!localWidgetScript || widgetScript[1] !== localWidgetScript[1] || !Buffer.from(await widgetAsset.arrayBuffer()).equals(fs.readFileSync(path.resolve(path.dirname(widgetIndex), localWidgetScript[1])))) throw new Error('公网插件脚本与本次更新包不一致，请检查部署目录或缓存');
    console.log('公网版本、H5、插件页面及本次构建内容检查通过（未发送短信或写入表格）');
    // Historical test tables may be deleted or no longer authorized. Only read
    // business tables when the operator explicitly asks for a table check.
    if (!args.has('--table')) return;
  }
  async function json(url, options) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('飞书接口 HTTP ' + response.status);
    const data = await response.json();
    if (data.code !== 0) throw new Error('飞书接口失败，错误码 ' + data.code + '，请检查应用凭证、表格权限和授权范围');
    return data;
  }
  const token = await json('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: process.env.FEISHU_APP_ID, app_secret: process.env.FEISHU_APP_SECRET }),
  });
  console.log('飞书应用凭证验证通过');
  const headers = { Authorization: 'Bearer ' + token.tenant_access_token };
  const prefix = `https://open.feishu.cn/open-apis/bitable/v1/apps/${target.appToken}/tables/${target.tableId}`;
  const fields = await json(prefix + '/fields?page_size=100', { headers });
  await json(prefix + '/records?page_size=1', { headers });
  console.log('签字测试表：字段和记录读取通过');
  const items = fields.data.items;
  if (!items.some(f => f.field_name === '签字状态' && [1, 3, 7].includes(f.type))) throw new Error('请将「签字状态」配置为文本、单选或复选框字段');
  if (!items.some(f => f.field_name === '签名图片' && f.type === 17)) throw new Error('请将「签名图片」配置为附件字段');
  console.log('回写字段名称和类型检查通过（未执行写入）');
  console.log('多人模式从表格的姓名、手机号列读取名单，在插件中勾选签字人；短信验证码是否启用以服务器配置为准，无需通讯录手机号权限。');
  console.log('检查完成。手机扫码签名及实际回写，仍需创建新确认单进行验证。');
}
main().catch(error => { console.error('检查未通过：' + error.message); process.exitCode = 1; });
