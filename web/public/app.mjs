import { QrCode } from './qrcodegen.mjs';
import { icon } from './icons.mjs';
import { action, attachmentRow, h, markdown, markdownOutline, noteOutlineMarkup, pages, shell, signin } from './view.mjs';
import { Workspace, addFiles, digest, request, stageFiles } from './api.mjs';
import { T, addDays, dateKey, clock, utcDate, whenText, billTypes, priorities, repeatNames, reminders,
  get, list, id, put, remove, noteEntries, noteTitle, noteSection, noteParent, noteFolders, isNoteFolder, customNotebook, documentSection,
  saveNoteFolder, noteFolderTargets, deleteNoteFolder, hasNoteHistory, noteVersions,
  noteSnapshot, captureNoteVersion, noteVersionContents,
  filesOf, saveTask, taskSnapshot,
  toggleTask, restoreTaskChecks, saveBill, billSnapshot, versions, captureVersion, cardMovement, cardStatementField } from './domain.mjs';

const app=document.querySelector('#app'), dialog=document.querySelector('#dialog'), mediaDialog=document.querySelector('#media-dialog');
const today=()=>dateKey(new Date());
const SpeechRecognition=window.SpeechRecognition||window.webkitSpeechRecognition;
const initialPage=pageFromHash();
const defaultFilter=page=>page==='tasks'?'open':'all';
const ctx={
  account:null, state:null, page:initialPage, team:0, selected:null, query:'',
  calendarDate:new Date(), calendarView:'month', day:null, filter:defaultFilter(initialPage), month:today().slice(0,7), billFilter:null, archive:false,
  statements:false, statementMonth:today().slice(0,7), statementFilter:null, statementDay,
  noteSection:'quick', noteDraft:'', recording:false, canDictate:!!SpeechRecognition,
  noteFolder:'', noteTabs:[], folderDraft:null, noteEdit:null,
  noteCollapsed:(id)=>readNotePreference(notePreferenceKey('collapsed',ctx.noteSection,id))==='1',
  ai:{ conversations:[], turns:[], thread:'', draft:'', file:null },
  status:'正在同步', syncFailed:false,
};
let workspace, qrController, qrTimer, syncTimer, toastTimer, aiTimer, formHandler;
let noteRecorder, previewObserver, dialogPreviewObserver, editorRecord, historyFiles;
let login={ loading:true, message:'正在获取登录二维码…' };
let composing=false;
const media=new Map();
const noteEdits=new Map();
const notePreferences=new Map();
ctx.noteTabTitle=uid=>{
  const draft=noteDraft(uid);
  const row=get(ctx.state,ctx.team,T.note,uid);
  return draft?.title?.trim()|| (row&&!row.removed?noteTitle(row):'') || '未命名文档';
};
let noteListWidth=Number(readNotePreference('gxtodo-note-list-width'))||280;
let modalURL, mediaJob=0;

function pageFromHash() {
  const value=location.hash.slice(1);
  return Object.hasOwn(pages,value)?value:'tasks';
}

function notePreferenceKey(kind,...parts) {
  return 'gxtodo-note-'+kind+':'+JSON.stringify([ctx.account.server,ctx.account.id,ctx.team,...parts]);
}

function readNotePreference(key) {
  try { return localStorage.getItem(key); }
  catch { return notePreferences.get(key)??null; }
}

function writeNotePreference(key,value) {
  try {
    if (localStorage.getItem(key)===value) return;
    if (value===null) localStorage.removeItem(key);
    else localStorage.setItem(key,value);
  } catch {
    if (value===null) notePreferences.delete(key);
    else notePreferences.set(key,value);
  }
}

function noteDraft(uid,section=ctx.noteSection,team=ctx.team) {
  return noteEdits.get(JSON.stringify([team,section,uid]));
}

function saveNoteTabs() {
  if (ctx.noteSection==='quick'||!ctx.account) return;
  writeNotePreference(notePreferenceKey('tabs',ctx.noteSection),JSON.stringify(ctx.noteTabs));
}

function restoreNoteTabs(section=ctx.noteSection) {
  if (!ctx.account||!ctx.state||section==='quick') return [];
  let saved=[];
  try { saved=JSON.parse(readNotePreference(notePreferenceKey('tabs',section))||'[]'); }
  catch { saved=[]; }
  if (!Array.isArray(saved)) return [];
  const tabs=[...new Set(saved.filter(uid=>typeof uid==='string'&&uid))].filter(uid=>{
    if (noteDraft(uid,section)) return true;
    const row=get(ctx.state,ctx.team,T.note,uid);
    return !!row&&!row.removed&&!isNoteFolder(row)&&noteSection(row)===section;
  });
  if (JSON.stringify(tabs)!==JSON.stringify(saved)) {
    writeNotePreference(notePreferenceKey('tabs',section),JSON.stringify(tabs));
  }
  return tabs;
}

function captureNoteEditorState(draft=ctx.noteEdit) {
  const form=app.querySelector('#note-edit-form');
  if (!draft||!form||form.dataset.noteId!==draft.uid) return;
  draft.surfaceScrollTop=app.querySelector('.document-surface')?.scrollTop||0;
  const field=document.activeElement;
  if (!field||!form.contains(field)||!field.matches('input[name=name],textarea')) return;
  draft.activeField=field.name;
  if (field instanceof HTMLTextAreaElement) {
    draft.caret=noteCaret(draft,field);
    draft.selection=[field.selectionStart,field.selectionEnd];
    draft.fieldScrollTop=field.scrollTop;
  }
}

function restoreNoteEditorState(draft,focus=false) {
  if (!draft||ctx.noteEdit!==draft) return;
  const surface=app.querySelector('.document-surface');
  if (surface) surface.scrollTop=draft.surfaceScrollTop||0;
  if (!focus||!draft.activeField) return;
  const field=app.querySelector('#note-edit-form')?.elements.namedItem(draft.activeField);
  if (!field) return;
  field.focus({preventScroll:true});
  if (field instanceof HTMLTextAreaElement&&draft.selection) {
    field.setSelectionRange(...draft.selection);
    field.scrollTop=draft.fieldScrollTop||0;
  }
}

function activateNoteTab(uid,add=false) {
  captureNoteEditorState();
  if (add&&!ctx.noteTabs.includes(uid)) {
    ctx.noteTabs=[...ctx.noteTabs,uid];
    saveNoteTabs();
  }
  const row=get(ctx.state,ctx.team,T.note,uid), draft=noteDraft(uid);
  if ((!row||row.removed)&&!draft) return;
  ctx.selected=uid;
  ctx.noteEdit=draft||null;
  if (row&&!row.removed) ctx.noteFolder=noteParent(row);
  render();
  restoreNoteEditorState(draft,true);
}

function closeNoteTabNow(uid) {
  captureNoteEditorState();
  const index=ctx.noteTabs.indexOf(uid);
  if (index<0) return;
  ctx.noteTabs=ctx.noteTabs.filter(tab=>tab!==uid);
  saveNoteTabs();
  if (ctx.selected===uid) {
    const next=ctx.noteTabs[Math.min(index,ctx.noteTabs.length-1)]||null;
    ctx.selected=next;
    ctx.noteEdit=next?noteDraft(next)||null:null;
    const row=next&&get(ctx.state,ctx.team,T.note,next);
    if (row&&!row.removed) ctx.noteFolder=noteParent(row);
  }
  render();
  restoreNoteEditorState(ctx.noteEdit,true);
}

function closeNoteTab(uid) {
  const draft=noteDraft(uid);
  if (draft&&!draft.existing&&draft.dirty) {
    confirmAction('关闭未保存文档？','关闭此标签会丢弃这篇新文档的未保存内容。','关闭标签',()=>{
      clearDocumentImages(draft);
      noteEdits.delete(draft.key);
      closeNoteTabNow(uid);
    });
    return;
  }
  if (draft?.existing&&draft.dirty) {
    confirmAction('关闭文档标签？','未保存的修改会留在此浏览器草稿中；从左侧目录重新打开可继续编辑。','关闭标签',()=>closeNoteTabNow(uid));
    return;
  }
  if (draft) {
    clearDocumentImages(draft);
    noteEdits.delete(draft.key);
  }
  closeNoteTabNow(uid);
}

function rememberReadingPosition(body) {
  if (body?.dataset?.readingKey) {
    writeNotePreference(body.dataset.readingKey,body.scrollTop>0?String(body.scrollTop):null);
  }
}

function applyNoteListWidth() {
  const handle=app.querySelector('.notes-divider');
  if (!handle || !handle.offsetWidth) return;
  const grid=handle.parentElement;
  const maxWidth=Math.max(188,Math.min(620,grid.clientWidth-335));
  const width=Math.round(Math.max(188,Math.min(noteListWidth,maxWidth)));
  grid.style.setProperty('--notes-list-width',width+'px');
  handle.setAttribute('aria-valuemax',String(maxWidth));
  handle.setAttribute('aria-valuenow',String(width));
}

function refreshNoteOutline() {
  const panel=app.querySelector('.note-outline');
  if (!panel||!ctx.noteEdit) return;
  const docs=ctx.noteEdit.section!=='quick';
  const items=docs?markdownOutline(ctx.noteEdit.blocks):[];
  panel.outerHTML=noteOutlineMarkup(items,docs?'暂无 Markdown 标题':'速记没有 Markdown 大纲');
}

let noteResize=null;
app.addEventListener('pointerdown',event=>{
  const handle=event.target.closest('.notes-divider');
  if (!handle||event.button!==0||noteResize) return;
  event.preventDefault();
  noteResize={pointer:event.pointerId,x:event.clientX,width:Number(handle.getAttribute('aria-valuenow'))};
  app.setPointerCapture(event.pointerId);
});
app.addEventListener('pointermove',event=>{
  if (noteResize?.pointer!==event.pointerId) return;
  noteListWidth=Math.max(188,Math.min(620,noteResize.width+event.clientX-noteResize.x));
  applyNoteListWidth();
});
app.addEventListener('lostpointercapture',event=>{
  if (noteResize?.pointer!==event.pointerId) return;
  noteResize=null;
  persistNoteListWidth();
});
function persistNoteListWidth() {
  const visibleWidth=Number(app.querySelector('.notes-divider')?.getAttribute('aria-valuenow'));
  if (visibleWidth>=188) noteListWidth=visibleWidth;
  writeNotePreference('gxtodo-note-list-width',String(noteListWidth));
}
window.addEventListener('resize',applyNoteListWidth);
app.addEventListener('scrollend',event=>rememberReadingPosition(event.target),true);
window.addEventListener('pagehide',()=>rememberReadingPosition(app.querySelector('.document-body')));

