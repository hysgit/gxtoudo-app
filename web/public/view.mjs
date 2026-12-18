import { icon } from './icons.mjs';
import { T, addDays, dateKey, dayText, clock, utcDate, whenText, amount, money, currency, include, repeatKind,
  priorities, billTypes, list, noteTitle, noteSection, noteEntries, noteFolders, noteParent, customNotebook, isNoteFolder, hasNoteHistory,
  taskViews, filesOf, creditCardEntries, creditCardPeriod, creditCardAmounts } from './domain.mjs';

export const h = input => String(input ?? '').replace(/[&<>"']/g, c=>({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
export const pages = { tasks:'任务', timeline:'时间轴', bills:'记账', notes:'便签', ai:'AI 对话', trash:'回收站' };
export const sections = { quick:'速记', essence:'精髓', core:'内核', diary:'日记', info:'信息' };
const weekdays=['日','一','二','三','四','五','六'];
const financeIcon = (type, code) => `<span class="currency-symbol ${type}">${h(code==='CNY'?'¥':code)}</span>`;
export const action = (label, act, glyph, tone='secondary') => `<button type="button" class="button ${tone}" data-act="${act}">${glyph?icon(glyph,17):''}${label}</button>`;
const tile = (label, act, glyph) => `<button type="button" class="icon-button" title="${label}" aria-label="${label}" data-act="${act}">${icon(glyph,17)}</button>`;
const monthFormat = value => /^\d{4}-\d\d$/.test(value) ? `${value.slice(0,4)}年${Number(value.slice(5))}月` : value;
const planned = task => !task.when?'未安排':`${dayText(new Date(task.when*1000))} ${task.allDay?'全天':clock(new Date(task.when*1000))}`;
const empty = (glyph,title,detail,button='') => `<div class="empty"><span class="empty-icon">${icon(glyph,26)}</span>
  <strong>${title}</strong>${detail?`<p>${detail}</p>`:''}${button}</div>`;
const press = selected => `aria-pressed="${selected}"`;
const numeric = (row,field) => Number(row.data[field])||0;

function header(ctx) {
  const page=ctx.page, searchable=page!=='ai';
  const noteControls=page==='notes'?`<div class="note-top-controls">
    <div class="segment note-segments" role="group" aria-label="便签分类">${Object.entries(sections).map(([section,label])=>
      `<button data-act="note-section" data-section="${section}" ${press(ctx.noteSection===section)}>${label}</button>`).join('')}</div>
    ${action(customNotebook(ctx.noteSection)?'新建'+sections[ctx.noteSection]:ctx.noteSection==='quick'?'新建速记':'新建记事本','new','plus','primary')}
  </div>`:'';
  return `<header class="topbar ${page==='notes'?'topbar-notes':''}">
    <div class="breadcrumb"><span class="path-home">工作台</span>${icon('right',13)}<strong>${pages[page]}</strong></div>
    ${noteControls}
    <div class="top-actions">
      ${searchable?`<label class="searchbar">${icon('search',17)}<input id="search" type="search" value="${h(ctx.query)}"
        placeholder="${page==='notes'?'搜索便签':'搜索当前页'}" aria-label="搜索当前页" autocomplete="off"><kbd>Ctrl K</kbd></label>`:''}
      <div class="account-avatar" title="${h(ctx.account.name)}">${h(ctx.account.name.slice(0,1))}</div>
    </div>
  </header>`;
}

function sidebar(ctx) {
  const space=ctx.state.spaces.find(space=>Number(space.id)===ctx.team);
  return `<aside class="sidebar">
    <a class="brand" href="#tasks"><span class="brand-mark">${icon('logo',30)}</span><strong>高效 Todo</strong></a>
    <label class="space-picker"><span class="space-mark">${icon('grid',19)}</span><span class="space-copy">
      <small>当前空间</small><strong>${h(space?.name || '个人空间')}</strong></span>${icon('down',15)}
      <select aria-label="切换空间" id="space">${ctx.state.spaces.map(space=>
        `<option value="${Number(space.id)}" ${Number(space.id)===ctx.team?'selected':''}>${h(space.name)}</option>`).join('')}</select>
    </label>
    <nav aria-label="主菜单" class="navigation">
      ${['tasks','timeline','bills','notes','ai'].map(page=>`<a href="#${page}" ${ctx.page===page?'aria-current="page"':''}>${icon(page,19)}<span>${pages[page]}</span></a>`).join('')}
    </nav>
    <div class="sidebar-bottom">
      <a class="recycle" href="#trash" ${ctx.page==='trash'?'aria-current="page"':''}>${icon('trash',18)}<span>回收站</span></a>
      <div class="sync-card"><span class="sync-dot ${ctx.syncFailed?'sync-error':''}"></span><div><strong id="sync-status">${h(ctx.status)}</strong>
        <small>${h(ctx.account.name)}</small></div>${tile('立即同步','sync','sync')}</div>
      <button class="logout" data-act="logout">${icon('exit',17)}<span>退出登录</span></button>
    </div>
  </aside>`;
}

function pageHeading(title, subtitle, commands='') {
  return `<div class="page-heading"><div><h1>${title}</h1>${subtitle?`<p>${subtitle}</p>`:''}</div><div class="page-actions">${commands}</div></div>`;
}

function calendar(ctx, tasks) {
  const now=dateKey(new Date());
  const year=ctx.calendarDate.getFullYear(), month=ctx.calendarDate.getMonth();
  const yearly=ctx.calendarView==='year';
  const keyboardDay=ctx.day?.startsWith(year+'-')?ctx.day:now.startsWith(year+'-')?now:year+'-01-01';
  const byDate=new Map(), recurring=[];
  for (const task of tasks) {
    if (!task.start) continue;
    if (repeatKind(task.repeat?.data || {})) {
      recurring.push(task);
    } else {
      const date=new Date(task.start*1000);
      const key=dateKey(date);
      if (task.at(date)) byDate.set(key,(byDate.get(key)||0)+1);
    }
  }
  const monthDays=(index,mini)=>{
    const first=new Date(year,index,1), offset=(first.getDay()+6)%7;
    const length=new Date(year,index+1,0).getDate();
    const total=Math.ceil((offset+length)/7)*7;
    return Array.from({length:mini?42:total},(_,position)=>{
      const date=addDays(first,position-offset), value=dateKey(date);
      const outside=date.getMonth()!==index;
      if (mini&&outside) return '<span></span>';
      const count=recurring.reduce((sum,task)=>sum+Number(Boolean(task.at(date))),byDate.get(value)||0);
      if (mini) return `<button type="button" class="mini-day ${value===ctx.day?'mini-picked':value===now?'mini-today':''}${count?' has-tasks':''}"
        data-act="day" data-date="${value}" tabindex="${value===keyboardDay?0:-1}" ${press(ctx.day===value)}
        ${value===now?'aria-current="date"':''} aria-label="${value}，${count} 项任务" title="${value}，${count} 项任务">${date.getDate()}</button>`;
      return `<button type="button" class="calendar-day ${outside?'outside':''}" data-act="day" data-date="${value}"
        ${value===now?'aria-current="date"':''} ${press(ctx.day===value)} aria-label="${value}，${count} 项任务">
        <strong>${date.getDate()}</strong><i class="${count?'has-tasks':''}" aria-hidden="true"></i></button>`;
    }).join('');
  };
  const weekdaysMarkup=weekdays.slice(1).concat(weekdays[0]).map(day=>`<span>${day}</span>`).join('');
  const contents=yearly?`<div id="year-month-grid" class="year-grid">${Array.from({length:12},(_,index)=>
    `<section class="mini-month" aria-label="${year}年${index+1}月">
    <h3>${index+1}月</h3><div class="mini-days">
    ${weekdays.slice(1).concat(weekdays[0]).map(day=>`<span class="mini-weekday" aria-hidden="true">${day}</span>`).join('')}
    ${monthDays(index,true)}</div></section>`).join('')}</div>`:
    `<div class="calendar-weekdays" aria-hidden="true">${weekdaysMarkup}</div><div class="calendar-days">${monthDays(month,false)}</div>`;
  return `<section class="calendar-card ${yearly?'year-view':''}" aria-label="任务日历">
    <div class="calendar-top"><div class="segment" aria-label="日历视图">
      <button type="button" data-act="calendar-view" data-view="month" ${press(!yearly)}>月视图</button>
      <button type="button" data-act="calendar-view" data-view="year" ${press(yearly)}>年视图</button>
      </div><button type="button" class="button ghost" data-act="today">今天</button></div>
    <div class="calendar-header"><h2><button type="button" data-act="calendar-year" title="跳转年份" aria-label="${year}年，跳转年份">${year}年${icon('down',14)}</button>
      ${yearly?'':`<span>${month+1}月</span>`}</h2><div class="inline-actions">
      ${tile(yearly?'上一年':'上个月','calendar-prev','left')}${tile(yearly?'下一年':'下个月','calendar-next','right')}</div></div>
    ${contents}
  </section>`;
}

export function taskRows(ctx) {
  const tasks=taskViews(ctx.state,ctx.team,ctx.account.id);
  const now=new Date();
  const filtered=ctx.day ? new Date(ctx.day+'T00:00:00') : null;
  const entries=tasks.map(task=>{
    const when=filtered?task.at(filtered):task.next(now);
    return { ...task, when, complete:task.done(when) };
  }).filter(task=>(!filtered||task.when) &&
    `${task.row.data.name} ${task.remark}`.toLocaleLowerCase().includes(ctx.query.toLocaleLowerCase()));
  entries.sort((a,b)=> Number(!!a.complete)-Number(!!b.complete) ||
    (a.complete&&b.complete ? numeric(b.complete,'check_at')-numeric(a.complete,'check_at') :
      (a.when||Infinity)-(b.when||Infinity) || b.row.edited-a.row.edited));
  return { tasks,entries };
}

const taskRank = row => Math.max(1,Math.min(4,Math.trunc(Number(row.data.rank)||1)));

function taskRow(task, selection, showPriority=true) {
  const row=task.row, done=!!task.complete, rank=taskRank(row);
  const selected=selection===row.uid;
  return `<li class="task-row ${selected?'selected':''} ${done?'completed':''}">
    <button type="button" class="task-check" data-act="complete" data-id="${h(row.uid)}" data-time="${task.when}"
      aria-label="${done?'恢复待完成':'标记完成'} ${h(row.data.name)}" ${press(done)}>${done?icon('check',15):''}</button>
    <button type="button" class="row-main" data-act="select" data-id="${h(row.uid)}">
      <span class="task-name">${h(row.data.name)}</span>
      <span class="task-date">${icon('clock',15)}${planned(task)}</span>
      ${showPriority?`<span class="priority priority-${rank}"><i></i>${priorities[rank-1]}</span>`:''}
    </button>
    <button type="button" class="icon-button row-open" data-act="edit" data-id="${h(row.uid)}" aria-label="编辑任务" title="编辑任务">${icon('more',18)}</button>
  </li>`;
}

export function attachmentRow(row) {
  const data=row.data;
  const type=data.kind==='image'?'图片':data.kind==='audio'?'语音':'文件';
  const key=h(row.uid||row.legacy);
  const visual=data.kind==='image'||data.kind==='audio'||/\.(png|jpe?g|gif|webp)$/i.test(data.media_name||'');
  return `<div class="attachment-card" ${visual?`data-preview="${key}"`:''}>
    <button type="button" class="file-chip" data-act="open-media" data-id="${key}">
      ${icon(data.kind==='image'?'image':data.kind==='audio'?'mic':'file',16)}<span>${h(data.media_name||type)}</span></button>
      ${visual?'<small class="preview-status" aria-live="polite"></small>':''}
    </div>`;
}

function taskDetail(ctx, task) {
  if (!task) return '';
  const row=task.row, at=task.when?new Date(task.when*1000):null;
  const subtasks=task.parts.filter(part=>part.table===T.subtask);
  const attachments=filesOf(ctx.state,row);
  const alarm=Number(task.alert?.data.alert_time??-1);
  const reminder=alarm<0?'无提醒':alarm===0?'开始时':`提前 ${alarm/60} 分钟`;
  return `<aside class="inspector"><div class="inspector-top"><span class="eyebrow">任务详情</span>${tile('关闭详情','clear-selection','close')}</div>
    <h2>${h(row.data.name)}</h2><span class="status-pill ${task.complete?'is-done':''}">${task.complete?'已完成':'待完成'}</span>
    <dl class="detail-meta"><div><dt>计划</dt><dd>${at?planned(task):'未安排'}</dd></div><div><dt>提醒</dt><dd>${reminder}</dd></div>
    <div><dt>优先级</dt><dd>${priorities[taskRank(row)-1]}</dd></div></dl>
    ${task.remark?`<div class="detail-section"><h3>备注</h3><p>${h(task.remark)}</p></div>`:''}
    ${subtasks.length?`<div class="detail-section"><h3>子任务</h3><ul class="compact-list">${subtasks.map(item=>`<li>${h(item.data.name)}</li>`).join('')}</ul></div>`:''}
    ${attachments.length?`<div class="detail-section"><h3>附件</h3><div class="files">${attachments.map(attachmentRow).join('')}</div></div>`:''}
    <div class="inspector-actions">${action('编辑','edit','edit','primary')}${action('历史版本','versions','history')}${tile('移到回收站','delete','trash')}</div>
  </aside>`;
}

function taskFilters(ctx, entries, open, completed) {
  const tabs=ctx.page==='tasks'?[['open','待完成',open.length],['all','全部',entries.length],['done','已完成',completed.length]]:
    [['all','全部',entries.length],['open','待完成',open.length],['done','已完成',completed.length]];
  return `<div class="list-toolbar" aria-label="任务状态">${tabs.map(([key,label,count])=>
    `<button type="button" class="filter-tab" data-act="task-filter" data-filter="${key}" ${press(ctx.filter===key)}>${label}<span>${count}</span></button>`).join('')}</div>`;
}

function quadrants(ctx, shown, filters) {
  const groups=[[],[],[],[],[]];
  for (const task of shown) groups[taskRank(task.row)].push(task);
  return `<section class="task-board" aria-label="任务四象限">${filters}<div class="quadrant-grid">
    ${[4,2,3,1].map(rank=>{
      const label=priorities[rank-1], items=groups[rank];
      return `<section class="content-card task-quadrant" data-rank="${rank}" aria-label="${label}">
        <div class="quadrant-heading"><h2>${label}<span>${items.length}</span></h2>
          <button type="button" class="icon-button quadrant-add" aria-label="新建${label}任务" data-act="new" data-rank="${rank}" title="新建${label}任务">${icon('plus',17)}</button></div>
        ${items.length?`<ul class="task-list" id="quadrant-${rank}">${items.map(task=>taskRow(task,ctx.selected,false)).join('')}</ul>`:
          '<p class="quadrant-empty">暂无任务</p>'}
      </section>`;
    }).join('')}
    </div></section>`;
}

function tasksPage(ctx) {
  const {tasks,entries}=taskRows(ctx);
  const open=entries.filter(task=>!task.complete), completed=entries.filter(task=>task.complete);
  const shown=ctx.filter==='open'?open:ctx.filter==='done'?completed:entries;
  const selection=shown.find(task=>task.row.uid===ctx.selected);
  const title=ctx.page==='timeline'?'时间轴':'任务';
  const heading=pageHeading(title,`<span class="subtle-date">${dayText(new Date())} · 周${weekdays[new Date().getDay()]}</span>`,action('新建任务','new','plus','primary'));
  const filters=taskFilters(ctx,entries,open,completed), detail=taskDetail(ctx,selection);
  const panels=`<div class="task-pane"><div class="task-content ${selection?'has-selection':''}">`;
  if (ctx.page==='tasks') return heading+panels+quadrants(ctx,shown,filters)+detail+'</div></div>';
  const selectedTitle=ctx.day?monthFormat(ctx.day.slice(0,7))+Number(ctx.day.slice(8))+'日的任务':'任务列表';
  return heading+
    `<div class="calendar-layout ${ctx.calendarView==='year'?'calendar-layout-year':''}">${calendar(ctx,tasks)}
      ${panels}<section class="content-card tasks-card"><div class="task-list-heading"><div class="section-head"><h2>${selectedTitle}</h2></div>
      ${filters}</div>
      ${shown.length?(ctx.filter==='all'&&open.length&&completed.length?
        `<div class="task-groups">${[['open','待完成',open],['done','已完成',completed]].map(([key,label,items])=>
          `<section class="task-group" data-group="${key}"><h3>${label} <span>${items.length}</span></h3>
          <ul class="task-list">${items.map(task=>taskRow(task,ctx.selected)).join('')}</ul></section>`).join('')}</div>`:
        `<ul class="task-list">${shown.map(task=>taskRow(task,ctx.selected)).join('')}</ul>`):
        empty('tasks',ctx.query?'没有找到相关任务':'这里还没有任务',ctx.query?'试试任务名称中的其他关键词。':'',ctx.query?'':action('新建任务','new','plus','secondary'))}
      </section>${detail}</div></div></div>`;
}

export function billRows(ctx) {
  const all=list(ctx.state,ctx.team,T.bill);
  const month=all.filter(row=>String(row.data.date).startsWith(ctx.month+'-'));
  month.sort((a,b)=>String(b.data.date).localeCompare(a.data.date)||b.edited-a.edited);
  const groups=new Map(), sums=new Map();
  for (const row of month) {
    if (row.data.type!=='income' && row.data.type!=='expense') continue;
    const type=row.data.type, code=currency(row), key=JSON.stringify([code,row.data.party]);
    let total;
    try { total=amount(row.data.amount); } catch { continue; }
    if (include(row,'include_in_totals')) {
      if (!sums.has(code)) sums.set(code,{ code, expense:0n, income:0n });
      sums.get(code)[type]+=total;
    }
    if (include(row,'include_in_party_stats')) {
      if (!groups.has(key)) groups.set(key,{ code, party:row.data.party||'', income:0n, expense:0n });
      groups.get(key)[type]+=total;
    }
  }
  if (!sums.size) sums.set('CNY',{ code:'CNY',expense:0n,income:0n });
  const rows=month.filter(row=> `${row.data.name} ${row.data.channel} ${row.data.party} ${row.data.remark??''}`.toLocaleLowerCase().includes(ctx.query.toLocaleLowerCase()) &&
    (!ctx.billFilter || (currency(row)===ctx.billFilter.code && row.data.type===ctx.billFilter.type &&
      row.data.party===ctx.billFilter.party && include(row,'include_in_party_stats'))));
  return { all,rows,groups,sums };
}

function billDetail(ctx,row) {
  if (!row) return '';
  const data=row.data;
  return `<aside class="inspector"><div class="inspector-top"><span class="eyebrow">账单详情</span>${tile('关闭详情','clear-selection','close')}</div>
    <h2>${h(data.name)}</h2><span class="bill-detail-amount ${h(data.type)}">${h(data.amount)} ${currency(row)==='CNY'?'元':currency(row)}</span>
    <dl class="detail-meta">${[['日期',data.date],['类型',billTypes[data.type]],['途径',data.channel],['收支方',data.party],['地点',data.location]]
      .filter(([,value])=>value).map(([label,value])=>`<div><dt>${label}</dt><dd>${h(value)}</dd></div>`).join('')}</dl>
    ${data.remark?`<div class="detail-section"><h3>备注</h3><p>${h(data.remark)}</p></div>`:''}
    <div class="files">${filesOf(ctx.state,row).map(attachmentRow).join('')}</div>
    <div class="inspector-actions">${action('编辑','edit','edit','primary')}${action('历史版本','versions','history')}${tile('移到回收站','delete','trash')}</div>
    </aside>`;
}

function billTabs(ctx) {
  return `<div class="segment" aria-label="记账视图"><button data-act="current-month" ${press(!ctx.statements&&!ctx.archive)}>本月</button>
    <button data-act="archive" ${press(ctx.archive&&!ctx.statements)}>已归档</button>
    <button data-act="statements" ${press(ctx.statements)}>账单</button></div>`;
}

function billTable(ctx, entries, showStatus=false) {
  const rows=entries.map(({row,included,type})=>`<tr class="${row.uid===ctx.selected?'selected':''}">
    <td>${h(row.data.date)}</td><td><span class="type-tag ${h(type)}">${showStatus?(type==='expense'?'出账':'入账'):h(billTypes[type])}</span></td>
    <td class="amount ${h(type)}">${h(row.data.amount)} ${currency(row)==='CNY'?'元':currency(row)}</td>
    <td>${h(row.data.channel)}</td><td>${h(row.data.party)}</td><td><button data-act="select" data-id="${h(row.uid)}" class="text-button">${h(row.data.name)}</button></td>
    ${showStatus?`<td>${included?'已计入':'未计入'}</td>`:''}</tr>`).join('');
  return `<div class="table-scroll"><table class="ledger-table"><thead><tr><th>日期</th><th>类型</th><th>金额</th><th>途径</th><th>支出收入方</th><th>事项</th>${showStatus?'<th>计入账单</th>':''}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function statementPage(ctx) {
  const cards=creditCardEntries(list(ctx.state,ctx.team,T.bill));
  let detail='';
  const selection=ctx.selected?list(ctx.state,ctx.team,T.bill).find(row=>row.uid===ctx.selected):null;
  const names=[...cards.keys()].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const statements=names.map(card=>{
    const day=ctx.statementDay(card), period=day?creditCardPeriod(ctx.statementMonth,day):null;
    const label=h(card);
    const groups=period?creditCardAmounts(cards.get(card),period):new Map();
    const rows=[...groups].map(([code,group])=>{
      const values=Object.entries({expense:'出账',income:'入账'}).map(([type,kind])=>{
        const chosen=ctx.statementFilter?.card===card&&ctx.statementFilter.code===code&&ctx.statementFilter.type===type;
        const total=money(group[type],code);
        if (chosen) {
          const query=ctx.query.toLocaleLowerCase();
          const entries=group.rows[type].filter(({row})=>!query||`${row.data.name} ${row.data.channel} ${row.data.party}`.toLocaleLowerCase().includes(query))
            .sort((a,b)=>String(b.row.data.date).localeCompare(String(a.row.data.date))||b.row.edited-a.row.edited);
          detail=`<section class="content-card ledger-card" id="statement-details"><div class="section-head"><h2>${label} · ${kind}明细</h2><span>${total}</span></div>
            ${entries.length?billTable(ctx,entries,true):empty('bills',query?'没有匹配的记录':'本期没有明细','')}</section>`;
        }
        return `<td><button class="amount-link ${type}" data-act="statement-filter" data-card="${label}" data-type="${type}" data-code="${code}"
          aria-label="${label} ${code} ${kind} ${total}" ${press(chosen)}>${total}</button></td>`;
      }).join('');
      return `<tr><th scope="row">${code==='CNY'?'人民币':code==='USD'?'美元':code}</th>${values}<td class="statement-net">${money(group.expense-group.income,code)}</td></tr>`;
    }).join('');
    return `<section class="content-card ledger-card statement-card"><div class="section-head"><h2>${label}</h2>
      <button type="button" class="text-button" data-act="statement-day" data-card="${label}" aria-label="${label} ${day?'账单日 '+day+' 日':'设置账单日'}">${day?'账单日 '+day+' 日':'设置账单日'}</button></div>
      ${period?`<p class="statement-period">${period.start} 至 ${period.last}</p><div class="table-scroll"><table class="ledger-table stats-table">
        <thead><tr><th>币种</th><th>出账</th><th>入账</th><th>净额</th></tr></thead><tbody>${rows}</tbody></table></div>`:''}</section>`;
  }).join('');
  const nav=`<div class="statement-month">${tile('上个账单月','statement-prev','left')}<strong>${h(monthFormat(ctx.statementMonth))}账单</strong>${tile('下个账单月','statement-next','right')}</div>`;
  return pageHeading('记账','',action('新建账单','new','plus','primary'))+
    `<div class="work-grid ledger-grid ${selection?'has-selection':''}"><div class="work-main">${billTabs(ctx)}${nav}
      ${statements?`<div class="statement-cards">${statements}</div>`:empty('bills','还没有信用卡记录','')}${detail}
    </div>${billDetail(ctx,selection)}</div>`;
}

function billsPage(ctx) {
  if (ctx.statements) return statementPage(ctx);
  const { all,rows,groups,sums }=billRows(ctx);
  const now=dateKey(new Date()).slice(0,7);
  const months=[...new Set(all.map(row=>String(row.data.date).slice(0,7)).filter(month=>/^\d{4}-\d\d$/.test(month) && month!==now))].sort().reverse();
  const years=[...new Set(months.map(month=>month.slice(0,4)))];
  const selection=rows.find(row=>row.uid===ctx.selected);
  const archive=ctx.archive?`<div class="archive-months">${years.length?years.map(year=>
    `<details ${ctx.month.startsWith(year)?'open':''}><summary>${year} 年</summary><div>${months.filter(month=>month.startsWith(year))
      .map(month=>`<button data-act="month" data-month="${month}" ${press(month===ctx.month)}>${Number(month.slice(5))}月</button>`).join('')}</div></details>`).join(''):
      '<p>暂无已归档账单。</p>'}</div>`:'';
  const totals=[...sums.values()].map(sum=>`<div class="bill-totals">
    ${['expense','income'].map(type=>`<div class="metric ${type}">${financeIcon(type,sum.code)}<div><small>${type==='expense'?'总支出':'总收入'}</small><strong>${money(sum[type],sum.code)}</strong></div></div>`).join('')}
  </div>`).join('');
  const statRows=[...groups.values()].map(group=>`<tr><th scope="row">${h(group.party||'未填写')}</th>${['expense','income'].map(type=>{
    const selected=ctx.billFilter?.type===type && ctx.billFilter.code===group.code && ctx.billFilter.party===group.party;
    return `<td><button class="amount-link ${type}" data-act="bill-filter" data-type="${type}" data-code="${group.code}" data-party="${h(group.party)}"
      ${press(selected)}>${money(group[type],group.code)}</button></td>`;
  }).join('')}</tr>`).join('');
  return pageHeading('记账',h(monthFormat(ctx.month)),action('新建账单','new','plus','primary'))+
    `<div class="work-grid ledger-grid ${selection?'has-selection':''}"><div class="work-main">
      ${billTabs(ctx)}${archive}${totals}
      ${statRows?`<section class="content-card ledger-card"><div class="section-head"><h2>收支统计</h2></div>
        <div class="table-scroll"><table class="ledger-table stats-table"><thead><tr><th>支出收入方</th><th>支出汇总</th><th>收入汇总</th></tr></thead><tbody>${statRows}</tbody></table></div></section>`:''}
      <section class="content-card ledger-card"><div class="section-head"><h2>账单明细</h2>
        ${ctx.billFilter?action(h(ctx.billFilter.party)+' · '+billTypes[ctx.billFilter.type],'bill-unfilter','close','filter-chip'):''}</div>
      ${rows.length?billTable(ctx,rows.map(row=>({row,type:row.data.type}))):
        empty('bills',ctx.query||ctx.billFilter?'没有匹配的账单':'本月还没有账单','')}</section></div>${billDetail(ctx,selection)}</div>`;
}

export function noteRows(ctx) {
  return list(ctx.state,ctx.team,T.note).filter(row=>noteSection(row)===ctx.noteSection&&!isNoteFolder(row))
    .filter(row=>!ctx.query || (noteTitle(row)+' '+noteEntries(ctx.state,row).map(entry=>entry.data.content||'').join(' ')).toLocaleLowerCase().includes(ctx.query.toLocaleLowerCase()))
    .sort((a,b)=>utcDate(b.data.created_at)-utcDate(a.data.created_at)||b.edited-a.edited);
}

function noteButton(row,ctx,document=false,custom=false) {
  const at=utcDate(row.data.created_at);
  return `<button class="note-tile ${document?'document-tile':''} ${ctx.selected===row.uid?'selected':''} ${document&&ctx.noteTabs?.includes(row.uid)?'document-open':''}" data-act="select" data-id="${h(row.uid)}">
    <span class="note-symbol">${icon('notes',document?16:18)}</span><span><strong>${h((document&&!custom&&Number.isFinite(at.getTime())?dateKey(at)+' ':'')+noteTitle(row))}</strong>
    ${document?'':`<small>${h(whenText(at))}</small>`}</span>${document?'':icon('right',16)}</button>`;
}

function folderOptions(folders,selected) {
  return [{uid:'',path:'根目录'},...folders].map(folder=>
    `<option value="${h(folder.uid)}" ${selected===folder.uid?'selected':''}>${h(folder.path)}</option>`).join('');
}

function notebookTree(ctx,rows,folders) {
  const byParent=Map.groupBy(folders,folder=>folder.parent), known=new Set(folders.map(folder=>folder.uid));
  const byFolder=Map.groupBy(rows,row=>known.has(noteParent(row))?noteParent(row):'');
  function branch(uid) {
    return (byParent.get(uid)||[]).map(folder=>{
      const open=!ctx.noteCollapsed('folder:'+folder.uid);
      const hasChildren=byParent.has(folder.uid)||byFolder.has(folder.uid);
      const key=h(folder.uid), label=h((open?'收起':'展开')+folder.name);
      return `<div class="notebook-branch"><div class="folder-row"><button type="button" class="folder-choice folder-line" draggable="true" data-act="note-folder" data-id="${key}" ${press(ctx.noteFolder===folder.uid)}
        ${hasChildren?`aria-label="${label}" aria-expanded="${open}" aria-controls="folder-children-${key}"`:''}>
        <span class="folder-chevron" aria-hidden="true">${hasChildren?icon(open?'down':'right',14):''}</span>
        ${icon('folder',16)}<span>${h(folder.name)}</span></button>
        <button type="button" class="icon-button folder-menu" data-act="folder-manage" data-id="${key}" aria-label="${h('管理目录 '+folder.name)}" title="管理目录">${icon('more',16)}</button></div>
        ${hasChildren?`<div class="folder-children" id="folder-children-${key}" ${open?'':'hidden'}>${open?branch(folder.uid):''}</div>`:''}
        </div>`;
    }).join('')+
      (byFolder.get(uid)||[]).map(row=>noteButton(row,ctx,true,true)).join('');
  }
  const draft=ctx.folderDraft;
  return `<div class="folder-toolbar"><button class="folder-choice" type="button" data-act="note-folder" data-id="" ${press(!ctx.noteFolder)}>
    ${icon('folder',16)}<span>根目录</span></button>${tile('新建目录','folder-new','plus')}</div>
    ${draft?`<form id="folder-form" class="folder-form">
      <label class="field">目录名称<input name="name" required maxlength="100" value="${h(draft.name)}"></label>
      <label class="field">上级目录<select name="parent">${folderOptions(folders.filter(folder=>folder.depth<3),draft.parent)}</select></label>
      <small class="error-text" role="alert">${h(draft.error)}</small>
      <div class="inline-actions">${action('取消','folder-cancel',null,'ghost')}<button class="button primary" type="submit" ${draft.saving?'disabled':''}>创建</button></div></form>`:''}
    <div class="notebook-tree">${branch('')||'<p>暂无目录或记录</p>'}</div>`;
}

function documentEditor(draft,folders,outlineState) {
  const isDocument=draft.section!=='quick';
  const imageCount=draft.blocks.filter(block=>block.file).length;
  const hasImages=draft.blocks.some(block=>block.kind!=='text');
  const headings=[];
  const content=draft.blocks.map(({kind,content,original,url},position)=>{
    if (url) return `<div class="document-image-draft"><img src="${h(url)}" alt="待保存图片"></div>`;
    if (kind!=='text') return attachmentRow(original);
    if (draft.preview) return content?`<div class="markdown note-markdown-preview">${markdown(content,headings,outlineState)}</div>`:'';
    const rows=Math.min(40,Math.max(1,content.split('\n').length));
    return `<textarea name="body${position}" aria-label="${position?'段落':'正文'}" rows="${rows}"
      maxlength="60000" placeholder="${position?'':'输入 Markdown 正文或粘贴图片…'}">${h(content)}</textarea>`;
  }).join('');
  return `<form id="note-edit-form" data-note-id="${h(draft.uid)}" class="note-editor ${isDocument?'document-editor':''}"
    ${draft.saving?'inert':''}>
    <div class="note-head"><input type="text" name="name" maxlength="100" required aria-label="标题" placeholder="标题" value="${h(draft.title)}">
    <div class="inline-actions">${action('取消','note-edit-cancel',null,'ghost')}
    <button type="submit" class="button primary" title="快捷保存并继续编辑（Ctrl+S）" ${draft.saving?'disabled':''}>${draft.saving?'正在保存':'保存'}</button></div></div>
    <div class="document-edit-body">
      ${customNotebook(draft.section)?`<label class="inline-folder">保存目录<select name="parent">${folderOptions(folders,draft.parent)}</select></label>`:''}
      ${isDocument?`<div class="document-tools"><div class="segment note-editor-mode" aria-label="Markdown 编辑模式">
          <button type="button" data-act="note-editor-mode" data-mode="edit" ${press(!draft.preview)}>编辑</button>
          <button type="button" data-act="note-editor-mode" data-mode="preview" ${press(!!draft.preview)}>预览</button>
        </div>
        <div class="editor-attachment-tools"><label class="small-action">${icon('image',17)}插入图片
          <input type="file" id="document-images" multiple accept="image/*"></label>
          ${imageCount?`<small>已选 ${imageCount} 张图片</small>${action('清除已选图片','note-files-clear',null,'ghost')}`:''}</div>
        </div>
        <div class="document-surface ${draft.preview?'document-surface-preview':''} ${hasImages?'':'document-surface-text'}">${content||'<p class="muted">暂无正文</p>'}</div>`:''}
      <p class="note-edit-error" role="alert">${h(draft.error)}</p>
    </div></form>`;
}

function notesPage(ctx) {
  const rows=noteRows(ctx);
  const selected=rows.find(row=>row.uid===ctx.selected);
  const history=hasNoteHistory(ctx.noteSection);
  const created=selected?utcDate(selected.data.created_at):null;
  const createdLabel=whenText(created);
  const docs=ctx.noteSection!=='quick';
  const custom=customNotebook(ctx.noteSection);
  const folders=custom?noteFolders(ctx.state,ctx.team,ctx.noteSection):[];
  const entries=selected?noteEntries(ctx.state,selected):[];
  const outlineBlocks=ctx.noteEdit?ctx.noteEdit.blocks:entries.map(entry=>entry.data);
  const outlineItems=docs?markdownOutline(outlineBlocks):[];
  const outlineEmpty=ctx.noteEdit||selected?'暂无 Markdown 标题':docs?'选择文档后显示标题大纲':'速记没有 Markdown 大纲';
  const groups=Map.groupBy(rows,row=>whenText(utcDate(row.data.created_at)).slice(0,7) || '日期未知');
  const years=Map.groupBy([...groups.keys()],month=>month.slice(0,4));
  const headings=[];
  const outlineState={count:0};
  const listMarkup=custom?notebookTree(ctx,rows,folders):docs?[...years].map(([year,months])=>`<details class="note-year" data-note-group="year:${h(year)}" ${ctx.noteCollapsed('year:'+year)?'':'open'}><summary>${h(year)} 年</summary>${months.map(month=>
    `<details class="note-month" data-note-group="month:${h(month)}" ${ctx.noteCollapsed('month:'+month)?'':'open'}><summary>${/^\d{4}-\d\d$/.test(month)?Number(month.slice(5))+' 月':h(month)}</summary>
    ${groups.get(month).map(row=>noteButton(row,ctx,true)).join('')}</details>`).join('')}</details>`).join(''):
    rows.map(row=>noteButton(row,ctx)).join('');
  const tabs=docs?`<div class="note-tabbar">${ctx.noteTabs?.length?`<div class="note-tabs" role="tablist" aria-label="已打开的文档">
    ${ctx.noteTabs.map(uid=>{const title=ctx.noteTabTitle?.(uid)||'未命名文档',active=ctx.selected===uid;
      return `<div class="note-tab ${active?'active':''}" role="presentation"><button type="button" role="tab" id="note-tab-${h(uid)}" aria-controls="note-panel" aria-selected="${active}" tabindex="${active?'0':'-1'}" title="${h(title)}"
        class="note-tab-button ${active?'active':''}" data-act="note-tab-open" data-id="${h(uid)}"><span class="note-tab-label" data-id="${h(uid)}">${h(title)}</span></button>
        <button type="button" class="note-tab-close" data-act="note-tab-close" data-id="${h(uid)}" aria-label="关闭：${h(title)}" title="关闭标签">${icon('close',13)}</button></div>`;
    }).join('')}</div>`:'<div class="note-tab-empty">从左侧选择文档以打开标签</div>'}</div>`:'';
  return `<div class="notes-grid ${selected?'has-selection':''}"><section id="notes-list" class="content-card notes-list" aria-label="便签标题列表">
      ${listMarkup||empty('notes','暂时没有便签','')}</section>
      <div class="notes-divider" data-act="note-resize" role="separator" tabindex="0" aria-label="调整左侧目录宽度"
        aria-orientation="vertical" aria-controls="notes-list" aria-valuemin="188" aria-valuemax="620" aria-valuenow="280"></div>
      <section class="content-card note-content" id="note-panel" ${docs&&ctx.selected?`role="tabpanel" aria-labelledby="note-tab-${h(ctx.selected)}"`:''}>${tabs}${ctx.noteEdit?documentEditor(ctx.noteEdit,folders,outlineState):selected?`<div class="note-head"><div><h2>${h(noteTitle(selected))}</h2>
      ${history?`<small class="note-meta">
        ${noteParent(selected)?`<span>${h(folders.find(folder=>folder.uid===noteParent(selected))?.path||'')}</span>`:''}
        ${createdLabel?`<time datetime="${created.toISOString()}">创建于 ${h(createdLabel)}</time>`:'<span>创建时间未知</span>'}</small>`:
        `<small>${h(createdLabel)}</small>`}</div>
      <div class="inline-actions">${history?action('历史版本','versions','history','ghost'):''}${tile(docs?'编辑文档':'修改标题','edit','edit')}${tile('删除便签','delete','trash')}</div></div>
      <div id="note-messages" class="${docs?'document-body':'messages'}">
        ${entries.map(entry=>`<div class="note-entry ${entry.data.kind==='text'?'note-text':''}">
          ${docs?'':`<time>${h(whenText(Number(entry.data.entry_at)))}</time>`}
          ${entry.data.kind==='text'?(docs?`<div class="markdown">${markdown(entry.data.content,headings,outlineState)}</div>`:`<p>${h(entry.data.content)}</p>`):attachmentRow(entry)}
          ${!docs&&entry.uid?`<button class="icon-button entry-remove" data-act="remove-entry" data-id="${h(entry.uid)}" title="删除这一条" aria-label="删除这一条">${icon('close',15)}</button>`:''}</div>`).join('')}
      </div>
      ${docs?'':`<form id="note-send" class="composer"><textarea name="text" rows="2" maxlength="60000" placeholder="写下这一刻…" aria-label="速记内容">${h(ctx.noteDraft)}</textarea>
        <div class="composer-tools"><label class="small-action">${icon('image',17)}图片或音频<input type="file" id="note-files" multiple accept="image/*,audio/*"></label>
        ${action(ctx.recording?'停止录音':'录音','record','mic','ghost')}${ctx.canDictate?action('语音输入','dictate-note','mic','ghost'):''}
        <button class="button primary push-right" type="submit">${icon('send',16)}发送</button></div></form>`}`:
        empty('notes','打开一条便签','从左侧选择，或创建一条新的记录。')}</section>${noteOutlineMarkup(outlineItems,outlineEmpty)}</div>`;
}

export function markdownOutline(blocks) {
  const items=[], stack=[];
  for (let blockIndex=0;blockIndex<(blocks||[]).length;blockIndex++) {
    const block=blocks[blockIndex];
    if (block.kind!=='text') continue;
    let inCode=false;
    const lines=String(block.content||'').replaceAll('\r','').split('\n');
    for (let lineIndex=0;lineIndex<lines.length;lineIndex++) {
      const line=lines[lineIndex];
      if (line.startsWith('```')) {inCode=!inCode;continue;}
      if (inCode) continue;
      const match=/^(#+) (.*)$/.exec(line);
      if (!match) continue;
      const level=match[1].length;
      let previous=0;
      while (stack.at(-1)?.level>=level) previous=stack.pop().number;
      stack.push({level,number:previous+1});
      const number=stack.map(item=>item.number).join('.');
      items.push({index:items.length,level,block:blockIndex,line:lineIndex,
        number:stack.length===1?number+'.':number,title:match[2]});
    }
  }
  return items;
}

export function noteOutlineMarkup(items,emptyText='暂无 Markdown 标题') {
  return `<aside class="note-outline" aria-label="Markdown 大纲"><div class="note-outline-heading">大纲</div>
    ${items.length?`<nav class="note-outline-list" aria-label="Markdown 标题">${items.map(item=>
      `<button type="button" class="note-outline-item" data-act="note-outline" data-index="${item.index}" data-block="${item.block}" data-line="${item.line}"
        aria-label="${h('跳转到 '+item.title)}" title="${h(item.title)}" style="padding-left:${10+Math.min(5,item.level-1)*14}px">
        <span class="note-outline-number">${h(item.number)}</span><span class="note-outline-title">${h(item.title)}</span></button>`).join('')}</nav>`:
      `<p class="note-outline-empty">${h(emptyText)}</p>`}</aside>`;
}

export function markdown(text,headings,outlineState) {
  const format = value => h(value).replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g,'<em>$1</em>').replace(/~~([^~]+)~~/g,'<del>$1</del>');
  const inline = value => value.split(/(`[^`]+`|\[[^\]\n]+\]\([^\s()]+\))/g).map(part=>{
    if (/^`[^`]+`$/.test(part)) return '<code>'+h(part.slice(1,-1))+'</code>';
    const link=/^\[([^\]]+)\]\(([^\s()]+)\)$/.exec(part);
    if (!link) return format(part);
    const url=URL.parse(link[2]);
    return url&&['https:','http:','mailto:'].includes(url.protocol)
      ? `<a href="${h(url.href)}" rel="noopener noreferrer" target="_blank">${format(link[1])}</a>`
      : format(part);
  }).join('');
  const lines=String(text||'').replaceAll('\r','').split('\n');
  const output=[];
  for (let i=0;i<lines.length;i++) {
    const line=lines[i];
    if (line.startsWith('```')) {
      const block=[];
      while (++i<lines.length && !lines[i].startsWith('```')) block.push(lines[i]);
      output.push('<pre><code>'+h(block.join('\n'))+'</code></pre>');
    } else if (/^#{1,6} /.test(line)) {
      const match=/^(#+) (.*)$/.exec(line), size=Math.min(5,match[1].length+2);
      const outlineIndex=outlineState?outlineState.count++:null;
      const outlineAttribute=outlineState?` data-outline-index="${outlineIndex}"`:'';
      let prefix='';
      if (headings) {
        const level=match[1].length;
        let previous=0;
        while (headings.at(-1)?.level>=level) previous=headings.pop().number;
        headings.push({level,number:previous+1});
        const number=headings.map(heading=>heading.number).join('.');
        prefix=headings.length===1?number+'. ':number+' ';
      }
      output.push(`<h${size}${outlineAttribute}>${prefix}${inline(match[2])}</h${size}>`);
    } else if (line.includes('|') && /^\s*\|?\s*:?-{3,}/.test(lines[i+1]||'')) {
      const cells=value=>value.trim().replace(/^\||\|$/g,'').split('|').map(cell=>inline(cell.trim()));
      const header=cells(line), body=[];
      i++;
      while (lines[i+1]?.includes('|') && lines[i+1].trim()) body.push(cells(lines[++i]));
      output.push('<div class="table-scroll"><table><thead><tr>'+header.map(cell=>'<th>'+cell+'</th>').join('')+'</tr></thead><tbody>'+
        body.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>');
    } else if (/^> ?/.test(line)) {
      const quote=[];
      while (i<lines.length && /^> ?/.test(lines[i])) quote.push('<p>'+inline(lines[i++].replace(/^> ?/,''))+'</p>');
      i--;
      output.push('<blockquote>'+quote.join('')+'</blockquote>');
    } else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      output.push('<hr>');
    } else if (/^\s*([-*]|\d+\.) /.test(line)) {
      const ordered=/^\s*\d+\./.test(line), tag=ordered?'ol':'ul', items=[];
      while (i<lines.length && /^\s*([-*]|\d+\.) /.test(lines[i])) items.push('<li>'+inline(lines[i++].replace(/^\s*([-*]|\d+\.) /,''))+'</li>');
      i--;
      output.push('<'+tag+'>'+items.join('')+'</'+tag+'>');
    } else if (line.trim()) output.push('<p>'+inline(line)+'</p>');
  }
  return output.join('');
}

