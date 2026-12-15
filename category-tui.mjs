import {assignableScopes,nextScope} from "./scope-tui.mjs";
import {uncategorized} from "./book/flows.mjs";
import {Input,scrollIntoView,widthOf} from "tui";
import {bookCommand} from "./book/commands.mjs";
import {signedAmount} from "./book/transactions.mjs";
import {matchEditor} from "./match-tui.mjs";
import {money} from "./spending.mjs";
import {accent,activate,clean,focus,layout,move,muted,reader,shortcut,strong,warning} from "./tui-layout.mjs";

const stale = "Activity changed. Reopen the list before editing.";
export const categoryLabel = line => line.flow === "transfer" ?
  (line.confirmed_transfer ? "Transfer" : "Unmatched transfer") : uncategorized(line.category_id) ? "Uncategorized" : line.category;

function choices(path,revision) {
  const items = [];
  let offset = 0;
  do {
    const result = bookCommand("categories",[],{offset,limit:1000},path);
    if (result.book_revision !== revision) throw new Error(stale);
    items.push(...result.categories);
    offset = result.page.next_offset;
  } while (offset !== null);
  return items.map(c=>uncategorized(c.id) ? {...c,name:"Uncategorized"} : c);
}

function ruleLines(row,proposal,name,scope,categories,label) {
  const {rule} = proposal;
  const names = new Map(categories.map(c=>[c.id,c.name]));
  const count = rule.changed.length;
  const total = rule.changed.reduce((sum,tx)=>sum+BigInt(tx.before[0].amount_minor),0n);
  const both = rule.direction === "both";
  const direction = both ? "Money in and out" : rule.direction === "inflow" ? "Money in only" : "Money out only";
  const amount = money(Math.abs(Number(row.amount_minor)));
  const lines = [
    [direction,strong],
    ["d   "+(both ? (BigInt(row.amount_minor)>0n ? "Use money in only" : "Use money out only") : "Include both directions"),accent],
    ["a   "+(rule.amount_minor ? amount+" only · clear" : "Match only "+amount),accent],
    ...(row.description?.trim() ? [[rule.description ? "m   Exact description · clear" : "m   Match description",accent],
      "Description   "+row.description] : []),
    "Payee     "+rule.payee.trim(),"Account   "+row.account,
    [label(name,scope),accent],"",
    "Apply to future payments that match all selected conditions.",
    ...(both ? [["Remembered choices for a single direction take priority.",warning]] : []),
    ...(rule.both_directions_rule_id ? [["Your earlier rule for both directions stays active. It can still match "+
      (rule.direction==="inflow" ? "money out." : "money in."),warning]] : []),
    ...(proposal.schema_upgrade ? [["Saves a backup and upgrades this file. Older versions cannot open it.",warning]] : []),
    "",
    [count+" existing "+(count === 1 ? "transaction" : "transactions")+" will change"+(count ? "   ·   "+signedAmount(total) : ""),strong],
  ];
  for (const tx of rule.changed) {
    const prior = tx.before[1];
    const was = label(names.get(prior.category_id) ?? "Uncategorized",prior.scope_id);
    lines.push(tx.day+"   "+signedAmount(tx.before[0].amount_minor).padStart(12)+"   "+was);
  }
  return lines;
}

