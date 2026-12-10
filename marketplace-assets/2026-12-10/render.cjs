const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('C:/Users/Administrator/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
async function main(){
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1240,height:800},deviceScaleFactor:1});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(pathToFileURL(path.join(__dirname,'gallery.html')).href);
  await page.evaluate(()=>document.fonts.ready);
  for(const asset of await page.locator('.asset').all()){
   const file=await asset.getAttribute('data-file');
   const overflow=await asset.evaluate(el=>{
    const parent=el.getBoundingClientRect();
    return [...el.querySelectorAll('h1,h2,h3,p,.foot,.pill,.hint')].filter(n=>{
     const r=n.getBoundingClientRect();return r.right>parent.right+1||r.bottom>parent.bottom+1||r.left<parent.left-1;
    }).map(n=>n.textContent);
   });
   if(overflow.length)throw new Error(`${file}: element overflow: ${overflow.join(' / ')}`);
   await asset.screenshot({path:path.join(__dirname,file),type:'png',animations:'disabled'});
   console.log(file,await asset.boundingBox());
  }
  if(errors.length)throw new Error(errors.join('\n'));
  const previews=await page.locator('.asset').evaluateAll(nodes=>nodes.map(n=>({id:n.id,file:n.dataset.file})));
  const sheet=await browser.newPage({viewport:{width:1200,height:1200},deviceScaleFactor:1});
  await sheet.setContent(`<html><head><meta charset="utf-8"><style>body{margin:0;padding:28px;background:#dfe7f5;font-family:'Microsoft YaHei';color:#263956}h1{font-size:24px;margin:0 0 10px}p{font-size:13px;color:#6a7f9d;margin:0 0 22px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:22px}.tile{background:white;padding:12px;border-radius:12px;overflow:hidden}.tile img{width:100%;height:295px;object-fit:contain;background:#f4f7fd}.tile label{display:block;font-size:12px;margin:9px 0 2px}</style></head><body><h1>电子签名 · 发布图片一览</h1><p>1 张封面 + 5 张详情图 ｜ 上传时按 00–05 顺序选择原尺寸 PNG 文件</p><div class="grid">${previews.map((a,i)=>`<div class="tile"><img src="data:image/png;base64,${fs.readFileSync(path.join(__dirname,a.file)).toString("base64")}"><label>${a.file}</label></div>`).join('')}</div></body></html>`);
  await sheet.waitForFunction(()=>[...document.images].every(i=>i.complete&&i.naturalWidth>0));
  await sheet.screenshot({path:path.join(__dirname,'preview-contact-sheet.png'),fullPage:true});
  fs.writeFileSync(path.join(__dirname,'使用说明.txt'),'电子签名商品发布图片\r\n\r\n00-封面：上传到“封面图”，700×436 像素。\r\n01至05：按文件名顺序上传到“详情页介绍图”，每张1160×640 像素。\r\npreview-contact-sheet.png 是预览总览，不用于上传。\r\n\r\n全部图片为PNG，不带圆角，使用示例姓名和脱敏号码。\r\n图片中的界面为说明功能的示意图，不是飞书实际页面截图。\r\n流程：选择展示字段 → 配置签字方式及参与人 → 分享链接/扫码并签字 → 结果回写。\r\n当前四种方式：单人签字、单人手机号核对、多人会签、逐级签字；均不发送短信。\r\n\r\n需要改字或调整排版时编辑 gallery.html，再使用 render.cjs 重新导出。\r\n');
 }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