function aiPage(ctx) {
  const turns=ctx.ai.turns;
  const conversations=(ctx.ai.conversations||[]).map(item=>
    `<button class="ai-thread ${item.thread===ctx.ai.thread?'selected':''}" data-act="ai-thread" data-id="${h(item.thread)}">${icon('ai',17)}<span>${h(item.question||'新对话')}</span></button>`).join('');
  return pageHeading('AI 对话','',action('新对话','ai-new','plus','primary'))+
    `<div class="ai-grid"><section class="content-card ai-sidebar"><div class="section-head"><h2>历史对话</h2></div>
    ${conversations||'<p>暂无历史对话</p>'}</section><section class="content-card ai-content">
    <div class="ai-turns" id="ai-turns">${turns.length?turns.map(turn=>`<div class="ai-turn"><div class="ai-user"><strong>你</strong><p>${h(turn.question)}</p>
    ${turn.has_image?`<button class="link" data-act="ai-image" data-id="${Number(turn.id)}">查看图片</button>`:''}</div>
    <div class="ai-answer"><strong>${icon('ai',18)}AI</strong>
    <div class="markdown">${turn.state==='done'?markdown(turn.answer):`<p>${h(turn.state==='failed'?turn.error||'暂时无法回答':'正在分析…')}</p>`}</div></div></div>`).join(''):
      empty('ai',ctx.ai.loading?'正在打开对话':'问问 AI','查询和汇总已同步的任务、账单与便签。')}</div>
    <form class="composer" id="ai-send"><textarea name="text" rows="3" maxlength="4000" placeholder="例如：这个月的支出按支付方式怎么分布？" aria-label="输入问题">${h(ctx.ai.draft)}</textarea>
    <div class="composer-tools"><label class="small-action">${icon('image',17)}添加图片<input type="file" id="ai-file" accept="image/png,image/jpeg,image/webp,image/gif"></label>
      ${ctx.ai.file?`<span class="attached">${h(ctx.ai.file.name)}</span>${tile('移除图片','ai-remove','close')}`:''}
      ${ctx.canDictate?action('语音输入','dictate-ai','mic','ghost'):''}<button type="submit" class="button primary push-right" ${ctx.ai.sending?'disabled':''}>${icon('send',16)}${ctx.ai.sending?'发送中':'发送'}</button></div></form>
    </section></div>`;
}