function statementDayKey(account,card) {
  return `gxtodo-card-day:${JSON.stringify([account.server,account.id,card])}`;
}

function statementDay(card) {
  try {
    const day=Number(localStorage.getItem(statementDayKey(ctx.account,card)));
    if (Number.isInteger(day)&&day>=1&&day<=31) return day;
  } catch { /* The browser may disable persistent storage. */ }
  return null;
}
function notify(message) {
  const toast=document.querySelector('#toast');
  toast.textContent=message;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>{toast.textContent='';},4200);
}
function status(message,failed=false) {
  ctx.status=message;
  ctx.syncFailed=failed;
  const label=document.querySelector('#sync-status');
  if (label) label.textContent=message;
  document.querySelector('.sync-dot')?.classList.toggle('sync-error',failed);
}
function render({ bottom=false }={}) {
  if (composing) return;
  captureNoteEditorState();
  rememberReadingPosition(app.querySelector('.document-body'));
  const active=document.activeElement;
  const field=active?.matches('#search,#note-send textarea,#ai-send textarea') ? active.closest('form')?.id : null;
  const search=active?.id==='search';
  const draftField=active?.name && active.closest('#note-edit-form,#folder-form')
    ? [active.form.id,active.name,active.scrollTop,active.form.dataset.noteId] : null;
  const selection=active instanceof HTMLInputElement||active instanceof HTMLTextAreaElement
    ? [active.selectionStart,active.selectionEnd] : null;
  const navKey=active instanceof HTMLElement && app.contains(active) && active.matches(':focus-visible')
    ? { ...active.dataset } : null;
  const scrollIds=['note-messages','notes-list','ai-turns','year-month-grid','quadrant-1','quadrant-2','quadrant-3','quadrant-4'];
  const previousScroll=Object.fromEntries(scrollIds.map(id=>[id,document.getElementById(id)?.scrollTop||0]));
  const collapsed=[...app.querySelectorAll('details:not([open]):not([data-note-group]) > summary')].map(node=>node.textContent);
  app.innerHTML=ctx.account&&ctx.state?shell(ctx):signin(login);
  for (const summary of app.querySelectorAll('details:not([data-note-group]) > summary')) {
    if (collapsed.includes(summary.textContent)) summary.parentElement.open=false;
  }
  app.setAttribute('aria-busy',String(!ctx.account&&login.loading));
  if (ctx.account&&ctx.state) {
    applyNoteListWidth();
    for (const id of scrollIds) {
      const node=document.getElementById(id);
      if (!node) continue;
      if (node.classList.contains('document-body')) {
        const key=notePreferenceKey('reading',ctx.selected);
        node.dataset.readingKey=key;
        node.scrollTop=Number(readNotePreference(key))||0;
      } else node.scrollTop=bottom&&(id==='note-messages'||id==='ai-turns')?node.scrollHeight:previousScroll[id];
    }
    if (search||field||draftField) {
      const draftForm=draftField?document.getElementById(draftField[0]):null;
      const next=draftField&&(!draftField[3]||draftForm?.dataset.noteId===draftField[3])?draftForm?.elements.namedItem(draftField[1]):
        search?document.querySelector('#search'):document.querySelector('#'+field+' textarea');
      next?.focus({ preventScroll:true });
      if (next && selection && selection[0]!==null) next.setSelectionRange(...selection);
      if (next && draftField) next.scrollTop=draftField[2];
    } else if (navKey?.act) {
      [...app.querySelectorAll('[data-act]')].find(node=>Object.entries(navKey).every(([key,value])=>node.dataset[key]===value))
        ?.focus({ preventScroll:true });
    }
    restoreNoteEditorState(ctx.noteEdit,false);
    schedulePreviews();
  } else if (login.qr) paintQR(login.qr);
}

function paintQR(value) {
  const qr=QrCode.encodeText(value,QrCode.Ecc.MEDIUM);
  const canvas=document.querySelector('#qr'), side=(qr.size+8)*5;
  canvas.width=canvas.height=side;
  const dc=canvas.getContext('2d');
  dc.fillStyle='#fff';dc.fillRect(0,0,side,side);
  dc.fillStyle='#161428';
  for (let y=0;y<qr.size;y++) for (let x=0;x<qr.size;x++) {
    if (qr.getModule(x,y)) dc.fillRect((x+4)*5,(y+4)*5,5,5);
  }
}

function stopLogin() {
  clearTimeout(qrTimer);
  qrController?.abort();
  qrController=null;
}

async function startLogin() {
  stopLogin();
  const controller=qrController=new AbortController();
  const {signal}=controller;
  login={ loading:true, message:'正在获取登录二维码…' };
  render();
  try {
    const data=await request('login',{},signal);
    if (signal.aborted) return;
    const expires=Date.now()+data.duration*1000;
    login={ ...data, loading:false, message:'扫码后，请核对手机上的数字。' };
    render();
    const poll=async()=>{
      if (signal.aborted) return;
      if (Date.now()>=expires) {
        login={ loading:false, message:'二维码已过期，点击刷新后再扫码。' };
        render();
        return;
      }
      try {
        const result=await request('login/poll',{},signal);
        if (!signal.aborted&&result.account) { await signIn(result.account); return; }
      } catch (error) {
        if (signal.aborted) return;
        if (error.code==='410') {
          login={loading:false,message:error.message};
          render();return;
        }
        const label=document.querySelector('.login-status');
        if (label) label.textContent='连接暂时中断，正在重试。';
      }
      if (!signal.aborted) qrTimer=setTimeout(poll,2100);
    };
    qrTimer=setTimeout(poll,1500);
  } catch (error) {
    if (signal.aborted) return;
    login={ loading:false, message:error.message };
    render();
  }
}

async function signIn(account) {
  stopLogin();
  ctx.account=account;
  ctx.team=Number(account.personal);
  status('正在同步');
  const local=workspace=new Workspace(account,()=>{
    if (workspace!==local) return;
    ctx.state=local.state;
    if (!ctx.state.spaces.some(space=>Number(space.id)===ctx.team)) ctx.team=account.personal;
    render();
  });
  await local.initialize();
  ctx.noteTabs=restoreNoteTabs(ctx.noteSection);
  if (ctx.page==='notes'&&ctx.noteSection!=='quick') {
    ctx.selected=ctx.noteTabs.at(-1)||null;
    ctx.noteEdit=ctx.selected?noteDraft(ctx.selected)||null:null;
  }
  render();
  restoreNoteEditorState(ctx.noteEdit,true);
  clearInterval(syncTimer);
  syncTimer=setInterval(sync,35_000);
  void sync();
  if (ctx.page==='ai') void loadConversations(true);
}

async function forgetAccount() {
  clearInterval(syncTimer);
  clearTimeout(aiTimer);
  workspace?.stop();
  workspace=null;
  if (noteRecorder?.state==='recording') noteRecorder.stop();
  previewObserver?.disconnect();
  dialogPreviewObserver?.disconnect();
  for (const value of media.values()) if (value.url) URL.revokeObjectURL(value.url);
  media.clear();
  for (const draft of noteEdits.values()) clearDocumentImages(draft);
  noteEdits.clear();
  if (mediaDialog.open) mediaDialog.close();
  if (dialog.open) dialog.close();
  Object.assign(ctx,{ account:null, state:null, selected:null, query:'', noteDraft:'', noteFolder:'', noteTabs:[], folderDraft:null, noteEdit:null, recording:false,
    statements:false,statementMonth:today().slice(0,7),statementFilter:null,
    ai:{ conversations:[], turns:[], thread:'', draft:'', file:null } });
  await startLogin();
}

async function sync() {
  if (!workspace || workspace.busy) return;
  const local=workspace;
  status('正在同步');
  try {
    await local.sync();
    if (workspace===local) status('已同步');
  } catch (error) {
    if (workspace!==local) return;
    if (error.status===401) {
      notify('登录已失效，本机尚未同步的改动会保留');
      void forgetAccount();
    } else status(navigator.onLine?'等待重试':'离线 · 本机已保存',true);
  }
}

async function edit(action, files, { bottom=false }={}) {
  await workspace.edit(action,files);
  status('本机已保存');
  if (bottom) render({ bottom:true });
  setTimeout(sync,200);
}

const tableFor=()=>ctx.page==='notes'?T.note:ctx.page==='bills'?T.bill:T.task;
const record=(uid=ctx.selected,table=tableFor())=>get(ctx.state,ctx.team,table,uid);
const whenLocal=seconds=>seconds?dateKey(new Date(seconds*1000))+'T'+clock(new Date(seconds*1000)):'';
const options=(pairs,selected)=>pairs.map(([value,label])=>`<option value="${h(value)}" ${String(value)===String(selected)?'selected':''}>${h(label)}</option>`).join('');
const field=(label,input,wide=false)=>`<label class="field ${wide?'span':''}"><span>${label}</span>${input}</label>`;
const input=(name,value='',extra='')=>`<input name="${name}" value="${h(value)}" ${extra}>`;
const textarea=(name,value='',rows=3,extra='')=>`<textarea name="${name}" rows="${rows}" ${extra}>${h(value)}</textarea>`;
const select=(name,values,selected)=>`<select name="${name}">${options(values,selected)}</select>`;
const check=(name,label,value)=>`<label class="field-check"><input type="checkbox" name="${name}" ${value?'checked':''}>${label}</label>`;
const splitLines=value=>String(value||'').split('\n').map(line=>line.trim()).filter(Boolean);

function refreshCardOption(form) {
  const checkbox=form.elements.namedItem(cardStatementField);
  if (!checkbox) return;
  const values=Object.fromEntries(['type','name','channel','party'].map(key=>[key,form.elements.namedItem(key).value]));
  values[cardStatementField]=checkbox.dataset.choice;
  const entry=cardMovement(values);
  checkbox.closest('.statement-option').hidden=!entry;
  checkbox.disabled=!entry;
  checkbox.checked=entry?.included??false;
}

function openDialog(title,body,handler=null,submitLabel='保存') {
  editorRecord=null;
  historyFiles=null;
  dialogPreviewObserver?.disconnect();
  formHandler=handler;
  dialog.innerHTML=`<div class="dialog-head"><h2 id="dialog-title">${h(title)}</h2>
    <button class="icon-button" type="button" data-act="close" aria-label="关闭">${icon('close',18)}</button></div>
    ${handler?`<form id="modal-form"><div class="dialog-body">${body}</div><div class="error-text" role="alert"></div>
    <div class="modal-actions">${action('取消','close',null)}<button type="submit" class="button primary">${h(submitLabel)}</button></div></form>`:
    `<div class="dialog-body">${body}</div>`}`;
  dialog.setAttribute('aria-labelledby','dialog-title');
  if (!dialog.open) dialog.showModal();
}

