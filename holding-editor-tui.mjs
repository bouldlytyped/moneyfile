import {Input,wrap} from "tui";
import {bookCommand} from "./book/commands.mjs";
import {accent,actionMenu,activate,clean,layout,muted,reader,strong,warning} from "./tui-layout.mjs";

// Compare decimal strings without reducing fractional units to a JS number.
const decimal = text => text.trim().replace(/^\./,"0.").replace(/^0+(?=\d)/,"")
  .replace(/(\.\d*?[1-9])0+$|\.0+$/,"$1");

export function holdingEditor(path,{manual=[],revision,current,saved,newAccount}) {
  const account = newAccount?.account ?? manual[0].account;
  const accountType = newAccount?.accountType ?? manual[0].account_type;
  const reported = manual.some(item=>item.total_cents != null);
  const stale = "The file changed. Reopen Moneyfile before editing holdings.";
  let step,adding,crypto,symbol,quantity,previous,error,confirmation;
  function start(action) {
    adding = action==="add";
    previous = adding ? undefined : current.record;
    crypto = previous ? current.kind==="crypto" : accountType==="Crypto wallet";
    symbol = previous ? current.symbol : "";
    quantity = "";
    error = null;
    step = previous ? "quantity" : "symbol";
    if (action==="remove") {
      step = "remove";
      preview("0");
    }
  }
  const actions = [
    ...(current ? [{label:current.closed ? "Restore holding" : "Change quantity",short:current.closed ? "Restore" : "Quantity",
      run:()=>start("change"),help:"Enter the total you hold now."}] : []),
    {label:"Add holding",run:()=>start("add"),help:"Add shares or crypto units to this account."},
    ...(current && !current.closed ? [{label:"Remove holding",short:"Remove",
      run:()=>start("remove"),help:"Record zero and keep the earlier observations."}] : []),
  ];
  const menu = actionMenu({
    title:"Edit holdings",items:()=>actions,
    details:(_,action)=>[[account,strong],...(current ? [[current.symbol+" · "+current.units+" "+current.kindLabel.toLowerCase(),accent]] : []),
      "",action.help],
  });
  if (newAccount) start("add");

  function preview(value) {
    const asset = (crypto ? "crypto/" : "")+symbol;
    const remove = value==="0";
    if (remove && !previous) { error = "Enter a quantity above zero."; return; }
    if (previous && decimal(previous.quantity)===value) { error = "Enter a different quantity."; return; }
    const input = {kind:previous ? "quantity" : "position",account,accountType,symbol,[crypto?"units":"shares"]:value};
    let proposal;
    try {
      if (newAccount) return newAccount.preview(input);
      proposal = bookCommand("holding",[],{input:JSON.stringify(input)},path);
      if (proposal.base_revision!==revision) throw new Error(stale);
    } catch (e) {
      if (step==="remove") confirmation = reader("Remove holding",[[e.message,warning]],{label:"Back"});
      else error = e.message;
      return;
    }
    const title = remove ? "Remove holding" : !previous ? "Add holding" :
      Number(previous.quantity)===0 ? "Restore holding" : "Change quantity";
    const unit = crypto ? "Crypto units" : "Shares";
    confirmation = reader(title,[
      [account,strong],[symbol+" · "+proposal.as_of,accent],"",
      [unit+"   "+(previous ? previous.quantity+" → " : "")+value,strong],"",
      ...(remove ? ["This closes the position. Press z in holdings to see closed positions."] : []),
      ...(previous?.basis_cents != null ? ["Recorded cost basis stays unchanged."] : []),
      reported ? "Cash and the reported account total stay unchanged." : "Cash stays unchanged.",
    ],{
      label:remove ? "Remove holding" : "Save holding",short:remove?"Remove":"Save",back:"Cancel",
      run(open,frame,back) {
        try { bookCommand("apply",[proposal.token],{},path); }
        catch (e) {
          confirmation = reader(title,[[e.message.startsWith("stale_preview") ? stale : e.message,warning]],{label:"Back"});
          return;
        }
        back();
        saved(asset);
      },
    });
  }

  function submit(value,key) {
    if (!key || !activate(key)) return;
    error = null;
    if (step==="quantity") {
      const next = decimal(value);
      if (!/^\d+(\.\d+)?$/.test(next)) { error = "Enter a nonnegative decimal quantity."; return; }
      preview(next);
      return;
    }
    symbol = value.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.:-]{0,23}$/.test(symbol)) { error = "Enter a valid symbol."; return; }
    previous = manual.find(item=>item.asset===(crypto ? "crypto/" : "")+symbol);
    if (previous && Number(previous.quantity)!==0) {
      error = "Already held. Select "+symbol+" and choose Change quantity.";
      return;
    }
    step = "quantity";
  }
  return {
    keys(key,open,frame,back) {
      if (key.name==="escape" && step) {
        error = null;
        if (newAccount && step==="symbol") return false;
        if (confirmation) {
          confirmation = null;
          if (step==="remove") step = null;
        } else if (step==="quantity" && adding) step = "symbol";
        else step = null;
        return true;
      }
      if (confirmation) return confirmation.keys(key,open,frame,back);
      if (!step) return menu.keys(key,open,frame,back);
      if (step==="symbol" && ["up","down"].includes(key.name)) { crypto = !crypto; error = null; return true; }
      return false;
    },
    view(frame) {
      if (confirmation) return confirmation.view(frame);
      if (!step) return menu.view(frame);
      const {x,width,rows,top,header,line,footer} = layout(frame,72);
      const ticker = step==="symbol";
      const unit = crypto ? "Crypto units" : "Shares";
      header(newAccount ? "First holding" : ticker || !previous ? "Add holding" : Number(previous.quantity)===0 ? "Restore holding" : "Change quantity");
      let y = top+2;
      line(y++,account,strong);
      if (rows>=14) y++;
      if (ticker) {
        line(y++,crypto ? "↑↓   Shares   › Crypto" : "↑↓ › Shares     Crypto",accent);
        line(y++,"Symbol",muted);
      } else {
        line(y++,symbol+(previous ? " · "+previous.quantity+" "+unit.toLowerCase() : ""),accent);
        line(y++,unit+" · new total",muted);
      }
      Input.Root(frame,{id:"holding-"+step,defaultValue:ticker ? symbol : quantity,
        onValueChange:value=>{ if (ticker) symbol=value; else quantity=value; error=null; },
        onSubmit:submit},input=>Input.Field(input,{x,y,columns:width,rows:1}));
      if (error) for (const part of wrap(clean(error),width).slice(0,rows-y-2)) line(++y,part,warning);
      footer(ticker ? "↑↓ type  Enter next  Esc" : "Enter preview   Esc back");
    },
  };
}
