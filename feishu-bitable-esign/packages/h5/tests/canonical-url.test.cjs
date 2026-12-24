const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/canonical-url.ts'), 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const compiled = { exports: {} };
new Function('module', 'exports', js)(compiled, compiled.exports);
const { canonicalSigningUrl } = compiled.exports;
const base = 'https://www.geeksdom.com.cn/esign';

test('legacy apex signing entry keeps session, query and OAuth ticket on canonical redirect', () => {
  assert.equal(canonicalSigningUrl('https://geeksdom.com.cn/esign/h5/?source=qr#/v/session?loginCode=encoded%2Fticket', base),
    'https://www.geeksdom.com.cn/esign/h5/?source=qr#/v/session?loginCode=encoded%2Fticket');
  assert.equal(canonicalSigningUrl('https://www.geeksdom.com.cn/esign/h5/#/v/id', 'https://geeksdom.com.cn/esign'),
    'https://geeksdom.com.cn/esign/h5/#/v/id');
});

test('canonical entry cannot loop or redirect local previews and unrelated hosts, paths or ports', () => {
  for (const href of [
    'https://www.geeksdom.com.cn/esign/h5/#/v/session',
    'http://geeksdom.com.cn/esign/h5/',
    'http://localhost:5174/h5/',
    'https://unrelated.example/esign/h5/',
    'https://geeksdom.com.cn/another/h5/',
    'https://geeksdom.com.cn/esign/h5-else/',
    'https://geeksdom.com.cn:8443/esign/h5/',
  ]) assert.equal(canonicalSigningUrl(href, base), null, href);
  assert.equal(canonicalSigningUrl('https://geeksdom.com.cn/esign/h5/', ''), null);
});