function editor(existing,rank=1) {
  const table=existing?.table||tableFor();
  if (table===T.note) { openNoteEditor(existing); return; }
  const team=ctx.team, account=ctx.account, uid=existing?.uid||id(table);
  const title=table===T.bill?'账单':'任务';
  let current, body;
  if (table===T.task) {
    current=existing?taskSnapshot(ctx.state,existing,account.id):{ rank, alert:0, reminderMode:'both',repeat:0 };
    const attachments=existing?filesOf(ctx.state,existing):[];
    body=`<div class="form-grid">
      ${field('任务名称',input('name',current.name,'maxlength="500" required autofocus'),true)}
      ${field('开始',input('start',current.start?whenLocal(current.start):ctx.day?ctx.day+'T09:00':'','type="datetime-local"'))}
      ${field('结束',input('end',whenLocal(current.end),'type="datetime-local"'))}
      ${check('allDay','全天',current.allDay)}
      ${field('优先级',select('rank',priorities.map((label,i)=>[i+1,label]),current.rank))}
      ${field('提醒',select('alert',reminders,current.alert))}
      ${field('提醒方式',select('reminderMode',[['both','闹钟和系统推送'],['alarm','闹钟'],['notification','系统推送']], current.reminderMode))}
      ${field('重复',select('repeat',repeatNames.map((label,i)=>[i,label]),current.repeat))}
      ${field('备注',textarea('remark',current.remark,3,'maxlength="12000"'),true)}
      <details><summary>子任务、标签与复盘</summary>
      ${field('子任务（每行一条）',textarea('children',current.children?.join('\n'),3))}
      ${field('标签（每行一个）',textarea('tags',current.tags?.join('\n'),2))}
      ${field('复盘',textarea('review',current.review,2,'maxlength="12000"'))}</details>
      ${fileFields(attachments)}</div>`;
  } else {
    current=existing?billSnapshot(ctx.state,existing):{ date:today(),type:'expense',currency:'CNY',channel:'支付宝',party:'支付宝余额',
      include_in_totals:1,include_in_party_stats:1 };
    const attachments=existing?filesOf(ctx.state,existing):[];
    const custom=list(ctx.state,team,T.option);
    const channels=['支付宝','微信','美团支付','抖音支付','银联云闪付','工行卡','建行卡','工行信用卡','建行信用卡','农行信用卡','招行卡','GooglePay','PayPal'];
    const parties=['支付宝余额','微信余额','工行卡','建行卡','工行信用卡','建行信用卡','农行信用卡','招行卡'];
    for (const option of custom) (option.data.kind==='channel'?channels:parties).push(option.data.name);
    body=`<div class="form-grid">
      ${field('事项',input('name',current.name,'maxlength="500" required autofocus'),true)}
      ${field('日期',input('date',current.date,'type="date" required'))}
      ${field('类型',select('type',Object.entries(billTypes),current.type))}
      ${field('金额',input('amount',current.amount,'inputmode="decimal" maxlength="49" required'))}
      ${field('币种',select('currency',[...new Set(['CNY','USD','HKD','EUR','JPY','GBP','SGD','AUD','CAD','KRW','TWD',current.currency])].map(code=>[code,code==='CNY'?'CNY · 人民币':code]),current.currency))}
      ${field('途径',input('channel',current.channel,'list="channels" maxlength="100" required')+datalist('channels',channels))}
      ${field('支出方 / 收入方',input('party',current.party,'list="parties" maxlength="100" required')+datalist('parties',parties))}
      ${check('include_in_totals','计入总支出／总收入',Number(current.include_in_totals))}
      ${check('include_in_party_stats',current.type==='income'?'计入收入统计':'计入支出统计',Number(current.include_in_party_stats))}
      <div class="statement-option" hidden><label class="field-check"><input type="checkbox" name="${cardStatementField}"
        data-choice="${h(current[cardStatementField]??'')}">计入信用卡账单</label></div>
      ${field('地点',input('location',current.location,'maxlength="200"'),true)}
      ${field('备注',textarea('remark',current.remark,3,'maxlength="12000"'),true)}
      ${fileFields(attachments)}</div>`;
  }
  openDialog((existing?'编辑':'新建')+title,body,async(form)=>{
    const fields=new FormData(form);
    const cardOption=form.elements.namedItem(cardStatementField);
    const cardChoice=cardOption?.dataset.changed&&!cardOption.disabled?Number(fields.has(cardStatementField)):null;
    const files=fields.getAll('files').filter(file=>file instanceof File&&file.size>0);
    const attachmentTable=table===T.task?T.taskFile:T.billFile;
    const staged=await stageFiles(files,attachmentTable);
    await edit(state=>{
        const latest=get(state,team,table,uid);
        if (latest&&!versions(state,latest).length) captureVersion(state,account.id,latest);
        let saved;
        if (table===T.task) {
          const allDay=fields.has('allDay');
          const start=parseSchedule(fields.get('start'),allDay?'00:00':null,current.start);
          const end=start?((fields.get('end')?parseSchedule(fields.get('end'),allDay?'23:59':null,current.end)+(allDay?59:0):0)||
            (allDay?parseSchedule(String(fields.get('start')).slice(0,10),'23:59')+59:start+3600)):0;
          saved=saveTask(state,account.id,team,uid,{ ...current, name:String(fields.get('name')), rank:Number(fields.get('rank')),
            start, end, allDay, repeat:Number(fields.get('repeat')), alert:Number(fields.get('alert')),
            reminderMode:String(fields.get('reminderMode')), remark:String(fields.get('remark')||''),
            review:String(fields.get('review')||''),children:splitLines(fields.get('children')),tags:splitLines(fields.get('tags')),
          },account.personal);
        } else {
          const data=Object.fromEntries([...fields].filter(([key])=>!['detach','files'].includes(key)));
          const patch={ ...current, ...data, include_in_totals:fields.has('include_in_totals')?1:0,
            include_in_party_stats:fields.has('include_in_party_stats')?1:0,
            ...(data.location===current.location?{}:{latitude:'',longitude:''}) };
          delete patch[cardStatementField];
          if (cardChoice!==null) patch[cardStatementField]=cardChoice;
          saved=saveBill(state,account.id,team,uid,patch);
        }
        for (const file of filesOf(state,saved)) if (fields.getAll('detach').includes(file.uid)) {
          put(state,account.id,team,attachmentTable,file.uid,{ detached:1 });
        }
        addFiles(state,staged,account,saved,attachmentTable);
        captureVersion(state,account.id,saved);
    },staged);
    if (table===T.bill) {
      ctx.month=String(fields.get('date')).slice(0,7);
      ctx.archive=ctx.month!==today().slice(0,7);
      ctx.billFilter=null;
    }
    if (table===T.task&&!existing&&ctx.page==='tasks'&&ctx.filter==='done') ctx.filter='open';
    ctx.selected=ctx.statements&&table===T.bill&&!existing?null:uid;
    render();
    notify('已保存到本机');
  },existing?'保存':'创建');
  if (table===T.bill) refreshCardOption(dialog.querySelector('#modal-form'));
  editorRecord=existing;
  if (existing) dialogPreviewObserver=observePreviews(dialog,existing);
}

function datalist(id,values) {
  return `<datalist id="${id}">${[...new Set(values.filter(Boolean))].map(value=>`<option value="${h(value)}"></option>`).join('')}</datalist>`;
}
function fileFields(files) {
  return `<section class="editor-attachments"><h3>附件</h3>
    ${files.length?`<div class="editor-files">${files.map(file=>`<div>${attachmentRow(file)}
      <label class="field-check"><input type="checkbox" name="detach" value="${h(file.uid)}">保存时移除</label></div>`).join('')}</div>`:''}
    ${field('添加图片、音频或文件','<input name="files" type="file" multiple>',true)}</section>`;
}
function parseSchedule(value,override,previous) {
  if (!value) return 0;
  if (!override && previous && whenLocal(previous)===value) return previous;
  const at=new Date(override ? String(value).slice(0,10)+'T'+override : value).getTime();
  if (!Number.isFinite(at)) throw new Error('计划时间无效');
  return Math.floor(at/1000);
}

async function migrationRows(row,entries) {
  return Promise.all(entries.filter(entry=>entry.legacy).map(async entry=>
    ({...entry,uid:'50-'+await digest(`${row.team}:${row.uid}:${entry.legacy}`)})));
}
function migrate(state,opened,current,migration,accountID) {
  if (!current || Number(current.data.conversation_version)) return;
  if (current.data.name!==opened?.data.name || current.data.attachments!==opened?.data.attachments) {
    throw new Error('便签已更新，请重新打开再编辑');
  }
  for (const entry of migration) put(state,accountID,current.team,T.entry,entry.uid,{ ...entry.data,note_id:current.uid });
}

function documentBlocks(entries) {
  const blocks=[];
  for (const original of entries) {
    const {kind,content}=original.data;
    if (kind!=='text'&&blocks.at(-1)?.kind!=='text') blocks.push({kind:'text',content:''});
    blocks.push({kind,original,content:content??''});
  }
  if (blocks.at(-1)?.kind!=='text') blocks.push({kind:'text',content:''});
  return blocks;
}

function openNoteEditor(existing) {
  const team=ctx.team, section=ctx.noteSection;
  captureNoteEditorState();
  const uid=existing?.uid||id(T.note), key=JSON.stringify([team,section,uid]);
  let draft=noteEdits.get(key);
  if (!draft) {
    const entries=existing?noteEntries(ctx.state,existing):[];
    draft={ key, team, section, existing, uid, entries, blocks:documentBlocks(entries),
      title:existing?noteTitle(existing):'', parent:existing?noteParent(existing):ctx.noteFolder };
    noteEdits.set(key,draft);
  }
  if (section!=='quick'&&!ctx.noteTabs.includes(uid)) {
    ctx.noteTabs=[...ctx.noteTabs,uid];
    saveNoteTabs();
  }
  ctx.selected=existing?.uid||null;
  if (section!=='quick') ctx.selected=uid;
  ctx.noteEdit=draft;
  render();
  document.querySelector(existing&&section!=='quick'?'#note-edit-form textarea':'#note-edit-form [name=name]')?.focus();
}

function clearDocumentImages(draft) {
  for (const {url} of draft.blocks) if (url) URL.revokeObjectURL(url);
}

