import {scopeView} from "./scope-tui.mjs";
import {Input, scrollIntoView, widthOf, wrap} from "tui";
import {bookCommand} from "./book/commands.mjs";
import {classification,detailFields,signedAmount} from "./book/transactions.mjs";
import {categoryEditor, categoryLabel} from "./category-tui.mjs";
import {matchEditor} from "./match-tui.mjs";
import {money} from "./spending.mjs";
import {accent, activate, clean, focus, layout, move, muted, reader, shortcut, strong, warning} from "./tui-layout.mjs";

const sources = {file:"File import", robinhood:"Robinhood", mercury:"Mercury", simplefin:"SimpleFIN"};
const origins = {user:"you",rule:"rule",adapter:"default"};
const reasons = {
  category_visibility:"Categories merged",
  activity:"Source activity", spending_label:"Classification corrected", line_label:"Line corrected",
  receipt:"Receipt recorded", rule:"Rule applied", loan_allocation:"Loan payment allocated",
  overlap_resolution:"Overlap reviewed", transfer_match:"Transfer matched", transfer_unmatch:"Transfer unlinked", amex_details:"Card details added",
};
const title = s => s ? s[0].toUpperCase()+s.slice(1).replaceAll("_"," ") : "";
const amount = row => signedAmount(row.amount_minor);
const alert = row => row.needs_review || row.status !== "posted" || row.lines.some(l => l.split_mismatch || (l.flow==="transfer" && !l.confirmed_transfer));

function historyView(path,row,revision,maxWidth) {
  const history = bookCommand("explain",[row.transaction_id],{offset:Math.max(0,row.version-100),limit:100},path);
  if (history.book_revision !== revision)
    throw new Error("Activity changed. Reopen the list to see the latest records.");
  const content = [[row.payee,strong],row.account];
  if (row.version > 100) content.push(["Latest 100 of "+row.version+" revisions",muted]);
  for (const r of history.revisions.reverse()) {
    content.push("");
    const side = r.postings.find(p => p.account_id === row.account_id);
    const reason = reasons[r.reason.kind] ?? title(r.reason.kind);
    content.push([r.reason.received_at.slice(0,10) + "   " + reason + (side ? " · " + amount(side) : ""),strong]);
    const classified = r.postings.filter(p=>p.decisions.length);
    for (const p of classified) {
      const decision = field => origins[p.decisions.find(d=>d.field===field)?.origin] ?? "unknown";
      const labels = [
        p.category_name && (["expense","income"].includes(p.category_id) ? "Uncategorized" : p.category_name) + " (" + decision("category") + ")",
        p.scope_id && (p.scope_name ?? title(p.scope_id)) + " (" + decision("scope") + ")",
      ].filter(Boolean);
      const part = classified.length > 1 ? money(Number(p.amount_minor)) + " · " : "";
      content.push("  " + part + (labels.join(" · ") || (p.system_role==="unresolved" ? "Uncategorized" : title(p.system_role))));
    }
  }
  return reader("Transaction history",content,undefined,maxWidth);
}

function transactionLines(row,width) {
  const lines = [];
  function priced(name,price,style) {
    const gap = width-widthOf(clean(name))-widthOf(price);
    if (gap >= 3) lines.push([name+" ".repeat(gap)+price,style]);
    else lines.push([name,style],[price,style]);
  }
  function field(label,value,style) {
    if (!value) return;
    const indent = Math.max(width >= 42 ? 14 : 10,label.length+1);
    const parts = wrap(clean(value),width-indent);
    parts.forEach((part,i) => lines.push([(i ? "" : label).padEnd(indent)+part,style]));
  }
  priced(row.payee,amount(row),strong);
  lines.push("");
  field("Date",row.day);
  field("Account",row.account);
  if (row.needs_review) field("Flag","Needs review",warning);
  field("Note",row.note);
  if (row.counterpart) field(row.counterpart.kind === "loan" ? "Loan" : BigInt(row.amount_minor) < 0n ? "To" : "From",row.counterpart.name);

  lines.push("");
  const loan = row.counterpart?.kind === "loan" || row.lines.some(line=>line.loan_allocation);
  if (row.status === "held") {
    lines.push(["Possible duplicate",warning],"Excluded from totals while you check for duplicate imports.");
  } else if (row.status === "pending") {
    lines.push(["Pending authorization",warning],"Excluded from posted totals until it settles.");
  } else if (loan || row.lines.length > 1) {
    lines.push([loan ? "Loan payment" : "Receipt split",accent]);
    if (loan && row.counterpart) priced("Principal",money(Number(row.counterpart.amount_minor)),strong);
    for (const line of row.lines) {
      priced(line.description || categoryLabel(line),money(Number(line.amount_minor)),strong);
      const label = [line.description && line.description !== line.category && categoryLabel(line),
        line.scope_name ?? title(line.scope_id)].filter(Boolean).join(" · ");
      if (label) lines.push(["  "+label,muted]);
    }
  } else {
    const [line] = row.lines;
    if (line?.description) field("Item",line.description);
    if (line && line.flow !== "transfer") {
      field("Type",title(line.flow));
      field("Category",classification(row),accent);
      field("Scope",line.scope_name ?? row.default_scope_name ?? title(line.scope_id ?? row.default_scope));
    } else field("Type",classification(row),accent);
    if (line?.split_mismatch) lines.push("The saved allocation no longer adds up to the posted amount.");
    else if (line?.flow === "transfer" && !line.confirmed_transfer)
      lines.push("Look for the matching payment in your other account. This is excluded from spending.");
  }
  lines.push("");
  field("Source",[sources[row.source] ?? row.source,title(row.type?.toLowerCase())].filter(Boolean).join(" · "),muted);
  for (const [label,value] of detailFields(row)) field(label,value);
  return lines;
}

