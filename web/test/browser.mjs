import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createWebServer } from '../server.mjs';
import { fixture, listen } from './fixture.mjs';
import { T } from '../public/domain.mjs';

const chromium=process.argv[2];
if (!chromium) throw new Error('请传入 Chrome 或 Edge 可执行文件路径');
const output=resolve(process.argv[3]||'.web-browser-test');
await mkdir(output,{recursive:true});
const profile=await mkdtemp(join(output,'profile-'));
const backend=fixture();
const upstream=await listen(backend.server);
const gateway=createWebServer({upstream});
const origin=await listen(gateway);
const iconResponses=new Map();
gateway.on('request',(req,res)=>{
  if (req.method==='GET'&&req.url.startsWith('/favicon-')&&req.url.endsWith('.png')) {
    res.once('finish',()=>iconResponses.set(req.url,res.statusCode));
  }
});
const browser=spawn(chromium,['--headless=new','--remote-debugging-pipe','--no-first-run','--no-default-browser-check',
  '--disable-background-networking','--disable-extensions','--disable-gpu','--user-data-dir='+profile,'about:blank'],{
  stdio:['ignore','ignore','pipe','pipe','pipe'],windowsHide:true,
});
const waiting=new Map(), errors=[];
let id=0,buffer=Buffer.alloc(0);
let debug='';
browser.stderr.on('data',part=>{debug=(debug+part.toString()).slice(-2600);});
browser.stdio[4].on('data',part=>{
  buffer=Buffer.concat([buffer,part]);
  while (buffer.includes(0)) {
    const boundary=buffer.indexOf(0);
    const raw=buffer.subarray(0,boundary);
    buffer=buffer.subarray(boundary+1);
    if (!raw.length) continue;
    const event=JSON.parse(raw);
    const request=waiting.get(event.id);
    if (request) {
      waiting.delete(event.id);
      clearTimeout(request.timer);
      if (event.error) request.reject(new Error(event.error.message)); else request.resolve(event.result);
    }
    if (event.method==='Runtime.exceptionThrown') errors.push(event.params.exceptionDetails.exception?.description||event.params.exceptionDetails.text);
  }
});
function call(method,params={},sessionId) {
  return new Promise((resolve,reject)=>{
    const key=++id;
    const timer=setTimeout(()=>{waiting.delete(key);reject(new Error(method+' 未响应\n'+debug));},12_000);
    waiting.set(key,{resolve,reject,timer});
    browser.stdio[3].write(JSON.stringify({id:key,method,params,sessionId})+'\0');
  });
}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let sessionId;
async function evaluate(expression) {
  const {result,exceptionDetails}=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description||exceptionDetails.text);
  return result.value;
}
async function expectPage(condition,label) {
  for(let i=0;i<60;i++) {
    if (await evaluate(condition)) return;
    await delay(100);
  }
  throw new Error(label+'\n'+await evaluate('document.body.innerText')+'\n'+errors.join('\n'));
}
const choose=async selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const goto=async page=>{await evaluate(`location.hash=${JSON.stringify(page)}`);await expectPage(`!!document.querySelector('.page-${page}')`,page);};
const set=async (select,value)=>evaluate(`(() => {const field=document.querySelector(${JSON.stringify(select)});field.value=${JSON.stringify(value)};
  field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const submit=async selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).requestSubmit()`);
const content=(selector,text)=>`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(text)})`;
async function saveNoteShortcut() {
  const handled=await evaluate(`!document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{
    key:'s',ctrlKey:true,bubbles:true,cancelable:true
  }))`);
  assert.equal(handled,true,'Ctrl+S 由便签编辑器接管');
  await expectPage(`!!document.querySelector('#note-edit-form:not([inert])')&&
    document.querySelector('#toast')?.textContent==='便签已保存'`,'快捷保存后停留在编辑器');
}
async function wheel(selector,deltaY) {
  const point=await evaluate(`(() => {const b=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return {x:b.left+b.width/2,y:b.top+Math.min(b.height/2,80)};})()`);
  await call('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaX:0,deltaY},sessionId);
}
async function screenshot(name,width=1440,height=930,deviceScaleFactor=1) {
  await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor,mobile:false},sessionId);
  await delay(150);
  const {data}=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false},sessionId);
  await writeFile(join(output,name+'.png'),Buffer.from(data,'base64'));
}