function addDocumentImages(draft, files, caret=draft.caret) {
  const images=files.filter(file=>file.type.startsWith('image/'));
  if (!images.length) return;
  if (images.some(file=>!file.size||file.size>100*1024*1024)) {
    notify('图片必须非空，单文件上限 100 MB');
    return;
  }
  const block=draft.blocks.includes(caret?.block)?caret.block:draft.blocks.findLast(block=>block.kind==='text');
  const offset=caret?.block===block?Math.min(block.content.length,caret.offset):block.content.length;
  const index=draft.blocks.indexOf(block);
  const additions=images.map(file=>({kind:'image',file,url:URL.createObjectURL(file)}));
  draft.dirty=true;
  let next=block;
  if (offset===0) {
    draft.blocks.splice(index,0,...additions);
  } else {
    next={kind:'text',content:block.content.slice(offset)};
    block.content=block.content.slice(0,offset);
    draft.blocks.splice(index+1,0,...additions,next);
  }
  draft.preview=false;
  render();
  const field=document.getElementById('note-edit-form')?.elements.namedItem('body'+draft.blocks.indexOf(next));
  field?.focus({preventScroll:true});
  field?.setSelectionRange(0,0);
  draft.caret={block:next,offset:0};
}

function noteCaret(draft,field) {
  return {block:draft.blocks[Number(field.name.slice(4))],offset:field.selectionStart};
}

function saveDocumentBlocks(state,account,saved,draft,staged,migration) {
  const {team,uid,blocks}=draft;
  const effective=blocks.filter(block=>block.original||block.file||block.content);
  const first=effective.findIndex(block=>block.original);
  let time=first<0?Date.now()-1:Math.max(0,(Number(effective[first].original.data.entry_at)||0)-first-1);
  let inserting=false;
  let fileIndex=0;
  const keys=new Map();
  for (const block of effective) {
    const {original,kind,content,file}=block;
    if (!original) {
      inserting=true;
      time++;
      if (file) {
        const part=staged[fileIndex++];
        addFiles(state,[{...part,data:{...part.data,entry_at:time}}],account,saved,T.entry);
        keys.set(block,part.uid);
      } else {
        const key=id(T.entry);
        put(state,account.id,team,T.entry,key,{note_id:uid,kind,content,entry_at:time});
        keys.set(block,key);
      }
      continue;
    }
    const key=original.uid||migration.find(row=>row.legacy===original.legacy)?.uid;
    const previous=get(state,team,T.entry,key);
    const changeContent=kind==='text'&&String(original.data.content??'')!==content;
    if (!previous||previous.removed) {
      if (changeContent||inserting) throw new Error('正文已在另一台设备更新，请取消后重新打开');
      continue;
    }
    const at=Number(previous.data.entry_at)||0;
    keys.set(block,key);
    const position=inserting?Math.max(time+1,at):at;
    if (changeContent&&previous.data.content!==original.data.content&&previous.data.content!==content) {
      throw new Error('正文已在另一台设备更新，请取消后重新打开');
    }
    if (changeContent||position!==at) put(state,account.id,team,T.entry,key,{
      ...(changeContent?{content}:{}),...(position!==at?{entry_at:position}:{}),
    });
    if (at>time) inserting=false;
    time=position;
  }
  return keys;
}

async function saveNoteEdit(draft,keepEditing=false) {
  const local=workspace, account=ctx.account, {team,section,uid,existing,entries,parent}=draft;
  const name=draft.title.trim();
  if (!name) throw new Error('请输入便签标题');
  const staged=await stageFiles(draft.blocks.filter(block=>block.file).map(({file})=>file),T.entry);
  const migration=existing?await migrationRows(existing,entries):[];
  if (local!==workspace) throw new Error('登录状态已变更');
  let saved, savedEntries, savedKeys;
  await edit(state=>{
    const latest=get(state,team,T.note,uid);
    if (existing&&(!latest||latest.removed)) throw new Error('便签已删除');
    const before=latest&&hasNoteHistory(section)?noteSnapshot(state,latest):null;
    const beforeTime=before?noteEntries(state,latest).reduce((time,entry)=>
      Math.max(time,utcDate(entry.data.updated_at).getTime()||0),
      utcDate(latest.data.updated_at||latest.data.created_at).getTime()||0):0;
    if (latest&&staged.length) {
      const order=rows=>rows.map(row=>[row.uid||row.legacy,Number(row.data.entry_at)]);
      if (JSON.stringify(order(noteEntries(state,latest)))!==JSON.stringify(order(entries))) {
        throw new Error('文档顺序已在另一台设备更新，请取消后重新打开');
      }
    }
    const legacy=latest&&!Number(latest.data.conversation_version);
    if (legacy) migrate(state,existing,latest,migration,account.id);
    const patch={conversation_version:1};
    if (!existing||legacy||name!==noteTitle(existing)) {
      if (latest&&!legacy&&noteTitle(latest)!==noteTitle(existing)&&noteTitle(latest)!==name) {
        throw new Error('标题已在另一台设备更新，请取消后重新打开');
      }
      Object.assign(patch,{name,title:name});
    }
    if (!existing||legacy) Object.assign(patch,{attachments:'[]',status:0});
    if ((!existing&&section!=='quick')||(customNotebook(section)&&parent!==noteParent(existing))) {
      if (parent&&!noteFolders(state,team,section).some(folder=>folder.uid===parent)) throw new Error('目录已失效，请重新选择');
      if (existing&&noteParent(latest)!==noteParent(existing)&&noteParent(latest)!==parent) {
        throw new Error('目录已在另一台设备修改，请取消后重新打开');
      }
      patch.notebook_section=documentSection(section,parent);
    }
    saved=put(state,account.id,team,T.note,uid,patch);
    if (section!=='quick') savedKeys=saveDocumentBlocks(state,account,saved,draft,staged,migration);
    if (hasNoteHistory(section)) {
      const after=noteSnapshot(state,saved);
      if (before!==after) {
        if (before) captureNoteVersion(state,account.id,saved,before,'修改前',beforeTime||Date.now());
        captureNoteVersion(state,account.id,saved,after,latest?'保存':'创建');
      }
    }
    if (keepEditing) savedEntries=noteEntries(state,saved);
  },staged);
  if (local!==workspace) return;
  clearDocumentImages(draft);
  noteEdits.delete(draft.key);
  const savedParent=noteParent(saved);
  if (keepEditing) {
    Object.assign(draft,{key:JSON.stringify([team,section,uid]),existing:saved,entries:savedEntries,
      title:noteTitle(saved),parent:savedParent,blocks:documentBlocks(savedEntries),caret:null});
    noteEdits.set(draft.key,draft);
  }
  if (ctx.noteEdit===draft) {
    Object.assign(ctx,{noteEdit:keepEditing?draft:null,selected:uid,noteFolder:savedParent});
    if (!existing||noteParent(existing)!==savedParent) revealNoteFolder(savedParent);
  }
  notify('便签已保存');
  return savedKeys;
}

function createFolderEditor() {
  const current=noteFolders(ctx.state,ctx.team,ctx.noteSection).find(folder=>folder.uid===ctx.noteFolder);
  ctx.folderDraft={name:'',parent:current&&current.depth<3?current.uid:''};
  render();
  document.querySelector('#folder-form [name=name]')?.focus();
}

function revealNoteFolder(uid) {
  if (!uid) return;
  const folders=new Map(noteFolders(ctx.state,ctx.team,ctx.noteSection).map(folder=>[folder.uid,folder.parent]));
  while (uid && folders.has(uid)) {
    writeNotePreference(notePreferenceKey('collapsed',ctx.noteSection,'folder:'+uid),null);
    uid=folders.get(uid);
  }
}

async function submitFolder(draft) {
  const account=ctx.account.id, {team,noteSection:section}=ctx;
  const uid=id(T.note);
  await edit(state=>saveNoteFolder(state,account,team,section,uid,draft.name,draft.parent));
  if (ctx.folderDraft===draft) {
    Object.assign(ctx,{folderDraft:null,noteFolder:uid});
    revealNoteFolder(uid);
  }
  render();
}

async function updateFolder(uid,parent,name) {
  const {account,team,noteSection:section}=ctx;
  await edit(state=>{
    const folder=noteFolders(state,team,section).find(folder=>folder.uid===uid);
    if (!folder) throw new Error('目录已失效');
    saveNoteFolder(state,account.id,team,section,uid,name??folder.name,parent);
  });
  if (ctx.account===account&&ctx.team===team&&ctx.noteSection===section) {
    ctx.noteFolder=uid;
    revealNoteFolder(uid);
    render();
  }
}

function manageFolder(uid) {
  const folders=noteFolders(ctx.state,ctx.team,ctx.noteSection);
  const folder=folders.find(folder=>folder.uid===uid);
  if (!folder) return;
  const targets=[['','根目录'],...noteFolderTargets(folders,uid).map(item=>[item.uid,item.path])];
  openDialog('管理目录',`<div class="form-grid">
    ${field('目录名称',input('name',folder.name,'maxlength="100" required autofocus'),true)}
    ${field('上级目录',select('parent',targets,folder.parent),true)}
    <button type="button" class="button ghost" data-act="folder-delete" data-id="${h(uid)}">删除目录</button>
    </div>`,async form=>{
      const values=new FormData(form);
      await updateFolder(uid,String(values.get('parent')),String(values.get('name')));
    });
}

function confirmFolderDelete(uid) {
  const {account,team,noteSection:section}=ctx;
  const folder=noteFolders(ctx.state,team,section).find(item=>item.uid===uid);
  if (!folder) return;
  confirmAction('删除目录',`删除「${folder.name}」？其中的文档和子目录会移到上一级。`,'删除',async()=>{
    let parent;
    await edit(state=>{parent=deleteNoteFolder(state,account.id,team,section,uid);});
    if (ctx.account!==account||ctx.team!==team||ctx.noteSection!==section) return;
    if (ctx.noteFolder===uid) ctx.noteFolder=parent;
    if (ctx.noteEdit?.parent===uid) ctx.noteEdit.parent=parent;
    if (ctx.folderDraft?.parent===uid) ctx.folderDraft.parent=parent;
    writeNotePreference(notePreferenceKey('collapsed',section,'folder:'+uid),null);
    revealNoteFolder(parent);
    render();
    notify('目录已删除');
  });
}