function editable(row) {
  return row?.status === "posted" && !row.counterpart && row.lines.length &&
    row.lines.every(line => !line.split_mismatch && !line.loan_allocation);
}

function matchAction(row) {
  if (row?.status==="held") return ["m","resolve"];
  if (row?.counterpart && !row.lines.length && row.counterpart.kind!=="loan") return ["u","unlink"];
  if (editable(row) && row.lines.length===1 && row.lines[0].ref===row.transaction_id &&
      row.lines[0].flow==="transfer") return ["m","match"];
}

function noteEditor(path,row,revision,saved) {
  let draft = row.note ?? "", flagged = row.needs_review, confirmation, error;
  function preview(value,key) {
    if (!key || !activate(key)) return;
    try {
      const input = {note:value.trim() || null,needs_review:flagged};
      const proposal = bookCommand("note",[row.note_ref],{input:JSON.stringify(input)},path);
      if (proposal.base_revision!==revision) throw new Error("Activity changed. Reopen the list.");
      confirmation = reader("Transaction note",[
        [row.payee,strong],row.account+" · "+row.day+" · "+amount(row),"",
        [proposal.after.note ?? "No note",accent],
        flagged ? ["Needs review",warning] : "Unflagged",
      ],{
        label:"Save changes",short:"Save",back:"Cancel",
        run(open,frame,back) {
          bookCommand("apply",[proposal.token],{},path);
          back();
          saved(back);
        },
      });
    } catch (e) { error = e.message; }
  }
  return {
    keys(key,...args) {
      if (confirmation) return confirmation.keys(key,...args);
      if (key.name!=="up" && key.name!=="down") return false;
      flagged = !flagged;
      error = null;
      return true;
    },
    view(frame) {
      if (confirmation) return confirmation.view(frame);
      const {x,width,top,header,line,footer} = layout(frame,72);
      header("Transaction note");
      line(top+2,row.payee+" · "+amount(row),strong);
      line(top+3,flagged ? "↑↓ Needs review" : "↑↓ Unflagged",flagged ? warning : muted);
      line(top+4,"Note",accent);
      Input.Root(frame,{id:"transaction-note",defaultValue:draft,onSubmit:preview,
        onValueChange:value=>{draft=value;error=null;}},input=>Input.Field(input,{x,y:top+5,columns:width,rows:1}));
      line(top+7,error || "Leave blank to clear the note.",error ? warning : muted);
      footer("↑↓ toggle flag   Enter preview   Esc cancel","↑↓ flag  ↵ preview  Esc");
    },
  };
}

export function detail(path,row,revision,maxWidth,changed) {
  function saved(back) {
    const next = changed();
    // A saved edit can remove this transaction from the active filter.
    if (next.row?.evidence_id !== row.evidence_id) return back();
    row = next.row;
    revision = next.revision;
    view = screen();
  }
  function screen() {
    const keys = [];
    if (editable(row)) {
      keys.push(["c","category",open => open(categoryEditor(path,row,revision,saved)),"cat"]);
    }
    const action = matchAction(row);
    if (action) keys.push([...action,open => open(matchEditor(path,row,revision,saved))]);
    if (row.note_ref) keys.push(["n","note",open=>open(noteEditor(path,row,revision,saved))]);
    if (row.transaction_id) keys.push(["h","history",open => open(historyView(path,row,revision,maxWidth))]);
    return reader("Transaction",width => transactionLines(row,width),undefined,maxWidth,keys);
  }
  let view = screen();
  return {keys:(...args)=>view.keys(...args),view:frame=>view.view(frame)};
}

