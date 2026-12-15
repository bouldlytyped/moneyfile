import {runApp, scrollIntoView, widthOf, wrap} from "tui";
import {accountInventory, describe, inventorySections} from "./accounts.mjs";
import {balanceSheet} from "./worth-tui.mjs";
import {holdingsView} from "./holdings-tui.mjs";
import {describePlan} from "./planning.mjs";
import {ledgerFile} from "./ledger.mjs";
import {providerNames} from "./book/bank-access.mjs";
import {accent, activate, browserApp, clean, focus, layout, move, muted, reader, shortcut, strong, warning} from "./tui-layout.mjs";
import {newAccountEditor} from "./new-account-tui.mjs";
import {nicknameEditor} from "./nickname-tui.mjs";
import {transactionView} from "./transactions-tui.mjs";

function details({row,id},maxWidth,rename,path,worth,saved,selection) {
  const [name,info,balance,date] = row.cells;
  const shortcuts = [["r","rename",rename]];
  if (row.plan) return reader(name,describePlan(row.plan).slice(name.length+3).split(" · "),undefined,maxWidth,shortcuts);
  if (row.brokerage || row.investment) {
    const account = worth.accounts.find(a=>a.account_id===id);
    return holdingsView(row,{account,path,day:worth.as_of,revision:worth.book_revision,maxWidth,rename,saved,selection});
  }
  const [cash] = row.manual;
  if (row.manual.length===1 && cash.cash_cents!=null) return reader(name,[
    [info+" · Manually reported",muted],"",["Balance   "+balance,strong],"As of     "+date,
    ...(cash.apy==null ? [] : ["APY       "+cash.apy+"%"]),
  ],undefined,maxWidth,shortcuts);
  return reader(name,[[balance+"   ·   "+date,strong],info,"",...row.manual.map(describe)],undefined,maxWidth,shortcuts);
}

function accountRows(inventory,provider,includeZero) {
  const entries = [];
  for (const section of inventorySections(inventory,{includeZero,showValuation:!!provider})) {
    for (const row of section.rows) {
      if (provider && row.activity?.source !== provider && !(row.brokerage && provider === "robinhood")) continue;
      const [name,info,value,date] = row.cells.map(clean);
      const target = section.headings[1] === "Target";
      entries.push({
        section,row,name,date,
        info:target ? "Saved " + value : info,
        amount:target ? info : value,
        id:row.activity?.id ?? row.brokerage?.account_id ?? row.manual?.[0].account_id ?? row.plan?.accountId ?? row.plan?.planId,
      });
    }
  }
  return entries;
}

// Measure once across sections so a longer balance never shifts the other columns.
function columnSizes(entries) {
  let name = 22, info = 16, amount = 7;
  for (const entry of entries) {
    name = Math.max(name,widthOf(entry.name));
    info = Math.max(info,widthOf(entry.info));
    amount = Math.max(amount,widthOf(entry.amount),widthOf(entry.section.total ?? ""));
  }
  return {name,info,amount,width:Math.min(122,Math.max(96,name+info+amount+23))};
}

function compactLines({section,name,info,date,amount},width) {
  const lines = [];
  const space = width-6-widthOf(amount);
  const asOf = date === "—" ? "" : section.headings[3]+" "+date;
  const stack = space < 12 || (width < 44 && widthOf(name) > space);
  for (const part of wrap(name,stack ? width-4 : space)) lines.push({name:part});
  if (stack) lines.push({amount});
  else lines[0].amount = amount;

  // On small screens keep the amount and date together when they fit.
  if (asOf && stack && widthOf(date) <= space) {
    lines.at(-1).meta = widthOf(asOf) <= space ? asOf : date;
  } else if (asOf && widthOf(info)+widthOf(asOf)+6 <= width) {
    lines.push({meta:info,date:asOf});
    return lines;
  } else if (asOf) lines.push({meta:asOf});
  for (const part of wrap(info,width-4)) lines.push({meta:part});
  return lines;
}

function tableLines({name,info,date,amount},nameWidth,infoWidth) {
  const names = wrap(name,nameWidth);
  const notes = widthOf(info) <= infoWidth ? [info] :
    info.split(" · ").flatMap(part => wrap(part,infoWidth));
  return Array.from({length:Math.max(1,names.length,notes.length)},(_,i) => ({
    name:names[i],info:notes[i],amount:i ? null : amount,date:i ? null : date,
  }));
}