async function sendNote(note,text,files=[]) {
  if (!text.trim() && !files.length) return;
  if (!note) throw new Error('请先打开一条速记');
  const account=ctx.account;
  const staged=await stageFiles(files,T.entry);
  const migration=await migrationRows(note,noteEntries(ctx.state,note));
  await edit(state=>{
    const latest=get(state,note.team,T.note,note.uid);
    if (!latest || latest.removed) throw new Error('便签已删除');
    if (!Number(latest.data.conversation_version)) {
      migrate(state,note,latest,migration,account.id);
      const name=noteTitle(latest);
      put(state,account.id,note.team,T.note,note.uid,{ name,title:name, conversation_version:1, attachments:'[]' });
    }
    if (text.trim()) put(state,account.id,note.team,T.entry,id(T.entry),{ note_id:note.uid,kind:'text',content:text.trim(),entry_at:Date.now() });
    addFiles(state,staged,account,note,T.entry);
  },staged);
  if (ctx.selected===note.uid) {
    if (text.trim()) ctx.noteDraft='';
    render({ bottom:true });
  }
}

function confirmAction(title,text,button,handler) {
  openDialog(title,`<p>${h(text)}</p>`,handler,button);
}

function showVersions(row) {
  if (!row) return;
  if (row.table===T.note) {
    const items=noteVersions(ctx.state,row);
    openDialog('历史版本',items.length?`<div class="versions">${items.map(item=>
      `<div class="version-row"><div><strong>${historyTime(item)}</strong><br><small>${h(item.data.action)}</small></div>
      <button type="button" class="button secondary" data-act="note-version" data-id="${h(item.uid)}">查看</button></div>`
    ).join('')}</div>`:'<p>暂无历史版本。保存修改后会记录版本。</p>');
    return;
  }
  const items=versions(ctx.state,row);
  openDialog('历史版本',items.length?`<div class="versions">${items.map(item=>{
    let snapshot;
    try { snapshot=JSON.parse(item.data.snapshot); } catch {}
    return `<div class="version-row"><div><strong>${h(snapshot?.name||item.data.action)}</strong><br>
      <small>${h(whenText(Number(item.data.version_at)))} · ${h(item.data.action)}</small></div>
      <button class="button secondary" data-act="restore-version" data-record="${h(row.uid)}" data-id="${h(item.uid)}" ${snapshot?'':'disabled'}>还原</button></div>`;
  }).join('')}</div>`:'<p>暂无历史版本。</p>');
}

function historyTime(version) {
  const at=new Date(Number(version.data.version_at));
  return h(whenText(at)+':'+String(at.getSeconds()).padStart(2,'0'));
}

function showNoteVersion(row,id) {
  if (!row||row.table!==T.note) return;
  const version=noteVersions(ctx.state,row).find(item=>item.uid===id);
  if (!version) return;
  const back=action('返回历史版本','versions','left','ghost');
  let snapshot;
  try { snapshot=JSON.parse(noteVersionContents(ctx.state,row,version)); } catch {}
  if (!Array.isArray(snapshot?.entries)) {
    openDialog('历史版本',back+'<p>这个版本尚未完整同步，请同步后再查看。</p>');
    return;
  }
  const headings=[], files=[];
  const body=snapshot.entries.map((data,index)=>{
    if (data.kind==='text') return `<div class="markdown">${markdown(data.content,headings)}</div>`;
    const file={team:row.team,uid:version.uid+'-'+index,data,history:true};
    files.push(file);
    return attachmentRow(file);
  }).join('');
  openDialog(snapshot.name||'历史版本',`<div class="note-version-meta">${back}<small>${historyTime(version)}</small></div>
    <div class="note-version-body">${body||'<p>此版本无正文。</p>'}</div>`);
  historyFiles=files;
  dialogPreviewObserver=observePreviews(dialog,row,files);
}

async function restoreVersion(row, versionID) {
  const version=versions(ctx.state,row).find(item=>item.uid===versionID);
  if (!version) return;
  const snapshot=JSON.parse(version.data.snapshot);
  confirmAction('还原版本','当前内容会保留在历史版本中。','还原',async()=>{
    const account=ctx.account;
    await edit(state=>{
      const current=get(state,row.team,row.table,row.uid);
      captureVersion(state,account.id,current);
      let fields=snapshot;
      if (row.table===T.task&&row.team!==account.personal) {
        const {alert,reminderMode}=taskSnapshot(state,current,account.id);
        fields={...snapshot,alert,reminderMode};
      }
      const restored=row.table===T.task?saveTask(state,account.id,row.team,row.uid,fields,account.personal):
        saveBill(state,account.id,row.team,row.uid,snapshot);
      if (row.table===T.task&&row.team===account.personal) restoreTaskChecks(state,account.id,restored,snapshot);
      for (const file of filesOf(state,restored,true)) put(state,account.id,row.team,file.table,file.uid,
        { detached:snapshot.attachments?.includes(file.uid)?0:1 });
      captureVersion(state,account.id,restored,'还原版本');
    });
    notify('已还原版本');
  });
}

function deleteRecord(row) {
  if (!row) return;
  const note=row.table===T.note;
  confirmAction(note?'删除便签':'移到回收站',note?'删除《'+noteTitle(row)+'》及其内容？':'将《'+row.data.name+'》移到回收站？',
    note?'删除':'移到回收站',async()=>{
      await edit(state=>{
        const current=get(state,row.team,row.table,row.uid);
        if (!current||current.removed) return;
        if (note) for (const item of noteEntries(state,current)) {
          if (item.uid) remove(state,item);
        } else captureVersion(state,ctx.account.id,current,'删除');
        remove(state,current);
      });
      if (note&&ctx.noteSection!=='quick'&&ctx.noteTabs.includes(row.uid)) {
        const draft=noteDraft(row.uid);
        if (draft) {clearDocumentImages(draft);noteEdits.delete(draft.key);}
        if (ctx.noteEdit===draft) ctx.noteEdit=null;
        closeNoteTabNow(row.uid);
      } else {ctx.selected=null;render();}
    });
}

function schedulePreviews() {
  previewObserver?.disconnect();
  const row=record();
  if (row) previewObserver=observePreviews(app,row);
}
function observePreviews(root,parent,files=recordFiles(parent)) {
  const observer=new IntersectionObserver(entries=>{
    for (const entry of entries) if (entry.isIntersecting) {
      observer.unobserve(entry.target);
      const file=files.find(file=>(file.uid||file.legacy)===entry.target.dataset.preview);
      if (file) void fillPreview(entry.target,file);
    }
  });
  for (const node of root.querySelectorAll('[data-preview]')) observer.observe(node);
  return observer;
}
const imageType=/^image\/(?:png|jpeg|gif|webp|avif|bmp|heic|heif)$/i;
const audioType=/^audio\/(?:wav|mpeg|mp4|ogg|webm|aac|x-wav|x-m4a)$/i;
function elementFor(blob,url) {
  if (imageType.test(blob.type)) {
    const item=new Image();item.alt='附件图片';item.src=url;return item;
  }
  if (audioType.test(blob.type)) {
    const item=document.createElement('audio');item.controls=true;item.preload='metadata';item.src=url;return item;
  }
  return null;
}
async function previewBlob(blob) {
  if (imageType.test(blob.type)||audioType.test(blob.type)) return blob;
  // Older file attachments may have a generic MIME type. Only enable inline
  // display when the bytes identify a supported passive image format.
  const bytes=new Uint8Array(await blob.slice(0,16).arrayBuffer());
  const head=new TextDecoder('latin1').decode(bytes);
  const type=bytes[0]===137&&head.slice(1,8)==='PNG\r\n\x1a\n'?'image/png':
    bytes[0]===255&&bytes[1]===216&&bytes[2]===255?'image/jpeg':
    /^GIF8[79]a/.test(head)?'image/gif':
    head.startsWith('RIFF')&&head.slice(8,12)==='WEBP'?'image/webp':'';
  return type?blob.slice(0,blob.size,type):blob;
}
async function fillPreview(node,row) {
  const local=workspace;
  if (!local) return;
  const key=[row.team,row.uid||row.legacy,row.data.media_id,row.data.client_media_id,row.data.sha256].join(':');
  const status=node.querySelector('.preview-status');
  let cached=media.get(key);
  if (!cached) {
    cached={ promise:local.file(row).then(previewBlob) };
    media.set(key,cached);
  }
  try {
    const blob=await cached.promise;
    if (workspace!==local || !node.isConnected) return;
    if (!cached.url) cached.url=URL.createObjectURL(blob);
    const element=elementFor(blob,cached.url);
    if (element instanceof HTMLImageElement) {
      const button=node.querySelector('.file-chip');
      element.alt='';
      button.prepend(element);
      button.classList.add('thumbnail-button');
      element.addEventListener('error',()=>{
        element.remove();button.classList.remove('thumbnail-button');
        status.textContent='此图片无法预览，可下载原文件';
      },{once:true});
    } else if (element) {
      node.prepend(element);
    } else if (row.data.kind==='image') {
      status.textContent='此图片格式无法预览，可下载原文件';
    }
  } catch (error) {
    if (media.get(key)===cached) media.delete(key);
    if (node.isConnected && workspace===local) status.textContent=error.message;
  }
}

function recordFiles(row) {
  return row.table===T.note?noteEntries(ctx.state,row).filter(item=>item.data.kind!=='text'):filesOf(ctx.state,row);
}

async function openMedia(button) {
  const row=dialog.contains(button)?editorRecord:record(), local=workspace;
  if (!local) return;
  const files=(dialog.contains(button)?historyFiles:null)??(row?recordFiles(row):[]);
  const file=files.find(item=>(item.uid||item.legacy)===button.dataset.id);
  if (!file) return;
  await showMedia(file.data.media_name||'附件',async()=>local.file(file));
}

async function showMedia(name, readFile) {
  const job=++mediaJob;
  if (modalURL) URL.revokeObjectURL(modalURL);
  modalURL=null;
  mediaDialog.innerHTML=`<div class="dialog-head"><h2 id="media-title">${h(name)}</h2>
    <button class="icon-button" type="button" data-act="close-media" aria-label="关闭预览">${icon('close',18)}</button></div>
    <div class="dialog-body"><div class="media-display" role="status">正在读取附件…</div></div>`;
  if (!mediaDialog.open) mediaDialog.showModal();
  try {
    const blob=await previewBlob(await readFile());
    if (job!==mediaJob||!mediaDialog.open) return;
    modalURL=URL.createObjectURL(blob);
    const display=mediaDialog.querySelector('.media-display'), preview=elementFor(blob,modalURL);
    display.replaceChildren();
    if (preview) display.append(preview);
    preview?.addEventListener('error',()=>{
      preview.remove();
      display.prepend('浏览器无法预览此附件。');
    },{once:true});
    const link=document.createElement('a');
    link.className='button secondary';link.download=name;link.href=modalURL;link.textContent='下载原文件';display.append(link);
  } catch (error) {
    if (job===mediaJob&&mediaDialog.open) mediaDialog.querySelector('.media-display').textContent=error.message;
  }
}

