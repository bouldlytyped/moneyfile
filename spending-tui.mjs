import {nextScope,scopeView} from "./scope-tui.mjs";
import {scrollIntoView,widthOf} from "tui";
import {readMonth,readTrends,shiftMonth} from "./spending.mjs";
import {trendsTable} from "./trends-table.mjs";
import {categoryHistory} from "./book/category-trends.mjs";
import {flowKey as groupKey} from "./book/flows.mjs";
import {categoryPicker,categoryTable} from "./category-trends-tui.mjs";
import {dollarsAndCents} from "./accounts.mjs";
import {bookCommand} from "./book/commands.mjs";
import {detail} from "./transactions-tui.mjs";
import {accent,activate,clean,focus,layout,move,muted,shortcut,strong,warning} from "./tui-layout.mjs";

const monthName = (month,short) => new Date(month+"-01T00:00:00Z").toLocaleDateString("en-US",
  {month:short?"short":"long",year:"numeric",timeZone:"UTC"});

export function spendingView(path,refresh) {
  let scope = "household", report, index = 0, offset = 0, height = 1;
  let table,trendOffset=0,history,drawHistory,fromMonth=false;
  function load(month,key,id=scope) {
    const next = readMonth(path,month,id);
    scope = next.scope;
    next.categories.sort((a,b)=>Number(b.type==="income")-Number(a.type==="income"));
    report = next;
    table = null;
    history = null;
    index = Math.max(0,next.categories.findIndex(g=>groupKey(g)===key));
    offset = 0;
  }
  function showCategory(group) {
    history=group ? categoryHistory(report,group) : null;
    drawHistory=history ? categoryTable(history) : null;
  }
  function showTrends(month,id=scope,group) {
    const next=readTrends(path,month,id);
    table=trendsTable(next);
    report=next;
    scope=next.scope;
    index=Math.max(0,next.months.findIndex(row=>row.month===month));
    showCategory(group);
  }
  function changeScope(id) {
    if (table) showTrends(report.months[index]?.month,id,history?.category);
    else load(report.month,undefined,id);
  }
  function drawTrends(frame,ui,y) {
    const {rows,width,line,pair,select,footer}=ui;
    const {labels,sizes}=table;
    const free=width-4-sizes.reduce((a,b)=>a+b,0);
    const stacked=free<6;
    let right=3;
    const ends=sizes.map((size,i)=>{
      right+=size;
      return right+Math.floor(free*i/3);
    });
    if (!stacked) {
      line(y,labels[0],muted,3);
      for (let i=1;i<4;i++) line(y,labels[i],muted,ends[i]-labels[i].length);
      y++;
    }
    height=Math.max(1,Math.floor((rows-y-1)/(stacked?4:1)));
    trendOffset=scrollIntoView(trendOffset,index,height,table.rows.length);
    for (let n=trendOffset;n<Math.min(trendOffset+height,table.rows.length);n++) {
      const active=n===index, cells=table.rows[n];
      const net=BigInt(report.months[n].net_minor);
      const netStyle=net>0n ? frame.theme.success : net<0n ? frame.theme.destructive : strong;
      if (active) select(y);
      line(y,cells[0],active?focus:stacked?strong:undefined,3);
      for (let i=1;i<4;i++) {
        const style=i===3 ? netStyle : undefined;
        if (stacked) pair(++y,"   "+labels[i],cells[i]+" ",muted,style);
        else line(y,cells[i],active?focus:style,ends[i]-cells[i].length);
      }
      y++;
    }
    footer("↑↓ select   Enter open month   c category   s scopes   Esc back   q quit",
      "↑↓ month  ↵ open  c category  s scopes  Esc","↵ month  c category  Esc");
  }
  const scopeName=()=>report.scopes.find(s=>s.id===scope).name;
  showTrends();
  function drill(group) {
    const key = groupKey(group);
    const read = (position=index) => {
      if (!history) return report;
      const monthly=readMonth(path,history.months[position].month,scope);
      if (monthly.book_revision!==report.book_revision) throw new Error("The file changed. Reopen Trends.");
      return monthly;
    };
    let monthly=read();
    const items = () => monthly.entries.filter(e=>groupKey(e)===key && (!history || e.day<=history.months[index].end));
    let entries = items(), cursor = 0, scroll = 0, size = 1;
    const transaction = entry => {
      const result = bookCommand("transactions",[],{transaction:entry.transaction_id,details:true},path);
      if (result.book_revision !== report.book_revision || result.transactions.length !== 1)
        throw new Error("The file changed. Reopen Trends.");
      return result.transactions[0];
    };
    function changed() {
      const ref = entries[cursor].ref;
      if (history) showTrends(monthly.month,scope,group);
      else load(monthly.month,key);
      monthly=read();
      refresh();
      entries = items();
      const found = entries.findIndex(e=>e.ref===ref);
      cursor = found >= 0 ? found : Math.max(0,Math.min(cursor,entries.length-1));
      return {row:found>=0 ? transaction(entries[found]) : null,revision:report.book_revision};
    }
    return {
      keys(key,open) {
        if (history && (key.name==="left" || key.name==="right")) {
          const next=index+(key.name==="left"?1:-1);
          if (history.months[next]) {
            monthly=read(next);
            index=next;
            entries=items();
            cursor=scroll=0;
          }
          return true;
        }
        if (!entries.length) return false;
        if (activate(key)) {
          open(detail(path,transaction(entries[cursor]),report.book_revision,96,changed));
          return true;
        }
        const next = move(cursor,key,size,entries.length);
        if (next==null) return false;
        cursor=next;
        return true;
      },
      view(frame) {
        const {rows,width,top,header,line,select,footer} = layout(frame);
        const current = history ? history.months[index] : monthly.categories.find(g=>groupKey(g)===key);
        header(group.name,dollarsAndCents(current?.amount_minor ?? 0));
        const context = [monthName(monthly.month,width<42),group.type==="income"?"Income":"Spending"];
        if (report.scopes.length>1) context.push(scopeName());
        line(top+2,context.join(" · "),muted);
        const start=top+4;
        size=rows-start-1;
        scroll=scrollIntoView(scroll,cursor,size,entries.length);
        if (!entries.length) line(start,history ? "No payments this month." : "No remaining entries.",muted);
        for (const [i,item] of entries.slice(scroll,scroll+size).entries()) {
          const y=start+i, active=i+scroll===cursor;
          const amount=dollarsAndCents(item.amount_minor);
          const date=width>=50 ? item.day : item.day.slice(5);
          const x=width>=38 ? date.length+5 : 3;
          const right=width-1-widthOf(amount);
          const showScope=scope==="all" && right-x>=35;
          const scopeAt=showScope ? right-18 : right;
          const account=scopeAt-x>=46 ? scopeAt-23 : null;
          if (active) select(y);
          if (x>3) line(y,date,active?focus:muted,3);
          line(y,[item.payee,item.description].filter(Boolean).join(" · "),active?focus:undefined,x,(account??scopeAt)-x-1);
          if (account) line(y,item.account,active?focus:muted,account,22);
          if (showScope) line(y,report.scopes.find(s=>s.id===item.scope)?.name,active?focus:muted,scopeAt,17);
          line(y,amount,active?focus:strong,right);
        }
        if (history) footer("←→ month   ↑↓ select   Enter details   Esc back","←→ month  ↵ details  Esc");
        else footer("↑↓ select   Enter details   Esc back   q quit","↑↓  ↵ details  Esc back");
      },
    };
  }
  return {
    keys(key,open) {
      if (history && (key.name==="escape" || shortcut(key,"t"))) {
        if (fromMonth && key.name==="escape") load(report.months[index].month,groupKey(history.category));
        else showCategory(null);
        return true;
      }
      if (shortcut(key,"c")) {
        if (table) {
          if (!history) fromMonth=false;
          open(categoryPicker(report,history?.category,showCategory));
        } else if (report.categories.length) {
          showTrends(report.month,scope,report.categories[index]);
          fromMonth=true;
        }
        return true;
      }
      if (!table && (shortcut(key,"t") || key.name==="escape")) {
        showTrends(report.month);
        return true;
      }
      if (shortcut(key,"s")) {
        open(scopeView(path,{revision:report.book_revision,current:scope,saved:id=>{
          changeScope(id);
          refresh();
        }}));
        return true;
      }
      if (key.name==="tab" && report.scopes.length>1) {
        changeScope(nextScope(report.scopes,scope,key.shift));
        return true;
      }
      if (table) {
        if (!report.months.length) return false;
        if (activate(key) || shortcut(key,"t")) {
          if (history) open(drill(history.category));
          else load(report.months[index].month);
          return true;
        }
        const next=move(index,key,height,report.months.length);
        if (next==null) return false;
        index=next;
        return true;
      }
      if (key.name==="left" || key.name==="right") {
        const month=shiftMonth(report.month,key.name==="left"?-1:1);
        if (month) load(month);
        return true;
      }
      if (!report.categories.length) return false;
      if (activate(key)) { open(drill(report.categories[index])); return true; }
      const next=move(index,key,height,report.categories.length);
      if (next==null) return false;
      index=next;
      return true;
    },
    view(frame) {
      const ui=layout(frame,72);
      const {rows,width,top,header,line,pair,select,footer} = ui;
      const compact=rows<17;
      const title=table ? "Trends" : "Income & Spending";
      const selector=report.scopes.length>1 ? scopeName()+" [Tab]" : "";
      if (history) {
        height=drawHistory(ui,index,selector || (width>=54 ? scopeName() : ""));
        return;
      }
      if (widthOf(title)+widthOf(selector)+1<=width) header(title,selector);
      else {
        line(top,title,accent);
        if (widthOf(selector)<=width) line(top+1,selector,muted);
        else pair(top+1,scopeName(),"[Tab]",muted);
      }
      let y=top+2;
      if (table) {
        if (!report.months.length) {
          line(y,"No posted activity.",muted);
          footer("s scopes   Esc back   q quit","s scopes  Esc back");
          return;
        }
        const held=report.months[index].held_count;
        if (held) line(y++,held+" on hold this month",warning);
        return drawTrends(frame,ui,y+Number(!compact));
      }
      const month="‹ "+monthName(report.month,width<40)+" ›";
      const note=report.held.length ? report.held.length+" on hold" : "";
      const fitsMonth=widthOf(month)+widthOf(note)+2<=width;
      pair(y++,month,fitsMonth?note:"",accent,warning);
      if (!compact) y++;
      pair(y++,"Cash flow",fitsMonth?"":note,accent,warning);
      for (const [label,value] of [["Income",report.income_minor],["Spending",report.spending_minor],["Net",report.net_minor]]) {
        const style=label==="Net"?strong:undefined;
        pair(y++,"   "+label,dollarsAndCents(value)+" ",style,style);
      }
      if (!compact) y++;
      const groups=report.categories;
      if (!groups.length) line(y,"No posted activity.",muted);
      // Keep the cursor on categories. Repeat the section heading at the
      // top when scrolling, and leave room for the first row under each one.
      const capacity=rows-y-2;
      const mixed=groups.length>0 && groups[0].type!==groups.at(-1).type;
      const paged=groups.length+Number(mixed)>capacity;
      height=Math.max(1,capacity-Number(mixed));
      offset=scrollIntoView(offset,index,capacity,groups.length);
      if (mixed && groups[offset].type!==groups[index].type && index-offset===capacity-1) offset++;
      for (let i=offset;i<groups.length && y<rows-1;i++) {
        const group=groups[i];
        if (i===offset || group.type!==groups[i-1].type) {
          if (y+1>=rows-1) break;
          if (i!==offset && groups.length+2<=capacity) y++;
          const position=paged && i===offset ? (index+1)+" / "+groups.length : "";
          pair(y++,group.type==="income"?"Income":"Spending",position,accent,muted);
        }
        const active=i===index;
        const amount=dollarsAndCents(group.amount_minor);
        const right=width-widthOf(amount)-1;
        if (active) select(y);
        line(y,clean(group.name),active?focus:undefined,3,right-4);
        line(y++,amount,active?focus:strong,right);
      }
      footer("←→ month   ↑↓ category   Enter open   c history   s scopes   Esc back",
        "←→ month  ↑↓  ↵ open  c history  t trends  Esc","←→ month  c history  Esc");
    },
  };
}