export function categoryEditor(path,row,revision,saved) {
  const categories = choices(path,revision);
  const directory=bookCommand("scopes",[],{},path);
  if (directory.book_revision!==revision) throw new Error(stale);
  const optionsByScope=assignableScopes(directory.scopes);
  const scopes=Object.fromEntries(optionsByScope.map(s=>[s.id,s.name]));
  const label=(name,id)=>[name,scopes[id]].filter(Boolean).join(" · ");
  const split = row.lines.length > 1;
  const canMatch = !split && row.lines[0].ref===row.transaction_id;
  const parts = row.lines.map(line => ({
    name:line.description || categoryLabel(line),amount:money(Number(line.amount_minor)),
  }));
  let pickingLine = split, part = 0, index = 0, offset = 0, height = 1;
  let scope, draft, kind, error, confirmation, rulePreview, makeRule;
  let options;
  function setType(next) {
    kind=next;
    options=categories.filter(c=>c.kind===kind);
    const current = row.lines[part].category_id;
    index = options.findIndex(c=>c.id===current);
    if (index<0) index=options.findIndex(c=>c.id===kind);
    offset=0;
  }
  function selectLine() {
    const line = row.lines[part];
    scope = line.scope_id ?? row.default_scope ?? "household";
    setType(line.flow==="income" ? "income" : "expense");
    pickingLine = false;
    offset = 0;
  }
  if (!split) selectLine();

  function propose(input) {
    const proposal = bookCommand("categorize",[row.lines[part].ref],{input:JSON.stringify(input)},path);
    if (proposal.base_revision !== revision || proposal.transaction_id !== row.transaction_id) throw new Error(stale);
    return proposal;
  }
  function save(proposal,caption) {
    return {label:caption,short:proposal.rule ? "Save rule" : makeRule ? "This one only" : "Save",back:"Cancel",
      scrollFooter:!proposal.rule && makeRule ? ["r preview rule   ↑↓ scroll   Esc back","r rule  ↑↓ more  Esc"] : undefined,
      run(open,frame,back) {
        try {
          bookCommand("apply",[proposal.token],{},path);
        } catch (e) {
          confirmation = rulePreview = null;
          error = e.message.startsWith("stale_preview") ? stale : e.message;
          return;
        }
        back();
        saved(back);
      },
    };
  }
  function preview(item) {
    const line = row.lines[part];
    const input = {};
    let name = item.name;
    if (item.scope) {
      input.scope = item.scope;
      if (line.confirmed_transfer) throw new Error("Already marked as "+item.name+".");
    } else {
      if (scope !== line.scope_id) input.scope = scope;
      if (draft !== undefined) {
        name = draft.trim();
        if (!name || /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(name))
          throw new Error("Enter a name on one line.");
        if (categories.some(c=>c.kind === kind && c.name.toLowerCase() === name.toLowerCase()))
          throw new Error("That category already exists. Choose it from the list.");
        input.new_category = {name,kind};
      } else if (item.id !== line.category_id) input.category = item.id;
    }
    const canRemember = !item.scope && !split && line.ref === row.transaction_id &&
      line.flow !== "transfer" && row.payee !== row.type &&
      (draft !== undefined || !uncategorized(item.id));
    makeRule = canRemember ? (filters = {}) => {
      const proposal = propose({remember:true,scope,...filters,...(input.new_category ? {new_category:input.new_category} : {category:item.id})});
      const title = proposal.rule.version > 1 ? "Update rule" : "Create rule";
      const count = proposal.rule.changed.length;
      const toggle = (key,value) => open => {
        try { makeRule({...filters,[key]:filters[key] ? undefined : value}); }
        catch (e) { open(reader("Could not change rule",[e.message])); }
      };
      const shortcuts = [["d","direction",toggle("direction","both")],
        ["a","amount",toggle("amount_minor",String(Math.abs(Number(row.amount_minor))))]];
      if (row.description?.trim()) shortcuts.push(["m","description",toggle("description",row.description)]);
      rulePreview = reader(title+" · "+count+(count === 1 ? " change" : " changes"),
        ruleLines(row,proposal,name,scope,categories,label),save(proposal,"Save and apply rule"),
        undefined,shortcuts);
    } : null;
    if (!Object.keys(input).length) {
      if (!makeRule) throw new Error("Choose a different category or scope.");
      confirmation = reader("Current category",[
        [row.payee,strong],row.account,"",[label(name,scope),accent],"",
        ["r   Preview rule for past and future payments",strong],
      ]);
      return;
    }
    const proposal = propose(input);
    const after = proposal.after.find(l=>l.ref === line.ref);
    const expected = item.scope === "transfer" ? "transfer_in_transit" : "unresolved";
    if (!after || (item.scope ? after.reason !== expected :
        after.scope !== scope || !after.category || (item.id && item.id !== after.category)))
      throw new Error("This line could not be changed. Check its allocation.");
    confirmation = reader("Change category",[
      [row.payee,strong],row.account,
      row.day+" · "+(split ? parts[part].name+" · "+parts[part].amount : signedAmount(row.amount_minor)),"",
      ["Current",muted],label(categoryLabel(line),line.scope_id),"",
      [item.scope ? "New type" : "New "+kind+" category",muted],[label(name,after.scope),accent],
      ...(makeRule ? ["",["r   Preview rule for past and future payments",strong]] : []),
    ],save(proposal,makeRule ? "Save this transaction only" : "Save change"));
  }
  function attempt(run) {
    error = null;
    try { run(); } catch (e) { error = e.message; }
  }
  return {
    keys(key,open,frame,back) {
      if (key.name === "escape") {
        error = null;
        if (rulePreview) rulePreview = null;
        else if (confirmation) confirmation = null;
        else if (draft !== undefined) { draft = undefined; setType(kind); }
        else if (split && !pickingLine) { pickingLine = true; offset = 0; }
        else back();
        return true;
      }
      if (rulePreview) return rulePreview.keys(key,open,frame,back);
      if (confirmation) {
        if (makeRule && shortcut(key,"r")) {
          try { makeRule(); }
          catch (e) { open(reader("Could not create rule",[[e.message,warning]])); }
          return true;
        }
        return confirmation.keys(key,open,frame,back);
      }
      if (draft !== undefined) {
        if (!["up","down"].includes(key.name)) return false;
        kind = kind === "expense" ? "income" : "expense";
        error = null;
        return true;
      }
      error = null;
      if (!pickingLine) {
        if (key.name === "tab") { scope = nextScope(optionsByScope,scope,key.shift); return true; }
        if (key.name==="left" || key.name==="right") { setType(kind==="expense" ? "income" : "expense"); return true; }
        if (shortcut(key,"n")) { draft = ""; return true; }
        if (canMatch && shortcut(key,"m")) {
          open(matchEditor(path,row,revision,close=>{ close(); saved(close); }));
          return true;
        }
        if (shortcut(key,"t")) { attempt(()=>preview({name:"Transfer",scope:"transfer"})); return true; }
      }
      if (activate(key)) {
        if (pickingLine) selectLine();
        else attempt(()=>preview(options[index]));
        return true;
      }
      const next = move(pickingLine ? part : index,key,height,pickingLine ? parts.length : options.length);
      if (next == null) return false;
      if (pickingLine) part = next;
      else index = next;
      return true;
    },
    view(frame) {
      const {x,rows,width,top,header,line,select,footer} = layout(frame,72);
      if (rulePreview || confirmation) {
        (rulePreview ?? confirmation).view(frame);
        return;
      }
      header(pickingLine ? "Choose a receipt line" : draft !== undefined ? "New category" : "Change category");
      let y = top+2;
      const context = split && !pickingLine ? parts[part].name+" · "+parts[part].amount : row.payee;
      line(y++,context,strong);
      if (rows >= 14) line(y++,row.account+" · "+row.day+" · "+signedAmount(row.amount_minor),muted);
      if (rows >= 16) y++;
      if (draft !== undefined) {
        line(y++,"↑↓ "+(kind === "expense" ? "Expense" : "Income")+" · "+scopes[scope],accent);
        line(y++,"Category name",muted);
        Input.Root(frame,{id:"new-category",defaultValue:draft,onValueChange:value=>{draft=value;error=null;},
          onSubmit:(value,key)=>{
            if (!key || !activate(key)) return;
            draft=value;
            attempt(()=>preview({}));
          }},input=>Input.Field(input,{x,y,columns:width,rows:1}));
        footer("↑↓ change type   Enter preview   Esc cancel","↑↓ type  ↵ preview  Esc");
      } else {
        const items = pickingLine ? parts : options;
        const selected = pickingLine ? part : index;
        if (!pickingLine) {
          if (rows >= 14) line(y++,"Current   "+categoryLabel(row.lines[part]),muted);
          line(y++,"←→ "+(kind==="income" ? "Income" : "Expense")+"   Tab "+scopes[scope],accent);
          if (rows >= 16) y++;
          const actions = width >= 46 ? "n new category    t mark transfer"+(canMatch?"    m match":"")
            : canMatch ? "n new  t transfer  m match" : "n new    t transfer";
          line(Math.min(rows-3,y+items.length+1),actions,strong);
        }
        height = Math.max(1,rows-y-(pickingLine ? 1 : 4));
        offset = scrollIntoView(offset,selected,height,items.length);
        for (const [i,choice] of items.slice(offset,offset+height).entries()) {
          const active = i+offset === selected;
          const hint = choice.amount ?? (width >= 42 && choice.id === row.lines[part].category_id ? "current" : "");
          const right = width-widthOf(clean(hint))-1;
          if (active) select(y);
          line(y,choice.name,active ? focus : undefined,3,right-4);
          line(y++,hint,active ? focus : muted,right);
        }
        const action = pickingLine ? "choose" : "preview";
        footer("↑↓ select   Enter "+action+"   Esc back   q quit","↑↓  ↵ "+action+"  Esc back");
      }
      if (error) line(rows-2,error,warning);
    },
  };
}