async function toggleRecording() {
  if (noteRecorder?.state==='recording') { noteRecorder.stop(); return; }
  const note=record(), local=workspace;
  if (!note || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder==='undefined') throw new Error('此浏览器无法录音');
  const stream=await navigator.mediaDevices.getUserMedia({audio:true});
  if (workspace!==local) { stream.getTracks().forEach(track=>track.stop()); return; }
  try {
    const mime=['audio/mp4','audio/ogg','audio/webm'].find(value=>MediaRecorder.isTypeSupported(value));
    const recorder=noteRecorder=new MediaRecorder(stream,mime?{mimeType:mime}:{});
    const chunks=[];
    recorder.ondataavailable=event=>{ if (event.data.size) chunks.push(event.data); };
    recorder.onstop=()=>{
      stream.getTracks().forEach(track=>track.stop());
      const type=recorder.mimeType.split(';')[0],ext=type==='audio/mp4'?'m4a':type==='audio/ogg'?'ogg':'webm';
      ctx.recording=false;
      render();
      if (workspace===local && chunks.length) {
        const file=new File(chunks,'录音.'+ext,{type});
        const compatible=type==='audio/webm'?encodeWave(file):Promise.resolve(file);
        void compatible.then(recording=>workspace===local&&sendNote(note,'',[recording])).catch(error=>notify(error.message));
      }
    };
    recorder.start();
    ctx.recording=true;
    render();
  } catch (error) {
    stream.getTracks().forEach(track=>track.stop());
    throw error;
  }
}

async function encodeWave(blob) {
  const context=new AudioContext({sampleRate:16000});
  try {
    const decoded=await context.decodeAudioData(await blob.arrayBuffer());
    const pcm=decoded.getChannelData(0);
    const buffer=new ArrayBuffer(44+pcm.length*2);
    const header=new DataView(buffer);
    for(const [offset,value] of [[0,'RIFF'],[8,'WAVE'],[12,'fmt '],[36,'data']]) {
      for(let i=0;i<value.length;i++) header.setUint8(offset+i,value.charCodeAt(i));
    }
    header.setUint32(4,buffer.byteLength-8,true);
    header.setUint32(16,16,true);
    header.setUint16(20,1,true);header.setUint16(22,1,true);
    header.setUint32(24,decoded.sampleRate,true);header.setUint32(28,decoded.sampleRate*2,true);
    header.setUint16(32,2,true);header.setUint16(34,16,true);
    header.setUint32(40,pcm.length*2,true);
    for(let i=0;i<pcm.length;i++)header.setInt16(44+i*2,Math.max(-32768,Math.min(32767,pcm[i]*32768)),true);
    return new File([buffer],'录音.wav',{type:'audio/wav'});
  } finally { await context.close(); }
}

function dictate(which) {
  if (!SpeechRecognition) return;
  const field=document.querySelector(which==='ai'?'#ai-send textarea':'#note-send textarea');
  if (!field) return;
  const voice=new SpeechRecognition();
  voice.lang='zh-CN';
  voice.onresult=event=>{
    const value=[...event.results].map(result=>result[0].transcript).join('');
    if (!field.isConnected) return;
    field.setRangeText(value,field.selectionStart,field.selectionEnd,'end');
    field.dispatchEvent(new Event('input',{bubbles:true}));
    field.focus();
  };
  voice.onerror=()=>notify('语音识别不可用，请检查麦克风和浏览器设置');
  voice.start();
  notify('正在听，请开始说话');
}

async function loadConversations(openLatest=false) {
  const local=workspace;
  try {
    const reply=await request('ai/list',{});
    if (workspace!==local) return;
    ctx.ai.conversations=Array.isArray(reply.data)?reply.data:[];
    if (openLatest && !ctx.ai.thread && ctx.ai.conversations[0]?.thread) await openThread(ctx.ai.conversations[0].thread);
    else if (ctx.page==='ai') render();
  } catch (error) { if (workspace===local && ctx.page==='ai') notify(error.message); }
}
async function openThread(thread, scroll=true) {
  const local=workspace;
  clearTimeout(aiTimer);
  if (ctx.ai.thread!==thread) {
    ctx.ai.thread=thread;ctx.ai.turns=[];ctx.ai.loading=true;render();
  }
  try {
    const reply=await request('ai/list',{thread});
    if (workspace!==local || ctx.ai.thread!==thread) return;
    const turns=Array.isArray(reply.data)?reply.data:[];
    const changed=JSON.stringify(turns)!==JSON.stringify(ctx.ai.turns);
    ctx.ai.turns=turns;
    ctx.ai.loading=false;
    if (ctx.page==='ai' && (changed||scroll)) render({bottom:scroll||changed});
    if (turns.some(turn=>['queued','running','processing'].includes(turn.state))) {
      aiTimer=setTimeout(()=>{if(ctx.page==='ai')void openThread(thread,false);},2400);
    }
  } catch (error) {
    if (workspace!==local||ctx.ai.thread!==thread) return;
    ctx.ai.loading=false;
    if (ctx.page==='ai') {render();notify(error.message);}
  }
}
const base64=async file=>new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve(String(reader.result).split(',')[1]);
  reader.onerror=()=>reject(reader.error);
  reader.readAsDataURL(file);
});
async function sendAI() {
  const local=workspace;
  if (ctx.ai.sending) return;
  const question=ctx.ai.draft.trim(), file=ctx.ai.file;
  if (!question&&!file) return;
  const thread=ctx.ai.thread ||= 'chat-'+crypto.randomUUID();
  const draft=ctx.ai.retry;
  const requestID=draft?.question===question&&draft.file===file ? draft.id : 'ask-'+crypto.randomUUID();
  ctx.ai.retry={question,file,id:requestID};
  ctx.ai.sending=true;render();
  try {
    await request('ai/send',{thread, question, request_id:requestID, timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...(file?{image:await base64(file)}:{})});
    if (workspace!==local) return;
    if (ctx.ai.draft.trim()===question) ctx.ai.draft='';
    if (ctx.ai.file===file) ctx.ai.file=null;
    ctx.ai.retry=null;
    if (ctx.ai.thread===thread) await openThread(thread);
    void loadConversations();
  } finally {
    if (workspace===local) {ctx.ai.sending=false;render({bottom:true});}
  }
}

function selectRow(uid) {
  if (ctx.page==='notes'&&ctx.noteSection!=='quick') {
    activateNoteTab(uid,true);
    if (matchMedia('(max-width: 940px)').matches) document.querySelector('.note-content')?.scrollIntoView({block:'nearest'});
    return;
  }
  if (ctx.selected!==uid && ctx.page==='notes') {
    captureNoteEditorState();
    ctx.noteDraft='';
    ctx.noteEdit=null;
    const note=record(uid,T.note);
    if (note) ctx.noteFolder=noteParent(note);
  }
  ctx.selected=uid;
  render({ bottom:ctx.page==='notes' });
  if (matchMedia('(max-width: 940px)').matches) {
    document.querySelector(ctx.page==='notes'?'.note-content':'.inspector')?.scrollIntoView({block:'nearest'});
  }
}

const minYear=1970, maxYear=9999;
function moveCalendar(year, month) {
  const target=new Date(year,month,1);
  if (target.getFullYear()<minYear||target.getFullYear()>maxYear) return;
  ctx.calendarDate=target;
  const day=Math.min(Number(ctx.day?.slice(8))||1,new Date(year,month+1,0).getDate());
  ctx.day=dateKey(new Date(year,month,day));
  ctx.selected=null;
  render();
}

function revealYearDay() {
  const grid=document.querySelector('#year-month-grid');
  const day=grid?.querySelector('.mini-day[aria-pressed="true"]');
  if (!day||grid.scrollHeight<=grid.clientHeight) return;
  const viewport=grid.getBoundingClientRect(), target=day.getBoundingClientRect();
  if (target.top<viewport.top) grid.scrollTop+=target.top-viewport.top-8;
  else if (target.bottom>viewport.bottom) grid.scrollTop+=target.bottom-viewport.bottom+8;
}

let wheelOffset=0, lastWheelAt=0, lastWheelMonthAt=-Infinity, lastWheelDirection=0;
app.addEventListener('wheel',event=>{
  if (ctx.page!=='timeline'||ctx.calendarView!=='month'||event.ctrlKey||event.metaKey||event.shiftKey||
      !event.target.closest?.('.calendar-days,.calendar-weekdays')||Math.abs(event.deltaY)<=Math.abs(event.deltaX)) return;
  event.preventDefault();
  const now=performance.now(), direction=Math.sign(event.deltaY);
  if (now-lastWheelAt>160||Math.sign(wheelOffset)!==direction) wheelOffset=0;
  lastWheelAt=now;
  if (direction===lastWheelDirection&&now-lastWheelMonthAt<180) return;
  wheelOffset+=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?window.innerHeight:1);
  if (Math.abs(wheelOffset)<24) return;
  wheelOffset=0;
  lastWheelDirection=direction;
  lastWheelMonthAt=now;
  moveCalendar(ctx.calendarDate.getFullYear(),ctx.calendarDate.getMonth()-direction);
},{passive:false});