function trashPage(ctx) {
  const rows=[...list(ctx.state,ctx.team,T.task,true),...list(ctx.state,ctx.team,T.bill,true)]
    .filter(row=>row.data.name && row.data.name.toLocaleLowerCase().includes(ctx.query.toLocaleLowerCase())).sort((a,b)=>b.edited-a.edited);
  return pageHeading('回收站','')+`<section class="content-card trash-card">${rows.length?rows.map(row=>
    `<div><span>${icon(row.table===T.task?'tasks':'bills',19)}${h(row.data.name)}</span><button class="button secondary" data-act="restore" data-id="${h(row.uid)}" data-table="${row.table}">恢复</button></div>`).join(''):
    empty('trash','回收站为空','已删除的任务和账单会显示在这里。')}</section>`;
}

export function shell(ctx) {
  const renderPage=ctx.page==='tasks'||ctx.page==='timeline'?tasksPage:ctx.page==='bills'?billsPage:
    ctx.page==='notes'?notesPage:ctx.page==='ai'?aiPage:trashPage;
  return `<div class="shell">${sidebar(ctx)}<div class="workspace">${header(ctx)}<main id="page" class="page page-${ctx.page}">${renderPage(ctx)}</main></div></div>`;
}

export function signin({ qr, code, message, loading }) {
  return `<div class="signin"><section class="signin-brand">
    <div class="signin-heading"><span class="brand-mark">${icon('logo',32)}</span><h1>高效 Todo</h1><p>任务、时间安排和记录，集中在一个工作台。</p></div>
    <div class="signin-modules">${['tasks','timeline','bills','notes','ai'].map(page=>`<span>${icon(page,18)}${pages[page]}</span>`).join('')}</div>
  </section><section class="signin-content"><div class="login-card"><h2>手机扫码登录</h2>
    <p>手机 App 中打开「账户与服务端」，选择「扫码登录桌面端」。</p>
    <div class="qr-box">${qr?'<canvas id="qr" role="img" aria-label="手机登录二维码"></canvas>':`<div class="qr-placeholder">${icon('grid',36)}<span>${loading?'正在获取二维码':'等待扫码'}</span></div>`}</div>
    ${code?`<div class="confirm-code">核对码 <strong>${h(code)}</strong></div>`:''}
    <div class="login-status" role="status">${h(message||'请在手机上确认相同的核对码。')}</div>
    ${action('刷新二维码','qr-refresh','sync','secondary')}</div></section></div>`;
}