try {
  const {targetId}=await call('Target.createTarget',{url:'about:blank'});
  ({sessionId}=await call('Target.attachToTarget',{targetId,flatten:true}));
  await call('Runtime.enable',{},sessionId);
  await call('Page.enable',{},sessionId);
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:930,deviceScaleFactor:1,mobile:false},sessionId);
  await call('Page.navigate',{url:origin},sessionId);
  await expectPage('document.querySelector("canvas")?.width > 150','登录二维码');
  const iconPath=await evaluate('document.querySelector(\'link[rel="icon"]\').getAttribute("href")');
  assert.match(iconPath,/^\/favicon-[a-f\d]{8}\.png$/);
  for (let i=0;i<50&&!iconResponses.has(iconPath);i++) await delay(100);
  assert.equal(iconResponses.get(iconPath),200,'Chromium 自动请求标签图标');
  assert.deepEqual(await evaluate(`(async()=>{
    const image=new Image();image.src=${JSON.stringify(iconPath)};await image.decode();
    return [image.naturalWidth,image.naturalHeight];
  })()`),[32,32]);
  await screenshot('login');
  backend.approve();
  await expectPage(content('#quadrant-2','整理本周的工作计划'),'任务同步进重要象限');
  await expectPage(`document.querySelectorAll('.task-quadrant').length===4 &&
    !document.querySelector('.calendar-card') &&
    !!document.querySelector('[data-filter=open][aria-pressed=true]')`,'任务默认待完成且无日历');
  await choose('.quadrant-add[data-rank="4"]');
  await expectPage(`document.querySelector('#modal-form [name=rank]')?.value==='4'`,'象限新增预选优先级');
  await choose('#dialog .dialog-head [data-act=close]');
  await screenshot('tasks');
  await goto('timeline');
  await expectPage('document.querySelector(".calendar-card").getBoundingClientRect().right < document.querySelector(".tasks-card").getBoundingClientRect().left','日历左、任务列表右');
  const monthMarks=await evaluate(`Array.from(document.querySelectorAll('.calendar-day:not(.outside)')).map(day=>[day.dataset.date,!!day.querySelector('.has-tasks')])`);
  await choose('[data-act=calendar-view][data-view=year]');
  await expectPage('document.querySelectorAll(".mini-month").length===12','年视图 12 个月');
  const yearMarks=Object.fromEntries(await evaluate(`Array.from(document.querySelectorAll('.mini-day')).map(day=>[day.dataset.date,day.classList.contains('has-tasks')])`));
  assert.ok(monthMarks.some(([,marked])=>marked) && monthMarks.some(([,marked])=>!marked));
  for(const [day,marked] of monthMarks) assert.equal(yearMarks[day],marked,day);
  await expectPage(`getComputedStyle(document.querySelector('.mini-day.has-tasks'),'::after').width==='4px'`,'年历圆点可见');
  await expectPage(`(() => {
    const cards=[...document.querySelectorAll('.mini-month')].map(card=>card.getBoundingClientRect());
    return cards[0].top===cards[1].top && cards[1].top<cards[2].top && cards[0].left===cards[2].left &&
      cards[0].width>250 && document.querySelector('.mini-day').getBoundingClientRect().height>=26 &&
      getComputedStyle(document.querySelector('.mini-day')).fontSize==='14px';
  })()`,'十二区月卡按两列排列且日期放大');
  const nextDay=await evaluate(`document.querySelector('.mini-day[aria-current=date]').nextElementSibling?.dataset.date ||
    document.querySelector('.mini-day[aria-current=date]').previousElementSibling?.dataset.date`);
  const selectedDay=nextDay||monthMarks.find(([,marked])=>marked)?.[0];
  await choose(`.mini-day[data-date="${selectedDay}"]`);
  await expectPage(`!!document.querySelector('.year-view .mini-day[data-date="${selectedDay}"][aria-pressed=true]') &&
    document.querySelector('.tasks-card h2').textContent.endsWith('${Number(selectedDay.slice(8))}日的任务')`,'点击年历具体日期，右侧切当天且保持年视图');
  await expectPage(`(() => {
    const grid=document.querySelector('#year-month-grid'), button=document.querySelector('.mini-day[aria-pressed=true]');
    return grid.scrollHeight>grid.clientHeight && button.getBoundingClientRect().bottom<=innerHeight &&
      document.querySelector('.calendar-header').getBoundingClientRect().top>=0;
  })()`,'年历在列内滚动并保证所选日期可见');
  await screenshot('calendar-year');
  await screenshot('calendar-year-wide',2560,1269);
  await expectPage(`document.querySelector('.calendar-card').getBoundingClientRect().width<=620 &&
    getComputedStyle(document.querySelector('.mini-day')).fontSize==='14px'`,'宽屏年历限宽而日期文字等比例放大');
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:930,deviceScaleFactor:1,mobile:false},sessionId);
  await choose('[data-act=calendar-year]');
  await set('#modal-form [name=year]','2028');
  await submit('#modal-form');
  await expectPage('!document.querySelector("#dialog").open && document.querySelector(".mini-month").getAttribute("aria-label")==="2028年1月"','直接跨年');
  await choose('[data-act=calendar-prev]');
  await expectPage('document.querySelector(".mini-month").getAttribute("aria-label")==="2027年1月"','上一年');
  await choose('[data-act=calendar-next]');
  await choose('.mini-day[data-date="2028-02-29"]');
  await expectPage(`!!document.querySelector('.year-view .mini-day[data-date="2028-02-29"][aria-pressed=true]')`,'年历选中闰日');
  await choose('[data-act=calendar-view][data-view=month]');
  await expectPage(`!!document.querySelector('[data-date="2028-02-29"]')`,'闰年月底');
  await choose('[data-act=calendar-view][data-view=year]');
  await choose('.mini-day[data-date="2028-12-31"]');
  await choose('[data-act=calendar-view][data-view=month]');
  await wheel('.calendar-days',-120);
  await expectPage(`!!document.querySelector('.calendar-day[data-date="2029-01-31"][aria-pressed=true]')`,'月历向上滚到下一月并跨年');
  await wheel('.calendar-days',120);
  await expectPage(`!!document.querySelector('.calendar-day[data-date="2028-12-31"][aria-pressed=true]')`,'月历向下滚到上一月并跨年');
  await wheel('.tasks-card',-120);
  await expectPage(`!!document.querySelector('.calendar-day[data-date="2028-12-31"][aria-pressed=true]')`,'任务区滚动保持月份');
  await choose('[data-act=today]');
  await expectPage('document.querySelectorAll(".task-row").length===2','点今天筛选任务');
  await goto('tasks');
  await expectPage('document.querySelectorAll(".task-row").length===6','恢复全部任务');
  await choose('[data-act=select][data-id="89-demo-0"]');
  await expectPage(content('.inspector','核对本周的三项重点'),'任务详情');
  await expectPage('document.querySelector(".inspector .file-chip img")?.naturalWidth===16','任务详情下载并解码缩略图');
  await choose('.inspector [data-act=edit]');
  await expectPage('document.querySelector("#dialog .file-chip img")?.naturalWidth===16','任务编辑下载并解码缩略图');
  await screenshot('attachment-editor');
  await set('#modal-form [name=remark]','保留未保存草稿');
  await choose('#dialog .file-chip');
  await expectPage('document.querySelector("#media-dialog").open && document.querySelector("#media-dialog img")?.naturalWidth===16','查看任务原图');
  await screenshot('attachment-preview');
  await choose('[data-act=close-media]');
  await expectPage('!document.querySelector("#media-dialog").open && document.querySelector("#dialog").open && document.querySelector("#modal-form [name=remark]").value==="保留未保存草稿"','关闭预览返回未保存编辑');
  await choose('#dialog .dialog-head [data-act=close]');
  await choose('[data-act=complete][data-id="89-demo-0"]');
  await expectPage(`!document.querySelector('[data-act=select][data-id="89-demo-0"]')`,'完成后从待完成象限移出');
  await choose('[data-filter=done]');
  await expectPage(content('.inspector .status-pill','已完成'),'任务勾选');
  await expectPage(`!!document.querySelector('[data-rank="2"] .task-row.completed')`,'已完成任务仍在原优先级象限');
  await choose('[data-act=complete][data-id="89-demo-0"]');
  await choose('[data-filter=open]');
  await expectPage(content('.inspector .status-pill','待完成'),'任务恢复');
  await choose('.page-actions [data-act=new]');
  await set('#modal-form [name=name]','浏览器新建任务');
  await submit('#modal-form');
  await expectPage(content('#quadrant-1','浏览器新建任务'),'保存任务');
  await expectPage('!document.querySelector("#dialog").open','关闭创建窗口');
  await choose('.inspector [data-act=delete]');
  await submit('#modal-form');
  await expectPage('!document.querySelector(".task-board").innerText.includes("浏览器新建任务")','软删除任务');
  await goto('trash');
  await expectPage(content('.trash-card','浏览器新建任务'),'回收站');
  await choose('[data-act=restore]');
  await expectPage('!document.querySelector(".trash-card").innerText.includes("浏览器新建任务")','恢复');

  await goto('bills');
  await expectPage('document.querySelectorAll(".ledger-table:not(.stats-table) tbody tr").length === 4','账单明细');
  await screenshot('ledger');
  await choose('[data-act=bill-filter][data-party="微信余额"][data-type=expense]');
  await expectPage('document.querySelectorAll(".ledger-table:not(.stats-table) tbody tr").length === 1','收支方过滤');
  await choose('[data-act=bill-filter][data-party="微信余额"][data-type=expense]');
  await expectPage('document.querySelectorAll(".ledger-table:not(.stats-table) tbody tr").length === 4','取消过滤');
  await choose('.page-actions [data-act=new]');
  await set('#modal-form [name=name]','精确金额测试');
  await set('#modal-form [name=amount]','12.037');
  await submit('#modal-form');
  await expectPage(content('.inspector','12.037'),'精确金额保存');

  const billDate=await evaluate('new Date().getFullYear()+"-"+String(new Date().getMonth()+1).padStart(2,"0")+"-01"');
  for (const [uid,name,type,amount,party,currency] of [
    ['51-card-charge','测试信用卡消费','expense','12.037','工行信用卡','CNY'],
    ['51-card-usd','测试美元消费','expense','21.79','工行信用卡','USD'],
    ['51-card-payment','工行信用卡还款','expense','4','工行卡','CNY'],
  ]) backend.seed(T.bill,uid,{name,type,date:billDate,amount,channel:'支付宝',party,currency});
  await choose('[data-act=sync]');
  await choose('[data-act=statements]');
  await expectPage(content('.statement-card','设置账单日'),'自动发现信用卡');
  await choose('[data-act=statement-day]');
  await set('#modal-form [name=day]','12');
  await submit('#modal-form');
  await expectPage(content('.statement-card','12.037 元'),'人民币出账');
  await expectPage(content('.statement-card','21.79 USD'),'美元出账');
  await choose('[data-act=statement-filter][data-code=CNY][data-type=income]');
  await expectPage(content('#statement-details','未计入'),'历史还款默认排除');
  await choose('#statement-details [data-id="51-card-payment"]');
  await choose('.inspector [data-act=edit]');
  await choose('#modal-form [name=include_in_card_statement]');
  await submit('#modal-form');
  await expectPage(content('.statement-card','8.037 元'),'计入后冲减本期账单');
  await expectPage(content('#statement-details','已计入'),'逐笔明细保留计入状态');
  await choose('.inspector [data-act=clear-selection]');
  await screenshot('credit-card-statement');
  await choose('[data-act=statement-next]');
  await expectPage('!document.querySelector(".statement-card").textContent.includes("12.037 元")','切换账单月份');
  await choose('[data-act=statement-prev]');
  await expectPage(content('.statement-card','8.037 元'),'切回已设置账单月份');
  await choose('[data-act=current-month]');

  await goto('notes');
  await choose('[data-act=select][data-id="49-demo-0"]');
  await expectPage(content('#note-messages','咖啡店'),'打开速记');
  await set('#note-send textarea','发送立即保存');
  await submit('#note-send');
  await expectPage(content('#note-messages','发送立即保存'),'本地即时保存');
  await evaluate(`(() => {
    const control=document.querySelector('#note-files'), file=new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jvZkAAAAASUVORK5CYII='),c=>c.charCodeAt(0))],'sample.png',{type:'image/png'});
    const data=new DataTransfer();data.items.add(file);control.files=data.files;control.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await expectPage('!!document.querySelector("#note-messages img")','图片上传本地预览');
  await screenshot('notes');
  await choose('[data-act=note-section][data-section=essence]');
  await choose('[data-act=select][data-id="49-demo-1"]');
  await expectPage(content('.document-body','复盘时先区分'),'精髓文档');
  await choose('.note-head [data-act=edit]');
  await expectPage('!!document.querySelector(".note-content #note-edit-form textarea") && !document.querySelector("#dialog").open','精髓原地编辑');
  await set('#note-edit-form textarea','正文现在直接在页面中编辑');
  await choose('[data-act=sync]');
  await expectPage(`document.querySelector('#note-edit-form textarea')?.value==='正文现在直接在页面中编辑'`,'同步时保留编辑草稿');
  await submit('#note-edit-form');
  await expectPage(content('.document-body','正文现在直接在页面中编辑'),'原地编辑保存');
  await choose('[data-act=note-section][data-section=diary]');
  for (const title of ['生活','旅行','随笔']) {
    await choose('[data-act=folder-new]');
    await set('#folder-form [name=name]',title);
    await submit('#folder-form');
    await expectPage(`!document.querySelector('#folder-form')&&document.querySelector('.folder-choice[aria-pressed=true]').textContent.includes('${title}')`,'依次建立三层目录');
  }
  await choose('[data-act=folder-new]');
  await expectPage(`![...document.querySelectorAll('#folder-form select option')].some(option=>option.textContent==='生活 / 旅行 / 随笔')`,'三级目录不可作为上级目录');
  await choose('[data-act=folder-cancel]');
  await choose('.note-top-controls [data-act=new]');
  await expectPage(`document.querySelector('#note-edit-form [name=parent]').selectedOptions[0].textContent==='生活 / 旅行 / 随笔'`,'新日记选中当前目录');
  await set('#note-edit-form [name=name]','小路记录');
  await set('#note-edit-form textarea','日记原地写作');
  await evaluate(`(() => {
    const field=document.querySelector('#document-images'), transfer=new DataTransfer();
    const payload='iVBORw0KGgoAAAANSUhEUgAAABAAAAAKCAIAAAAy3EnLAAAAGklEQVR4nGNM9D/MQApgIkk1w6gG4gDtgxUA2AIBh2gVloUAAAAASUVORK5CYII=';
    transfer.items.add(new File([Uint8Array.from(atob(payload),ch=>ch.charCodeAt(0))],'日记图片.png',{type:'image/png'}));
    field.files=transfer.files;
    field.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await submit('#note-edit-form');
  await expectPage(content('.document-body','日记原地写作'),'日记正文保存');
  await expectPage(`document.querySelector('.document-body img')?.naturalWidth===16`,'日记内联插图显示');
  await expectPage(`document.querySelector('.note-tile.selected strong').textContent==='小路记录'`,'自定义名称不加日期');
  await call('Emulation.setDeviceMetricsOverride',{width:2560,height:1269,deviceScaleFactor:1,mobile:false},sessionId);
  await expectPage(`document.querySelector('#notes-list').getBoundingClientRect().left-
    document.querySelector('.workspace').getBoundingClientRect().left<=30`,'宽屏便签阅读贴近左侧导航');
  await expectPage(`(() => {
    const file=document.querySelector('.document-tile.selected');
    const folder=file?.closest('.notebook-branch')?.querySelector(':scope > .folder-row .folder-line');
    if (!folder) return false;
    const icon=file.querySelector('.note-symbol').getBoundingClientRect();
    return folder.offsetHeight===file.offsetHeight && getComputedStyle(folder).backgroundColor==='rgba(0, 0, 0, 0)' &&
      icon.left>folder.querySelectorAll('svg')[1].getBoundingClientRect().left &&
      Math.abs(file.children[1].getBoundingClientRect().left-icon.right-4)<1;
  })()`,'文件等高、独立缩进及紧凑图标间距');
  await screenshot('diary');
  await choose('[data-act=note-section][data-section=info]');
  await expectPage(`!document.querySelector('.notes-list').textContent.includes('小路记录')`,'日记目录和信息独立');
  await expectPage(`!document.querySelector('.page-heading h1')&&
    !!document.querySelector('.topbar-notes .note-segments')&&
    document.querySelector('.topbar-notes [data-act=new]')?.textContent.includes('新建信息')`,'移除便签大标题并将信息分类和新建按钮放到顶栏');
  await choose('.note-top-controls [data-act=new]');
  await set('#note-edit-form [name=name]','参考资料');
  await set('#note-edit-form textarea','## 信息记录内容\n#### 子标题\n### 下一节');
  await evaluate('document.querySelector("#note-edit-form textarea").focus()');
  await call('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'s',code:'KeyS',modifiers:2,windowsVirtualKeyCode:83},sessionId);
  await call('Input.dispatchKeyEvent',{type:'keyUp',key:'s',code:'KeyS',modifiers:2,windowsVirtualKeyCode:83},sessionId);
  await expectPage(`!!document.querySelector('#note-edit-form:not([inert])')&&
    document.querySelector('.note-tile.selected strong')?.textContent==='参考资料'`,'首次快捷保存创建文档并留在编辑器');
  await choose('[data-act=note-edit-cancel]');
  await expectPage(`Array.from(document.querySelectorAll('.document-body :is(h4,h5)'),heading=>heading.textContent)
    .join('|')==='1. 信息记录内容|1.1 子标题|1.2 下一节'`,'标题缺级时按实际章节连续编号');
  await expectPage(content('.note-meta time','创建于'),'信息文档标题区显示创建时间');
  await choose('.note-head [data-act=versions]');
  await expectPage('document.querySelectorAll("#dialog .version-row").length===1','新建信息记录初始版本');
  await choose('#dialog [data-act=note-version]');
  await expectPage(content('#dialog .note-version-body h4','1. 信息记录内容'),'历史版本显示 Markdown 正文');
  await choose('#dialog [data-act=close]');
  const infoId=await evaluate('document.querySelector(".note-tile.selected")?.dataset.id');
  await call('Page.reload',{},sessionId);
  await expectPage('!!document.querySelector(".page-notes")','重载后重新打开便签');
  await choose('[data-act=note-section][data-section=info]');
  await choose(`[data-id="${infoId}"]`);
  await expectPage(content('.document-body','信息记录内容'),'重载后显示已保存的信息正文');
  await expectPage(`document.querySelectorAll('.note-outline-item').length===3&&
    document.querySelector('.note-outline-item[data-index="0"]')?.textContent.includes('信息记录内容')&&
    document.querySelector('.note-outline-item[data-index="1"] .note-outline-number')?.textContent==='1.1'&&
    document.querySelector('.note-outline-item[data-index="1"] .note-outline-title')?.textContent==='子标题'&&
    document.querySelector('.note-outline-item[data-index="2"] .note-outline-number')?.textContent==='1.2'`,'右侧大纲按 Markdown 标题层级显示');
  await choose('.note-outline-item[data-index="1"]');
  await expectPage("!!document.querySelector('.document-body [data-outline-index=\"1\"]')",'阅读大纲可定位正文标题');
  await call('Emulation.setDeviceMetricsOverride',{width:2560,height:1271,deviceScaleFactor:1.5,mobile:false},sessionId);
  await expectPage(`Math.abs(document.querySelector('.note-content').getBoundingClientRect().bottom-innerHeight)<1`,'信息阅读区域铺到屏幕底边');
  await evaluate("document.querySelector('#toast').replaceChildren()");
  await screenshot('note-info-layout',2560,1271,1.5);
  await choose('.note-head [data-act=edit]');
  const savedMarkdown=await evaluate('document.querySelector("#note-edit-form textarea").value');
  await set('#note-edit-form textarea','# 大纲实时更新\n## 二级标题');
  await expectPage(`document.querySelectorAll('.note-outline-item').length===2&&
    document.querySelector('.note-outline-item[data-index="0"]')?.textContent.includes('大纲实时更新')`,'编辑时实时更新大纲');
  await choose('.note-outline-item[data-index="1"]');
  await expectPage(`document.activeElement?.name==='body0'&&
    document.activeElement.selectionStart===document.activeElement.value.indexOf('##')`,'编辑大纲可定位到对应 Markdown 行');
  await set('#note-edit-form textarea',savedMarkdown);
  await expectPage(`Math.abs(document.querySelector('.note-content').getBoundingClientRect().bottom-innerHeight)<1&&
    Math.abs(document.querySelector('.document-surface').getBoundingClientRect().bottom-innerHeight)<20`,'信息编辑区域铺到屏幕底边');
  await screenshot('note-info-editor',2560,1271,1.5);
  await choose('[data-act=note-edit-cancel]');
  await choose('[data-act=note-section][data-section=diary]');
  await choose('.note-tile[data-act=select]');
  await choose('.note-head [data-act=edit]');
  await expectPage(`document.querySelector('.document-surface').getBoundingClientRect().height>=480&&
    Math.abs(document.querySelector('.note-content').getBoundingClientRect().bottom-innerHeight)<1`,'文档编辑区随屏幕放大并贴到屏幕底边');
  const markdownDraft='# 日记开篇\n## 两列日记\n\n**原地写作**\n\n> 引用一段话\n\n'+
    ['```shell','# 代码注释','```','### 章节细节','# 第二章','## 下节'].join('\n');
  const numberedHeadings=container=>`Array.from(document.querySelector(${JSON.stringify(container)})
    ?.querySelectorAll('h3,h4,h5')||[],heading=>heading.textContent).join('|')===
    '1. 日记开篇|1.1 两列日记|1.1.1 章节细节|2. 第二章|2.1 下节'`;
  await set('#note-edit-form textarea',markdownDraft);
  await choose('[data-act=note-editor-mode][data-mode=preview]');
  await expectPage(`(${numberedHeadings('.document-surface')}) &&
    document.querySelector('.note-markdown-preview strong')?.textContent==='原地写作' &&
    document.querySelector('.note-markdown-preview pre')?.textContent==='# 代码注释' &&
    !!document.querySelector('.note-markdown-preview blockquote')`,'原地 Markdown 预览');
  await screenshot('note-markdown-preview');
  await choose('[data-act=note-editor-mode][data-mode=edit]');
  await expectPage(`document.querySelector('#note-edit-form textarea')?.value===${JSON.stringify(markdownDraft)}`,'预览返回保留 Markdown 草稿');
  await choose('[data-act=note-folder][aria-label="收起生活"] span:last-child');
  await expectPage(`!!document.querySelector('[aria-label="展开生活"][aria-expanded=false]') &&
    !document.querySelector('.note-tile.selected') &&
    document.querySelector('#note-edit-form textarea')?.value===${JSON.stringify(markdownDraft)}`,'折叠目录隐藏子项并保留草稿');
  await choose('[data-act=sync]');
  await expectPage(`document.querySelector('#sync-status')?.textContent==='已同步' &&
    !!document.querySelector('[aria-label="展开生活"][aria-expanded=false]')`,'同步刷新保留目录折叠');
  await choose('[data-act=note-folder][aria-label="展开生活"] span:last-child');
  await expectPage(`!!document.querySelector('.note-tile.selected')&&!!document.querySelector('[aria-label="收起生活"][aria-expanded=true]')`,'展开目录恢复子项');
  await screenshot('note-inline-edit');
  await submit('#note-edit-form');
  await expectPage(numberedHeadings('.document-body'),'保存后正文标题按层级编号');

  await choose('.note-head [data-act=edit]');
  const clipboardResult=await evaluate(`(() => {
    const editor=document.querySelector('#note-edit-form textarea');
    editor.focus();editor.setSelectionRange(editor.value.indexOf('**'),editor.value.indexOf('**'));
    const text=new DataTransfer();text.setData('text/plain','普通文本');
    const textAllowed=editor.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:text}));
    const images=new DataTransfer();
    const payload='iVBORw0KGgoAAAANSUhEUgAAABAAAAAKCAIAAAAy3EnLAAAAGklEQVR4nGNM9D/MQApgIkk1w6gG4gDtgxUA2AIBh2gVloUAAAAASUVORK5CYII=';
    images.items.add(new File([Uint8Array.from(atob(payload),ch=>ch.charCodeAt(0))],'clipboard-test.png',{type:'image/png'}));
    const imageAllowed=editor.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:images}));
    return [textAllowed,imageAllowed];
  })()`);
  assert.deepEqual(clipboardResult,[true,false]);
  await expectPage(`(() => {
    const [above,image,below]=document.querySelector('.document-surface').children;
    return above.value===${JSON.stringify(markdownDraft.slice(0,markdownDraft.indexOf('**')))}&&
      image.querySelector('img')?.naturalWidth===16&&below.value.startsWith('**原地写作**');
  })()`,'粘贴图片在光标位置，前后正文保留');
  await evaluate(`(() => {
    const editor=document.querySelector('[name=body2]'),field=document.querySelector('#document-images');
    const caret=editor.value.indexOf('>');editor.setSelectionRange(caret,caret);
    editor.blur();
    const payload='iVBORw0KGgoAAAANSUhEUgAAABAAAAAKCAIAAAAy3EnLAAAAGklEQVR4nGNM9D/MQApgIkk1w6gG4gDtgxUA2AIBh2gVloUAAAAASUVORK5CYII=';
    const items=new DataTransfer();
    items.items.add(new File([Uint8Array.from(atob(payload),ch=>ch.charCodeAt(0))],'picked-inline.png',{type:'image/png'}));
    field.files=items.files;field.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await expectPage(`document.querySelectorAll('.document-image-draft').length===2 &&
    document.querySelector('[name=body4]').value.startsWith('> 引用')`,'选择文件插入到失焦前的光标位置');
  await screenshot('document-inline-images');
  await choose('[data-act=note-editor-mode][data-mode=preview]');
  await expectPage(`(() => {
    const [heading,first,bold,second,quote]=document.querySelector('.document-surface').children;
    return !!heading.querySelector('h4')&&first.querySelector('img')?.naturalWidth===16&&!!bold.querySelector('strong')&&
      second.querySelector('img')?.naturalWidth===16&&!!quote.querySelector('blockquote');
  })()`,'Markdown 预览保留正文与两张图片的位置');
  await expectPage(numberedHeadings('.document-surface'),'编辑预览中的标题跨图片连续编号');
  await saveNoteShortcut();
  await expectPage(numberedHeadings('.document-surface'),'快捷保存保留预览模式');
  await choose('[data-act=note-editor-mode][data-mode=edit]');
  await evaluate(`(() => {
    const field=document.querySelector('#note-edit-form [name=body2]');
    field.focus();field.setSelectionRange(3,5);
  })()`);
  await saveNoteShortcut();
  await expectPage(`document.activeElement.name==='body2'&&document.activeElement.selectionStart===3&&
    document.activeElement.selectionEnd===5&&document.querySelectorAll('.document-surface .attachment-card').length===3`,
    '连续快捷保存保留当前段落和选区，图片数量不变');
  await submit('#note-edit-form');
  await expectPage(`(() => {
    const children=document.querySelector('.document-body')?.children;
    if(children?.length!==6) return false;
    const [one,two,three,four,five,six]=children;
    return !!one.querySelector('h4')&&!!two.querySelector('img')&&!!three.querySelector('strong')&&
      !!four.querySelector('img')&&!!five.querySelector('blockquote')&&!!six.querySelector('img');
  })()`,'保存后保持两张新图、文字和早前附件的相对顺序');
  await expectPage(numberedHeadings('.document-body'),'保存后的标题跨图片连续编号');
  await choose('.note-head [data-act=versions]');
  await expectPage(String.raw`document.querySelectorAll('#dialog .version-row').length===3 &&
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(document.querySelector('#dialog .version-row strong').textContent)`,
    '日记每次有效修改记录版本时间，连续保存未改内容没有重复版本');
  await choose('#dialog .version-row:first-child [data-act=note-version]');
  await expectPage(`document.querySelectorAll('#dialog .note-version-body .attachment-card img').length===3`,
    '历史版本保留图文及附件顺序');
  await screenshot('note-version-history');
  await choose('#dialog .note-version-meta [data-act=versions]');
  await choose('#dialog .version-row:last-child [data-act=note-version]');
  await expectPage(content('#dialog .note-version-body','日记原地写作'),'旧版本保留修改前正文');
  await choose('#dialog [data-act=close]');
  await choose('.note-head [data-act=edit]');
  await expectPage(`(() => {
    const blocks=document.querySelector('.document-surface').children;
    return blocks[1].matches('.attachment-card')&&blocks[2].value.startsWith('**')&&blocks[3].matches('.attachment-card');
  })()`,'重新打开编辑保持图片位置');
  await choose('[data-act=note-edit-cancel]');

  await choose('[aria-label="管理目录 随笔"]');
  await set('#modal-form [name=name]','旅途笔记');
  await submit('#modal-form');
  await expectPage('!!document.querySelector(\'[aria-label="管理目录 旅途笔记"]\')','改名后保留目录和文件');
  await choose('.folder-toolbar [data-act=note-folder]');
  await choose('[data-act=folder-new]');
  await set('#folder-form [name=name]','归档目录');
  await submit('#folder-form');
  await expectPage('!!document.querySelector(\'[aria-label="管理目录 归档目录"]\')','新建拖放目标');
  await evaluate(`(() => {
    const start=document.querySelector('[aria-label="收起旅途笔记"]');
    const end=document.querySelector('[aria-label="管理目录 归档目录"]').previousElementSibling;
    const dataTransfer=new DataTransfer();
    for (const [element,type] of [[start,'dragstart'],[end,'dragover'],[end,'drop'],[start,'dragend']]) {
      element.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer}));
    }
  })()`);
  await expectPage(content('.note-head','归档目录 / 旅途笔记'),'拖动目录保留随附文档');
  await choose('[aria-label="管理目录 旅途笔记"]');
  await set('#modal-form [name=parent]','');
  await submit('#modal-form');
  await expectPage('document.querySelector(".note-meta span")?.textContent==="旅途笔记"','从管理面板移动至根目录');
  await choose('[aria-label="管理目录 归档目录"]');
  await choose('#modal-form [data-act=folder-delete]');
  await submit('#modal-form');
  await expectPage('!document.querySelector(\'[aria-label="管理目录 归档目录"]\')','删除空目录');
  await choose('[aria-label="管理目录 旅途笔记"]');
  await choose('#modal-form [data-act=folder-delete]');
  await submit('#modal-form');
  await expectPage(`!document.querySelector('[aria-label="管理目录 旅途笔记"]') &&
    document.querySelector('.notebook-tree > .note-tile.selected')?.textContent.includes('小路记录')`,'删除非空目录后文件保留在上一级');

  await goto('ai');
  await set('#ai-send textarea','汇总本月支出');
  await submit('#ai-send');
  await expectPage(content('.markdown strong','已核对记录'),'AI Markdown 回答');
  await expectPage('!!document.querySelector(".markdown table")','Markdown 表格');
  await screenshot('ai');
  await goto('tasks');
  await screenshot('mobile',390,844);
  assert.equal(await evaluate('document.documentElement.scrollWidth===document.documentElement.clientWidth'),true);
  await choose('[data-act=select][data-id="89-demo-0"]');
  assert.equal(await evaluate('document.documentElement.scrollWidth===document.documentElement.clientWidth'),true);
  await expectPage(content('.inspector','整理本周的工作计划'),'窄屏详情');
  await call('Page.reload',{},sessionId);
  await expectPage(content('#quadrant-1','浏览器新建任务'),'刷新后恢复扫码会话和本机数据');
  await expectPage('document.querySelector("#sync-status").textContent === "已同步"','后台同步完成');
  await goto('bills');
  await choose('[data-act=statements]');
  await expectPage(content('.statement-card','8.037 元'),'刷新后保留账单日与已同步计入选项');
  assert.equal(await evaluate('document.documentElement.scrollWidth===document.documentElement.clientWidth'),true);
  await goto('tasks');
  assert.ok([...backend.records.values()].some(row=>row.data.name==='精确金额测试'&&row.data.amount==='12.037'));
  assert.equal(backend.records.get('51-card-payment').data.include_in_card_statement,1);
  assert.ok([...backend.records.values()].some(row=>row.data.content==='发送立即保存'));
  assert.ok([...backend.records.values()].some(row=>row.data.media_id));
  assert.ok([...backend.records.values()].some(row=>row.data.media_name==='clipboard-test.png'&&row.data.media_id));
  const syncedNote=[...backend.records.values()].find(row=>row.data.title==='小路记录');
  const syncedBlocks=[...backend.records.values()].filter(row=>row.data.note_id===syncedNote.data.uid)
    .sort((a,b)=>Number(a.data.entry_at)-Number(b.data.entry_at));
  assert.deepEqual(syncedBlocks.map(row=>row.data.kind),['text','image','text','image','text','image']);
  assert.equal(syncedBlocks[1].data.media_name,'clipboard-test.png');
  assert.equal(syncedBlocks[3].data.media_name,'picked-inline.png');
  assert.ok([...backend.records.values()].some(row=>row.data.title==='小路记录'&&row.data.notebook_section==='diary'));
  assert.ok([...backend.records.values()].some(row=>row.data.title==='参考资料'&&row.data.notebook_section==='info'));
  const baseDate=new Date();
  baseDate.setHours(10,0,0,0);
  for (const [index,title] of ['检查资料附件','准备周末采购','核对已完成事项','预订会议室','整理项目文档',
    '更新本周计划','备份工作文件','核对报销单','预约设备维护','整理待办清单','更新资料索引','归档会议纪要',
    '完成本月复盘','查看下周安排','归档参考资料','确认交付清单'].entries()) {
    const uid='89-wide-'+index;
    const at=baseDate.getTime()/1000+index*60;
    backend.seed(T.task,uid,{name:title,rank:index%4+1,privacy:6720});
    backend.seed(T.schedule,'79-wide-'+index,{task_id:uid,start_at:at,end_at:at+3600,is_all_day:0});
    if(index>=10)backend.seed(T.check,'76-wide-'+index,{task_id:uid,start_at:at,check_at:at+600,status:1});
  }
  await choose('[data-act=sync]');
  await expectPage('document.querySelectorAll(".task-row").length===17 && !document.querySelector(".task-row.completed")','同步后默认仅显示待完成');
  await call('Emulation.setDeviceMetricsOverride',{width:2560,height:1269,deviceScaleFactor:1,mobile:false},sessionId);
  await choose('[data-act=select][data-id="89-demo-0"]');
  await expectPage(`(() => {
    const [first,second,third,fourth]=Array.from(document.querySelectorAll('.task-quadrant'), node=>node.getBoundingClientRect());
    const detail=document.querySelector('.inspector').getBoundingClientRect();
    return first.top===second.top && third.top===fourth.top && first.left===third.left &&
      second.left===fourth.left && first.top<third.top && first.right<second.left && second.right<detail.left;
  })()`,'宽屏四象限和详情保持并列');
  await screenshot('tasks-wide',2560,1269);
  await goto('timeline');
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:680,deviceScaleFactor:1,mobile:false},sessionId);
  await expectPage('document.querySelectorAll(".task-row").length===18','时间轴按日读取含已完成的任务');
  await evaluate('window.scrollTo(0,300)');
  await expectPage('scrollY>=200&&document.querySelector(".calendar-card").getBoundingClientRect().top===14&&document.querySelector(".task-list-heading").getBoundingClientRect().top===0','长列表滚动时固定日历与筛选栏');
  await choose('[data-act=calendar-view][data-view=year]');
  await choose('[data-act=calendar-year]');
  await set('#modal-form [name=year]','2028');
  await submit('#modal-form');
  await expectPage(`!document.querySelector('#dialog').open && !!document.querySelector('.mini-day[data-date="2028-02-29"]:not(.has-tasks)')`,'跨年后闰日初始无任务');
  const leap=new Date(2028,1,29,9).getTime()/1000;
  backend.seed(T.task,'89-year-marks',{name:'闰日重复任务',rank:1,privacy:6720});
  backend.seed(T.schedule,'79-year-marks',{task_id:'89-year-marks',start_at:leap,end_at:leap+3600,is_all_day:0});
  backend.seed(T.repeat,'78-year-marks',{task_id:'89-year-marks',schedule_id:'79-year-marks',
    repeat_start_day:leap,day_interval:86400,repeat_count:2});
  await choose('[data-act=sync]');
  await expectPage(`!!document.querySelector('.mini-day.has-tasks[data-date="2028-02-29"]') &&
    !!document.querySelector('.mini-day.has-tasks[data-date="2028-03-01"]') &&
    !!document.querySelector('.mini-day[data-date="2028-03-02"]:not(.has-tasks)')`,'年历同步后显示闰日及重复任务圆点');
  await choose('.mini-day[data-date="2028-02-29"]');
  await expectPage(`!!document.querySelector('.year-view')&&document.querySelectorAll('.task-row').length===1&&
    document.querySelector('.task-row').textContent.includes('闰日重复任务')`,'年历点击有任务的日子时显示指定任务');
  await choose('[data-act=calendar-next]');
  await expectPage(`!!document.querySelector('.mini-day[data-date="2029-03-01"]') && !document.querySelector('.mini-day.has-tasks')`,'切换年份后清除旧年份标记');
  for (const [index,name] of ['折叠目录','展开目录'].entries()) {
    const folder='49-view-folder-'+index, note='49-view-note-'+index;
    backend.seed(T.note,folder,{name,title:name,notebook_section:'info:folder:'});
    backend.seed(T.note,note,{name:'长文 '+index,title:'长文 '+index,conversation_version:1,notebook_section:'info:doc:'+folder});
    backend.seed(T.entry,'50-view-entry-'+index,{note_id:note,kind:'text',entry_at:Date.now(),
      content:Array.from({length:40},(_,n)=>'# 小节 '+n+'\n\n阅读位置验证。').join('\n\n')});
  }
  for (const month of ['03','04']) {
    backend.seed(T.note,'49-view-month-'+month,{name:'按月分类测试',notebook_section:'essence',
      created_at:'2024-'+month+'-15T12:00:00.000Z'});
  }
  backend.seed(T.note,'49-core-history',{name:'旧版内核',title:'旧版内核',notebook_section:'core',
    conversation_version:1,created_at:'2024-03-15T12:00:00.000Z'});
  backend.seed(T.entry,'50-core-history',{note_id:'49-core-history',kind:'text',content:'旧版内核原文',entry_at:Date.now()});
  await goto('notes');
  await choose('[data-act=sync]');
  await choose('[data-act=note-section][data-section=info]');
  const openLong='[data-id="49-view-note-1"]', folded='[data-id="49-view-folder-0"]';
  await expectPage(`!!document.querySelector('${openLong}')`,'载入测试长文');
  await choose(openLong);
  const readingPosition='document.querySelector(".document-body")?.scrollTop';
  await expectPage(`${readingPosition}===0 && document.querySelector('.document-body').scrollHeight>
    document.querySelector('.document-body').clientHeight`,'首次打开长文从开头读取');
  await evaluate('document.querySelector(".document-body").scrollTop=420');
  await choose('[data-id="49-view-note-0"]');
  await expectPage(`${readingPosition}===0`,'切换到未读文档从开头显示');
  await choose(openLong);
  await expectPage(`${readingPosition}===420`,'切回长文恢复其独立阅读位置');
  await choose(folded);
  await expectPage(`!document.querySelector('[data-id="49-view-note-0"]')&&!!document.querySelector('${openLong}')`,
    '目录保留混合展开状态');

  await choose('.note-head [data-act=edit]');
  const handle=await evaluate(`(() => {const r=document.querySelector('.notes-divider').getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+30};})()`);
  await call('Input.dispatchMouseEvent',{type:'mousePressed',...handle,button:'left',buttons:1,clickCount:1},sessionId);
  const dragged={x:handle.x+120,y:handle.y};
  await call('Input.dispatchMouseEvent',{type:'mouseMoved',...dragged,button:'left',buttons:1},sessionId);
  await call('Input.dispatchMouseEvent',{type:'mouseReleased',...dragged,button:'left',buttons:0,clickCount:1},sessionId);
  const listWidth='Math.round(document.querySelector("#notes-list").getBoundingClientRect().width)';
  await expectPage(`${listWidth}===400&&!!document.querySelector('#note-edit-form')`,'拖动分界线调整目录宽度并保留编辑状态');
  await screenshot('notes-resized-edit');
  await choose('[data-act=note-edit-cancel]');

  await choose('[data-act=note-section][data-section=essence]');
  await choose('[data-note-group="month:2024-03"] > summary');
  const monthsRestored=`document.querySelector('[data-note-group="month:2024-03"]')?.open===false&&
    document.querySelector('[data-note-group="month:2024-04"]')?.open===true`;
  await expectPage(monthsRestored,'月份可分别收起');
  await call('Page.reload',{},sessionId);
  await expectPage('!!document.querySelector(".page-notes")','刷新后重新进入便签');
  await choose('[data-act=note-section][data-section=essence]');
  await expectPage(monthsRestored,'刷新恢复月份展开状态');
  await choose('[data-act=note-section][data-section=info]');
  await expectPage(`${listWidth}===400&&!document.querySelector('[data-id="49-view-note-0"]')&&
    !!document.querySelector('${openLong}')`,'刷新后恢复手动宽度及每个目录的展开状态');
  await choose(openLong);
  await expectPage(`${readingPosition}===420`,'刷新后重开长文恢复阅读位置');
  await evaluate(`(() => {
    const handle=document.querySelector('.notes-divider');
    handle.focus();
    handle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}));
  })()`);
  await expectPage(`${listWidth}===380`,'分界线可用键盘缩窄目录');
  await screenshot('notes-resized-narrow',390,844);
  await expectPage(`!document.querySelector('.notes-divider').offsetWidth&&
    document.documentElement.scrollWidth<=innerWidth`,'窄屏纵向布局隐藏分界线');
  await choose('[data-act=note-section][data-section=core]');
  await choose('[data-id="49-core-history"]');
  await expectPage('document.querySelector(".note-meta time")?.dateTime==="2024-03-15T12:00:00.000Z"','内核显示原始创建时间');
  await choose('.note-head [data-act=edit]');
  await set('#note-edit-form textarea','内核更新后的正文');
  await submit('#note-edit-form');
  await expectPage(content('.document-body','内核更新后的正文'),'旧内核首次修改保存');
  await choose('.note-head [data-act=versions]');
  await expectPage('document.querySelectorAll("#dialog .version-row").length===2','旧文档首次保存保留修改前后两个版本');
  await choose('#dialog .version-row:last-child [data-act=note-version]');
  await expectPage(content('#dialog .note-version-body','旧版内核原文'),'旧文档基线可完整查看');
  await choose('#dialog [data-act=close]');
  await choose('[data-act=sync]');
  await expectPage('document.querySelector("#sync-status")?.textContent==="已同步"','文档版本已同步');
  const syncedCore=[...backend.records.values()].filter(row=>row.table_id===T.noteHistory&&row.data.parent_id==='49-core-history');
  assert.equal(syncedCore.length,2);
  assert.ok(syncedCore.some(row=>JSON.parse(row.data.snapshot).text.includes('旧版内核原文')));
  assert.deepEqual(errors,[]);
  console.log('Chromium 通过信用卡账单、同步、便签 Markdown、两列年历、四象限和原有业务验收。');
} finally {
  browser.kill();
  gateway.close();
  backend.server.close();
}