export function accountList(inventory, path, provider, refresh) {
  let visible,all,sizes,summary,entries,selected = 0, offset = 0, height = 1;
  const canAdd = !provider && !!inventory.netWorth;
  function rebuild(includeZero,id) {
    all = accountRows(inventory,provider,true);
    if (provider) visible = accountRows(inventory,provider,false);
    else {
      ({entries:all,summary} = balanceSheet(inventory.netWorth,all));
      visible = all.filter(entry=>!entry.zero);
    }
    sizes = columnSizes(all);
    entries = includeZero ? all : visible;
    selected = Math.max(0,entries.findIndex(entry => entry.id === id));
  }
  rebuild(false);
  function reloadAccount(id) {
    inventory = accountInventory(path);
    rebuild(entries === all,id);
    // A new zero balance or the last position closing can hide the selected account.
    if (entries[selected]?.id !== id && all.some(item=>item.id===id)) {
      entries = all;
      selected = entries.findIndex(item=>item.id===id);
    }
    refresh?.(inventory);
  }
  function accountScreen() {
    const entry = entries[selected];
    if (!entry.row) return reader(entry.name,[entry.amount+" · "+entry.date,entry.explanation ?? entry.info]);
    let view;
    const reload = () => reloadAccount(entry.id);
    function showDetails(selection) {
      return details(entries[selected],sizes.width,rename,path,inventory.netWorth,state=>{
        reload();
        view = showDetails(state);
      },selection);
    }
    function rename(open) {
      const {id,row,name} = entries[selected];
      const original = row.plan?.originalName ?? inventory.netWorth.accounts.find(a => a.account_id === id)?.original_name;
      open(nicknameEditor(path,{id,name,original,revision:inventory.netWorth.book_revision,plan:!!row.plan?.planId},() => {
        reload();
        const next = entries[selected];
        if (next.row.activity) view.renamed(next.row.activity);
        else view = showDetails(view.selection);
      }));
    }
    const {row} = entries[selected];
    view = row.activity ? transactionView(path,{account:row.activity,maxWidth:sizes.width,rename,refresh:reload}) : showDetails();
    return {
      keys:(...args) => view.keys(...args),
      view:frame => view.view(frame),
    };
  }
  return {
    keys(key,open) {
      if (canAdd && (shortcut(key,"n") || (!all.length && activate(key)))) {
        open(newAccountEditor(path,inventory.netWorth.book_revision,reloadAccount));
        return true;
      }
      if (key.text === "z" && !key.ctrl && !key.alt && visible.length !== all.length) {
        const id = entries[selected]?.id;
        entries = entries === visible ? all : visible;
        const index = entries.findIndex(entry => entry.id === id);
        selected = index >= 0 ? index : Math.max(0,Math.min(selected,entries.length-1));
        offset = 0;
        return true;
      }
      if (!entries.length) return false;
      if (key.name === "enter") {
        open(accountScreen());
        return true;
      }
      const next = move(selected,key,height,entries.length);
      if (next == null) return false;
      selected = next;
      return true;
    },
    view(frame) {
      const {rows,width,top,header,line,pair,select,footer} = layout(frame,sizes.width);
      header(provider ? providerNames[provider]+" accounts" : "Balances", entries.length ? (selected+1)+" / "+entries.length : "");
      let start = top+2;
      if (summary) {
        const {value,gaps} = summary;
        const note = gaps + (gaps === 1 ? " account" : " accounts") + " to check";
        pair(start,"Net worth",value+" ",strong);
        if (gaps && width >= 15+note.length+value.length) line(start,"· "+note,warning,10);
        else if (gaps) line(++start,note,warning);
        start++;
      }
      if (!entries.length) {
        line(top+4,all.length ? "All balances are zero." : "No accounts recorded yet.",muted);
        if (canAdd && !all.length) {
          select(top+6);
          pair(top+6,width>=30 ? " › Add manual account" : " › Add account","[Enter] ",focus);
        }
        if (canAdd && all.length) footer("n new account   z show zeros   Esc back","n new   z show zeros   Esc");
        else footer(all.length ? "z show zeros   Esc back" : "Esc back   q quit");
        return;
      }
      if (rows >= 18) start++;
      height = rows-start-1;
      const amountAt = width-1-sizes.amount;
      const dateAt = amountAt-12;
      const room = dateAt-7;
      const compact = room < 34;
      const infoWidth = Math.min(sizes.info,Math.max(16,Math.round(room*0.44),room-sizes.name));
      const infoAt = dateAt-2-infoWidth;
      const lines = [];
      const current = entries[selected];
      let first, last;
      for (const [i,entry] of entries.entries()) {
        const {section} = entry;
        const group = entries[i-1]?.section !== section;
        if (group) {
          if (i && rows >= 20) lines.push(null);
          lines.push({section});
        }
        if (entry === current) first = lines.length;
        const parts = compact ? compactLines(entry,width) : tableLines(entry,infoAt-5,infoWidth);
        for (const [j,part] of parts.entries()) lines.push({entry,marker:j===0,...part});
        if (entry === current) {
          last = lines.length-1;
          if (group && last-first+1 < height) first--;
        }
      }
      offset = scrollIntoView(offset,Math.min(last,first+height-1),height,lines.length);
      offset = scrollIntoView(offset,first,height,lines.length);
      for (const [i,item] of lines.slice(offset,offset+height).entries()) {
        if (!item) continue;
        const y = start+i;
        if (item.section) {
          const {title,headings,total} = item.section;
          const label = headings[1] === "Target" ? "Target" : headings[2];
          pair(y,title,total ? total+" " : compact ? "" : label+" ",accent,total ? accent : muted);
          if (!compact) line(y,headings[3],muted,dateAt);
          continue;
        }
        const active = item.entry === current;
        if (active) select(y,item.marker);
        if (item.name) line(y,item.name,active ? focus : undefined,3);
        const style = active ? focus : item.entry.problem ? warning : muted;
        if (item.info) line(y,item.info,style,infoAt);
        if (item.meta) line(y,item.meta,style,3);
        if (item.date) line(y,item.date,active ? focus : muted,compact ? width-1-widthOf(item.date) : dateAt);
        if (item.amount) line(y,item.amount,active ? focus : strong,width-1-widthOf(item.amount));
      }
      const zeros = all.length === visible.length ? "" : entries === visible ? "z show zeros   " : "z hide zeros   ";
      const add = canAdd ? "n new account   " : "";
      footer("↑↓ select   Enter open   "+add+zeros+"Home/End jump   Esc back   q quit",
        "↑↓ select   Enter open   "+add+zeros+"Esc back   q quit",
        "↑↓  ↵ open  "+add+zeros+"Esc back",
        "↵ open  "+(canAdd ? "n new  " : "")+(zeros ? "z zeros " : "")+"Esc");
    },
  };
}

export function accountsView(inventory, quit, path = ledgerFile) {
  return browserApp(accountList(inventory,path),quit);
}

export function showAccounts(inventory) {
  const app = runApp(accountsView(inventory,() => app.stop()));
  return app.done();
}