async function interact(button) {
  const act=button.dataset.act, data=button.dataset;
  if (act==='close') { dialog.close();return; }
  if (act==='close-media') { mediaDialog.close();return; }
  if (act==='qr-refresh') { await startLogin();return; }
  if (!ctx.account || !ctx.state) return;
  switch(act) {
    case 'sync':await sync();break;
    case 'logout':
      confirmAction('退出登录','未同步的改动会保留在此浏览器中，下次登录同一账号后继续同步。','退出',async()=>{
        await request('logout',{});void forgetAccount();
      });break;
    case 'new':editor(undefined,Number(data.rank)||1);break;
    case 'select':selectRow(data.id);break;
    case 'edit':editor(record(data.id||ctx.selected));break;
    case 'clear-selection':ctx.selected=null;render();break;
    case 'delete':deleteRecord(record());break;
    case 'complete': {
      const row=record(data.id,T.task);
      if (row) await edit(state=>toggleTask(state,ctx.account.id,row,Number(data.time)||0));
      break;
    }
    case 'task-filter':ctx.filter=data.filter;render();break;
    case 'calendar-view':
      ctx.calendarView=data.view;render();
      if (data.view==='year') revealYearDay();
      break;
    case 'calendar-prev':case 'calendar-next': {
      const step=act==='calendar-next'?1:-1;
      const year=ctx.calendarDate.getFullYear(), month=ctx.calendarDate.getMonth();
      moveCalendar(year+(ctx.calendarView==='year'?step:0),month+(ctx.calendarView==='month'?step:0));
      break;
    }
    case 'calendar-year':
      openDialog('跳转年份',field('年份',input('year',ctx.calendarDate.getFullYear(),
        `type="number" min="${minYear}" max="${maxYear}" step="1" required autofocus`),true),async form=>{
        moveCalendar(Number(new FormData(form).get('year')),ctx.calendarDate.getMonth());
      },'跳转');
      break;
    case 'day':
      ctx.day=data.date;
      ctx.calendarDate=new Date(data.date+'T00:00:00');
      ctx.selected=null;render();revealYearDay();break;
    case 'today':ctx.calendarDate=new Date();ctx.day=today();ctx.selected=null;render();revealYearDay();break;
    case 'current-month':
      Object.assign(ctx,{statements:false,archive:false,month:today().slice(0,7),billFilter:null,selected:null});render();break;
    case 'archive':
      ctx.archive=ctx.statements||!ctx.archive;
      ctx.statements=false;
      if (!ctx.archive) ctx.month=today().slice(0,7);
      ctx.billFilter=null;ctx.selected=null;render();break;
    case 'month':ctx.month=data.month;ctx.billFilter=null;ctx.selected=null;render();break;
    case 'bill-filter': {
      const filter={type:data.type,code:data.code,party:data.party};
      ctx.billFilter=JSON.stringify(ctx.billFilter)===JSON.stringify(filter)?null:filter;
      ctx.selected=null;render();break;
    }
    case 'bill-unfilter':ctx.billFilter=null;render();break;
    case 'statements':
      Object.assign(ctx,{statements:true,statementFilter:null,selected:null});render();break;
    case 'statement-prev':case 'statement-next': {
      const [year,month]=ctx.statementMonth.split('-').map(Number);
      const next=new Date(year,month-1+(act==='statement-next'?1:-1),1);
      Object.assign(ctx,{statementMonth:dateKey(next).slice(0,7),statementFilter:null,selected:null});render();break;
    }
    case 'statement-day': {
      const card=data.card, account=ctx.account, key=statementDayKey(account,card);
      openDialog(h(card)+'账单日',field('每月账单日',
        input('day',statementDay(card)??'','type="number" min="1" max="31" step="1" required autofocus'),true),async form=>{
        const day=Number(new FormData(form).get('day'));
        if (!Number.isInteger(day)||day<1||day>31) throw new Error('请输入 1 到 31 日');
        if (ctx.account!==account) return;
        try {localStorage.setItem(key,String(day));}
        catch {throw new Error('浏览器无法保存账单日，请检查网站存储设置');}
        ctx.selected=null;render();
      });
      break;
    }
    case 'statement-filter': {
      const filter={card:data.card,type:data.type,code:data.code};
      ctx.statementFilter=JSON.stringify(ctx.statementFilter)===JSON.stringify(filter)?null:filter;
      ctx.selected=null;render();
      document.getElementById('statement-details')?.scrollIntoView({block:'nearest'});
      break;
    }
    case 'note-section': {
      captureNoteEditorState();
      const section=data.section;
      Object.assign(ctx,{noteSection:section,selected:null,noteDraft:'',noteFolder:'',folderDraft:null,noteEdit:null,
        noteTabs:restoreNoteTabs(section)});
      const uid=ctx.noteTabs.at(-1);
      if (uid) {
        ctx.selected=uid;
        ctx.noteEdit=noteDraft(uid)||null;
        const row=get(ctx.state,ctx.team,T.note,uid);
        if (row&&!row.removed) ctx.noteFolder=noteParent(row);
      }
      render();restoreNoteEditorState(ctx.noteEdit,true);break;
    }
    case 'note-tab-open':activateNoteTab(data.id);break;
    case 'note-tab-close':closeNoteTab(data.id);break;
    case 'note-folder':
      ctx.noteFolder=data.id;
      if (button.hasAttribute('aria-expanded')) {
        writeNotePreference(notePreferenceKey('collapsed',ctx.noteSection,'folder:'+data.id),
          button.getAttribute('aria-expanded')==='true'?'1':null);
      }
      render();break;
    case 'folder-new':createFolderEditor();break;
    case 'folder-manage':manageFolder(data.id);break;
    case 'folder-delete':confirmFolderDelete(data.id);break;
    case 'folder-cancel':ctx.folderDraft=null;render();break;
    case 'note-edit-cancel':
      if (ctx.noteEdit) {
        const draft=ctx.noteEdit;
        clearDocumentImages(draft);
        noteEdits.delete(draft.key);
        if (!draft.existing) {
          ctx.noteTabs=ctx.noteTabs.filter(uid=>uid!==draft.uid);
          saveNoteTabs();
          const next=ctx.noteTabs.at(-1)||null;
          ctx.selected=next;
          ctx.noteEdit=next?noteDraft(next)||null:null;
          const row=next&&get(ctx.state,ctx.team,T.note,next);
          if (row&&!row.removed) ctx.noteFolder=noteParent(row);
        } else ctx.noteEdit=null;
      }
      render();restoreNoteEditorState(ctx.noteEdit,true);break;
    case 'note-editor-mode':
      if (ctx.noteEdit) {
        ctx.noteEdit.preview=data.mode==='preview';
        render();
      }
      break;
    case 'note-outline': {
      const index=Number(data.index);
      if (ctx.noteEdit&&!ctx.noteEdit.preview) {
        const block=Number(data.block), line=Number(data.line);
        const field=document.querySelector(`#note-edit-form textarea[name="body${block}"]`);
        if (!field) break;
        const lines=field.value.split('\n'), selectedLine=Math.max(0,Math.min(line,lines.length-1));
        const offset=lines.slice(0,selectedLine).reduce((sum,value)=>sum+value.length+1,0);
        field.focus({preventScroll:true});
        field.setSelectionRange(offset,offset+(lines[selectedLine]?.length||0));
        field.scrollTop=selectedLine*(parseFloat(getComputedStyle(field).lineHeight)||22);
      } else {
        const container=app.querySelector(ctx.noteEdit?'.document-surface':'.document-body');
        container?.querySelector(`[data-outline-index="${index}"]`)?.scrollIntoView({block:'start',behavior:'smooth'});
      }
      break;
    }
    case 'note-files-clear':
      if (ctx.noteEdit) {
        const draft=ctx.noteEdit;
        draft.dirty=true;
        clearDocumentImages(draft);
        const blocks=[];
        for (const block of draft.blocks) {
          if (block.file) continue;
          const previous=blocks.at(-1);
          if (block.kind==='text'&&!block.original&&previous?.kind==='text') previous.content+=block.content;
          else blocks.push(block);
        }
        draft.blocks=blocks;
      }
      render();break;
    case 'open-media':await openMedia(button);break;
    case 'remove-entry': {
      const row=record(data.id,T.entry), note=record();
      if (row?.data.note_id!==note?.uid) break;
      confirmAction('删除这条记录','图片、语音或文字将从此便签中移除。','删除',async()=>{
        await edit(state=>remove(state,row));
      });break;
    }
    case 'record':await toggleRecording();break;
    case 'dictate-note':dictate('note');break;
    case 'dictate-ai':dictate('ai');break;
    case 'versions':showVersions(record());break;
    case 'note-version':showNoteVersion(record(),data.id);break;
    case 'restore-version':await restoreVersion(record(data.record),data.id);break;
    case 'restore': {
      const row=record(data.id,Number(data.table));
      if (!row?.removed) break;
      await edit(state=>put(state,ctx.account.id,row.team,row.table,row.uid,{},true));
      notify('已恢复记录');break;
    }
    case 'ai-thread':if(!ctx.ai.sending)await openThread(data.id);break;
    case 'ai-new':
      if (!ctx.ai.sending) {
        ctx.ai.thread='chat-'+crypto.randomUUID();ctx.ai.turns=[];ctx.ai.loading=false;ctx.ai.draft='';ctx.ai.file=null;
        clearTimeout(aiTimer);render();
        document.querySelector('#ai-send textarea')?.focus();
      }break;
    case 'ai-remove':ctx.ai.file=null;render();break;
    case 'ai-image':
      await showMedia('对话图片',async()=>{
        const {data:result}=await request('ai/image',{id:Number(data.id)});
        const value=String(result.image||'');
        return new Blob([Uint8Array.from(atob(value),ch=>ch.charCodeAt(0))],{ type:result.content_type||'image/png' });
      });break;
  }
}

document.addEventListener('click',event=>{
  const summary=event.target.closest('details[data-note-group] > summary');
  if (summary&&ctx.account) {
    const group=summary.parentElement;
    writeNotePreference(notePreferenceKey('collapsed',ctx.noteSection,group.dataset.noteGroup),group.open?'1':null);
  }
  const button=event.target.closest('[data-act]');
  if (button) void interact(button).catch(error=>notify(error.message));
});

let folderDrag=null, folderDropTarget=null;
function highlightFolderTarget(target) {
  folderDropTarget?.classList.remove('drop-target');
  folderDropTarget=target;
  target?.classList.add('drop-target');
}
function activeFolderDrag() {
  return folderDrag&&ctx.page==='notes'&&folderDrag.account===ctx.account&&folderDrag.team===ctx.team&&folderDrag.section===ctx.noteSection;
}
app.addEventListener('dragstart',event=>{
  const source=event.target.closest('.folder-line[draggable]');
  if (!source||!event.dataTransfer) return;
  folderDrag={uid:source.dataset.id,account:ctx.account,team:ctx.team,section:ctx.noteSection};
  event.dataTransfer.setData('application/x-gxtodo-folder',source.dataset.id);
  event.dataTransfer.effectAllowed='move';
});
app.addEventListener('dragover',event=>{
  const target=event.target.closest('.folder-choice');
  if (!activeFolderDrag()||!target||target.dataset.id===folderDrag.uid) return;
  event.preventDefault();
  event.dataTransfer.dropEffect='move';
  if (folderDropTarget!==target) highlightFolderTarget(target);
});
app.addEventListener('dragleave',event=>{
  if (folderDropTarget?.contains(event.target)&&!folderDropTarget.contains(event.relatedTarget)) highlightFolderTarget(null);
});
app.addEventListener('drop',event=>{
  const target=event.target.closest('.folder-choice');
  if (!activeFolderDrag()||!target) return;
  event.preventDefault();
  const uid=folderDrag.uid;
  highlightFolderTarget(null);
  folderDrag=null;
  if (uid!==target.dataset.id) void updateFolder(uid,target.dataset.id).catch(error=>notify(error.message));
});
document.addEventListener('dragend',()=>{folderDrag=null;highlightFolderTarget(null);});