const tabs = [
  {label:"All",empty:"No transactions recorded."},
  {label:"Uncategorized",status:"uncategorized",empty:"No uncategorized payments."},
  {label:"Transfers",status:"unmatched",empty:"No unmatched transfers."},
  {label:"Overlaps",status:"held",empty:"No imports on hold."},
  {label:"Flagged",status:"flagged",empty:"No flagged transactions."},
];

export function transactionView(path,{account,maxWidth,rename,refresh}={}) {
  let search = "", editing = false, error;
  let selected = 0, offset = 0, height = 1, beforeSearch;
  let tab = 0;
  const pageSize = 100;
  const load = (at, payee, index=tab) => bookCommand("transactions",[],{
    account:account?.id, status:tabs[index].status, payee:payee || undefined,
    details:true,limit:pageSize,offset:at,
  },path);
  let report = load(0,search);
  function filter(value) {
    editing = false;
    const next = clean(value).trim();
    try {
      if (!next && beforeSearch) {
        ({report,selected,offset} = beforeSearch);
        beforeSearch = null;
      } else {
        const filtered = load(0,next);
        if (next && !search) beforeSearch = {report,selected,offset};
        report = filtered;
        selected = offset = 0;
      }
      search = next;
      error = null;
    } catch (e) { error = e.message; }
  }
  function reload(current,query,index) {
    let next = load(current.page.offset,query);
    if (next.page.total && !next.transactions.length)
      next = load(Math.max(0,next.page.total-pageSize),query);
    return {report:next,selected:Math.min(index,Math.max(0,next.page.total-1))};
  }
  function refreshPages() {
    ({report,selected} = reload(report,search,selected));
    if (beforeSearch) Object.assign(beforeSearch,reload(beforeSearch.report,"",beforeSearch.selected));
  }
  function changed() {
    refreshPages();
    refresh?.();
    return {row:report.transactions[selected-report.page.offset],revision:report.book_revision};
  }
  return {
    renamed(next) {
      account = next;
      refreshPages();
    },
    keys(key,open) {
      if (editing) {
        if (key.name === "escape") editing = false;
        else return false;
        return true;
      }
      if (key.name === "tab") {
        const next = (tab+(key.shift ? tabs.length-1 : 1)) % tabs.length;
        report = load(0,search,next);
        tab = next;
        selected = offset = 0;
        // Keep the payee, but Esc must never restore rows from another tab.
        beforeSearch = null;
        error = null;
        return true;
      }
      if (account && shortcut(key,"s")) {
        open(scopeView(path,{revision:report.book_revision,accountId:account.id,saved:changed}));
        return true;
      }
      if (rename && shortcut(key,"r")) { rename(open); return true; }
      if (key.text === "/") { editing = true; return true; }
      if (key.name === "escape" && (search || error)) { filter(""); return true; }
      const {page,transactions} = report;
      if (!page.total) return false;
      const row = transactions[selected-page.offset];
      const action = matchAction(row);
      if (action && shortcut(key,action[0])) {
        open(matchEditor(path,row,report.book_revision,changed));
        return true;
      }
      if (editable(row) && shortcut(key,"c")) {
        open(categoryEditor(path,row,report.book_revision,changed));
        return true;
      }
      if (key.name === "enter") {
        open(detail(path,row,report.book_revision,maxWidth,changed));
        return true;
      }
      const next = move(selected,key,height,page.total);
      if (next == null) return false;
      if (next < page.offset || next >= page.offset + transactions.length) {
        // Overlap adjacent batches so stepping back doesn't fetch another page.
        const batch = load(Math.max(0,Math.min(next-pageSize/2,page.total-pageSize)),search);
        if (batch.book_revision !== report.book_revision) {
          beforeSearch = null;
          filter(search);
          error = "Activity changed · refreshed";
          return true;
        }
        report = batch;
        offset = Math.max(0,page.offset+offset-batch.page.offset);
      }
      selected = next;
      return true;
    },
    view(frame) {
      const {x,rows,width,top,header,line,pair,select,footer} = layout(frame,maxWidth);
      const {page,transactions,review_counts:counts} = report;
      const {status,empty} = tabs[tab];
      const ordinal = page.total ? (selected+1)+" / "+page.total : "0 results";
      header(account?.name ?? "All accounts",ordinal);
      const labels = tabs.map(({label,status},i) =>
        (i === tab ? "› " : "")+label+(counts && status ? " "+counts[status] : ""));
      if (widthOf(labels.join("  ")) + 7 <= width) {
        let left = 0;
        const gap = widthOf(labels.join("    ")) + 7 <= width ? 4 : 2;
        labels.forEach((label,i) => {
          line(top+2,label,i === tab ? accent : muted,left);
          left += widthOf(label)+gap;
        });
        line(top+2,"[Tab]",muted,width-5);
      } else pair(top+2,labels[tab],"[Tab]",accent,muted);
      const start = top+4;
      const headings = start-1;
      height = Math.max(1,rows-start-1);
      const index = selected-page.offset;
      offset = scrollIntoView(offset,index,height,transactions.length);
      const visible = transactions.slice(offset,offset+height);
      const fullDate = width >= 46;
      const payee = fullDate ? 15 : 10;
      const change = width-1-Math.max(8,...visible.map(row => widthOf(amount(row))));
      const prioritizeAccount = !account && status != null;
      const tag = prioritizeAccount ? (change >= 80 ? change-21 : null) : change >= 55 ? change-24 : null;
      const accountColumn = prioritizeAccount ? (change >= 53 ? (tag ?? change)-21 : null)
        : !account && tag >= 60 ? tag-23 : null;
      if (editing) {
        line(headings,"Find  ",accent);
        Input.Root(frame,{id:"payee",defaultValue:search,placeholder:"Payee",onSubmit:filter},input =>
          Input.Field(input,{x:x+6,y:headings,columns:width-6,rows:1}));
      } else if (error) line(headings,error,warning);
      else if (search) line(headings,"Payee contains “"+search+"”   ·   Esc clear",accent);
      else {
        if (change > payee+2) line(headings,"Date",muted,3);
        line(headings,"Payee",muted,change > payee+2 ? payee : 3);
        if (accountColumn) line(headings,"Account",muted,accountColumn);
        if (tag) line(headings,status === "uncategorized" ? "Type" : "Category / status",muted,tag);
        line(headings,"Change",muted,width-7);
      }
      if (!transactions.length)
        line(start+1,search ? "No matching payees." : empty,muted);
      for (const [i,row] of visible.entries()) {
        const y = start+i, active = index===offset+i;
        if (active) select(y);
        const value = amount(row);
        const right = width - widthOf(value) - 1;
        const date = fullDate ? row.day : row.day.slice(5);
        const mark = row.status === "pending" ? "Pending · " : row.status === "held" ? "Held · " : row.needs_review ? "Flagged · " : "";
        if (change > payee+2) line(y,date,active ? focus : muted,3);
        const startName = change > payee+2 ? payee : 3;
        const endName = accountColumn ?? tag ?? change;
        const prefix = !tag && mark ? (endName-startName >= 17 ? mark : row.status === "pending" ? "◷ " : "! ") : "";
        line(y,prefix+row.payee,active ? focus : undefined,startName,endName-startName-1);
        if (accountColumn) line(y,row.account,active ? focus : muted,accountColumn,(tag ?? change)-accountColumn-1);
        if (tag) {
          const label = status === "uncategorized" && row.lines.length===1 && !row.lines[0].split_mismatch
            ? title(row.lines[0].flow) : classification(row);
          line(y,(row.needs_review ? "! " : "")+label,active ? focus : alert(row) ? warning : muted,tag,change-tag-1);
        }
        line(y,value,active ? focus : row.status !== "posted" ? warning : Number(row.amount_minor)>0 ? frame.theme.success : undefined,Math.max(2,right));
      }
      if (editing) footer("Enter search   Esc cancel");
      else {
        const row = transactions[index];
        const action = matchAction(row);
        const edits = [];
        if (action) edits.push(action.join(" "));
        if (editable(row)) edits.push("c category");
        const accountKeys = rename ? ["r rename","s scope"] : [];
        const keys = [...edits,"/ find",...accountKeys];
        footer(["↑↓ select","Enter details",...keys,"PgUp/PgDn page","Home/End jump","Esc back","q quit"].join("   "),
          ["↑↓ select","Enter details",...keys,"Home/End jump","Esc back","q quit"].join("   "),
          ["↑↓ select","Enter details",...keys,"Esc back","q quit"].join("   "),
          ["↑↓ select","↵ open",...keys,"Esc back"].join("  "),
          ["↵ open",...keys,"Esc"].join("  "),
          ["↵","/",...edits,...accountKeys,"Esc"].join(" "),
          ["↵","/",...edits,"Esc"].join(" "));
      }
    },
  };
}
