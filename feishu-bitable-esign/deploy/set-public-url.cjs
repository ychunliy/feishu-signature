// Update public settings while preserving all existing credential values.
const fs = require('fs');
const filename = process.argv[2];
let source = fs.readFileSync(filename, 'utf8');
for (const [key, value] of Object.entries({ BASE_URL: 'https://www.geeksdom.com.cn/esign', NODE_ENV: 'production' })) {
  const pattern = new RegExp('^\\s*' + key + '\\s*=.*$', 'gm');
  source = pattern.test(source) ? source.replace(pattern, key + '=' + value) : source.trimEnd() + '\n' + key + '=' + value + '\n';
}
fs.writeFileSync(filename, source, { mode: 0o600 });
console.log('已设置公网 BASE_URL 和生产模式，原有应用凭证保持不变');