document.addEventListener('input',event=>{
  const control=event.target;
  if (control.id==='search') {ctx.query=control.value;if(!composing)render();}
  else if (control.closest('#modal-form')&&['name','channel','party','type'].includes(control.name)) refreshCardOption(control.form);
  else if (control.closest('#note-edit-form')&&ctx.noteEdit) {
    ctx.noteEdit.dirty=true;
    if (control.name==='name') {
      ctx.noteEdit.title=control.value;
      const label=app.querySelector(`.note-tab-label[data-id="${CSS.escape(ctx.noteEdit.uid)}"]`);
      if (label) label.textContent=control.value.trim()||'未命名文档';
    }
    else if (control.name==='parent') ctx.noteEdit.parent=control.value;
    else if (control.matches('textarea')) {
      ctx.noteEdit.blocks[Number(control.name.slice(4))].content=control.value;
      refreshNoteOutline();
    }
  } else if (control.closest('#folder-form')&&ctx.folderDraft&&['name','parent'].includes(control.name)) {
    ctx.folderDraft[control.name]=control.value;
  }
  else if (control.closest('#note-send')) ctx.noteDraft=control.value;
  else if (control.closest('#ai-send')&&control.name==='text') ctx.ai.draft=control.value;
});
document.addEventListener('compositionstart',()=>{composing=true;});
document.addEventListener('compositionend',()=>{composing=false;});
app.addEventListener('focusout',event=>{
  if (ctx.noteEdit&&event.target.matches('#note-edit-form textarea')) ctx.noteEdit.caret=noteCaret(ctx.noteEdit,event.target);
});
app.addEventListener('paste',event=>{
  const draft=ctx.noteEdit;
  if (!draft||draft.preview||draft.saving||!event.target.matches('#note-edit-form textarea')) return;
  const clipboard=event.clipboardData;
  if (!clipboard) return;
  const files=[...clipboard.files].filter(file=>file.type.startsWith('image/'));
  const images=files.length?files:[...clipboard.items]
    .filter(item=>item.kind==='file'&&item.type.startsWith('image/')).map(item=>item.getAsFile()).filter(Boolean);
  if (!images.length) return;
  event.preventDefault();
  addDocumentImages(draft,images,noteCaret(draft,event.target));
});
document.addEventListener('change',event=>{
  const control=event.target;
  if (control.id==='space') {
    captureNoteEditorState();
    Object.assign(ctx,{team:Number(control.value),selected:null,billFilter:null,statementFilter:null,noteDraft:'',noteFolder:'',noteTabs:[],folderDraft:null,noteEdit:null});
    ctx.noteTabs=restoreNoteTabs(ctx.noteSection);
    if (ctx.page==='notes'&&ctx.noteSection!=='quick') {
      ctx.selected=ctx.noteTabs.at(-1)||null;
      ctx.noteEdit=ctx.selected?noteDraft(ctx.selected)||null:null;
    }
    render();
    restoreNoteEditorState(ctx.noteEdit,true);
  }
  else if (control.id==='document-images'&&ctx.noteEdit&&control.files?.length) {
    const images=[...control.files];
    control.value='';
    addDocumentImages(ctx.noteEdit,images);
  }
  else if (control.id==='note-files'&&control.files?.length) {
    const files=[...control.files];control.value='';
    void sendNote(record(),'',files).catch(error=>notify(error.message));
  } else if (control.id==='ai-file'&&control.files?.length) {
    const file=control.files[0];
    if (file.size>3*1024*1024-3 || !imageType.test(file.type)) {control.value='';notify('请选择 3 MB 以内的图片');return;}
    ctx.ai.file=file;render();
  } else if (control.name==='channel'&&control.value==='微信') {
    control.form.elements.party.value='微信余额';
    refreshCardOption(control.form);
  } else if (control.name==='type'&&control.closest('#modal-form')) {
    const field=control.form.elements.include_in_party_stats;
    if (field) field.parentElement.lastChild.textContent=control.value==='income'?'计入收入统计':'计入支出统计';
    refreshCardOption(control.form);
  } else if (control.name===cardStatementField) {
    control.dataset.choice=control.checked?'1':'0';
    control.dataset.changed='1';
  }
});

async function submitNoteEditor(form,keepEditing=false) {
  const draft=ctx.noteEdit;
  if (!draft||draft.saving||!form.reportValidity()) return;
  const focused=form.contains(document.activeElement)?document.activeElement:null;
  const caret=focused?.matches('input[name=name],textarea')
    ? {name:focused.name,start:focused.selectionStart,end:focused.selectionEnd,top:focused.scrollTop}
    : null;
  const focusedBlock=focused?.matches('textarea')?noteCaret(draft,focused).block:null;
  draft.saving=true;draft.error='';form.inert=true;
  let keys;
  try {keys=await saveNoteEdit(draft,keepEditing);}
  catch(error){draft.error=error.message;}
  finally {draft.saving=false;render();}
  if (!keepEditing||ctx.noteEdit!==draft||!caret) return;
  const key=keys?.get(focusedBlock);
  const index=key?draft.blocks.findIndex(block=>block.original?.uid===key):-1;
  const field=document.getElementById('note-edit-form')?.elements.namedItem(index>=0?'body'+index:caret.name);
  if (field) {
    field.focus({preventScroll:true});
    field.setSelectionRange(caret.start,caret.end);
    field.scrollTop=caret.top;
  }
}

document.addEventListener('submit',async event=>{
  event.preventDefault();
  const form=event.target;
  if (form.id==='note-edit-form') {
    await submitNoteEditor(form);
    return;
  }
  if (form.id==='folder-form') {
    const draft=ctx.folderDraft;
    if (!draft||draft.saving) return;
    draft.saving=true;draft.error='';form.inert=true;
    try {await submitFolder(draft);}
    catch(error){draft.error=error.message;}
    finally {draft.saving=false;render();}
    return;
  }
  if (form.id==='modal-form'&&formHandler) {
    const errorBox=form.querySelector('.error-text'), button=form.querySelector('[type=submit]');
    if (button.disabled) return;
    button.disabled=true;errorBox.textContent='';
    try {await formHandler(form);if(dialog.open&&form.isConnected)dialog.close();}
    catch(error){errorBox.textContent=error.message;}
    finally {button.disabled=false;}
    return;
  }
  const button=form.querySelector('[type=submit]');
  if (button?.disabled) return;
  if (button) button.disabled=true;
  try {
    if (form.id==='note-send') await sendNote(record(),new FormData(form).get('text')||'');
    if (form.id==='ai-send') await sendAI();
  } catch(error){notify(error.message);}
  finally {if(button)button.disabled=false;}
});
dialog.addEventListener('close',()=>{
  if (dialog.open) return;
  editorRecord=null;
  historyFiles=null;
  dialogPreviewObserver?.disconnect();
  formHandler=null;
});
mediaDialog.addEventListener('close',()=>{
  if (mediaDialog.open) return;
  mediaJob++;
  if (modalURL) URL.revokeObjectURL(modalURL);
  modalURL=null;
});

window.addEventListener('hashchange',()=>{
  const page=pageFromHash(), previous=ctx.page;
  if (previous===page) return;
  captureNoteEditorState();
  Object.assign(ctx,{page,selected:null,query:'',day:page==='timeline'?today():null,calendarDate:new Date(),
    filter:defaultFilter(page),noteDraft:'',noteFolder:'',folderDraft:null,noteEdit:null});
  if (page==='notes'&&ctx.noteSection!=='quick') {
    ctx.noteTabs=restoreNoteTabs(ctx.noteSection);
    ctx.selected=ctx.noteTabs.at(-1)||null;
    ctx.noteEdit=ctx.selected?noteDraft(ctx.selected)||null:null;
  }
  if (page==='bills') ctx.billFilter=null;
  render();restoreNoteEditorState(ctx.noteEdit,true);window.scrollTo(0,0);
  if (page==='ai') {
    if (ctx.ai.thread) void openThread(ctx.ai.thread);
    void loadConversations(!ctx.ai.thread);
  }
});
window.addEventListener('online',()=>void sync());
window.addEventListener('keydown',event=>{
  if (event.isComposing || !ctx.account || event.defaultPrevented) return;
  const command=event.ctrlKey||event.metaKey;
  const tab=event.target.closest?.('[role="tab"][data-act="note-tab-open"]');
  if (tab&&!command&&['ArrowLeft','ArrowRight'].includes(event.key)) {
    const tabs=[...app.querySelectorAll('[role="tab"][data-act="note-tab-open"]')];
    const index=tabs.indexOf(tab);
    const next=tabs[(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length];
    if (next) {event.preventDefault();next.focus();next.click();}
    return;
  }
  if (command&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='s'&&ctx.noteEdit&&!dialog.open&&!mediaDialog.open) {
    const form=document.getElementById('note-edit-form');
    if (form) {
      event.preventDefault();
      if (!event.repeat) void submitNoteEditor(form,true);
      return;
    }
  }
  const divider=event.target.closest?.('.notes-divider');
  if (divider&&!command&&['ArrowLeft','ArrowRight'].includes(event.key)) {
    event.preventDefault();
    noteListWidth=Number(divider.getAttribute('aria-valuenow'))+(event.key==='ArrowLeft'?-20:20);
    applyNoteListWidth();
    persistNoteListWidth();
    return;
  }
  const miniDay=event.target.closest?.('.mini-day');
  const offset={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[event.key];
  if (miniDay&&offset&&!command&&!event.altKey) {
    event.preventDefault();
    const target=dateKey(addDays(new Date(miniDay.dataset.date+'T00:00:00'),offset));
    const cell=app.querySelector(`.mini-day[data-date="${target}"]`);
    if (cell) {
      const previous=app.querySelector('.mini-day[tabindex="0"]');
      if (previous) previous.tabIndex=-1;
      cell.tabIndex=0;
      cell.focus();
    }
    return;
  }
  if (command&&event.key.toLowerCase()==='k'&&!dialog.open) {
    const search=document.querySelector('#search');
    if (search) {event.preventDefault();search.focus();search.select();}
  } else if (command&&event.key==='Enter') {
    const form=event.target.closest('form');
    if(form){event.preventDefault();form.requestSubmit();}
  } else if (command&&event.altKey&&event.key.toLowerCase()==='n'&&!dialog.open&&['tasks','timeline','bills','notes'].includes(ctx.page)) {
    event.preventDefault();editor();
  }
});

if (ctx.page==='timeline') ctx.day=today();
render();
try {
  const {account}=await request('session');
  if(account) await signIn(account);
  else await startLogin();
} catch(error) {
  ctx.account=null;
  login={loading:false,message:error.message};
  render();
}
