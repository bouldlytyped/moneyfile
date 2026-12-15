import {Input,wrap} from "tui";
import {dollarsAndCents} from "./accounts.mjs";
import {bookCommand} from "./book/commands.mjs";
import {newAccountName} from "./book/nicknames.mjs";
import {readLedger} from "./book/store.mjs";
import {holdingEditor} from "./holding-editor-tui.mjs";
import {cents} from "./ledger.mjs";
import {accent,actionMenu,activate,clean,layout,muted,reader,strong,warning} from "./tui-layout.mjs";

const cashTypes = ["Checking","Savings","Cash"];
const investments = ["Brokerage","IRA","Roth IRA","401(k)","Crypto wallet"];
const stale = "The file changed. Reopen Moneyfile before adding an account.";

export function newAccountEditor(path,revision,saved) {
  let account = "", accountType, amount = "", error, holding, confirmation;
  const types = actionMenu({
    title:"New manual account",
    items:()=>[...cashTypes,...investments].map(label=>({label,run() {
      accountType = label;
      step = "name";
    }})),
    details:(_,item)=>[cashTypes.includes(item.label)
      ? "Record a balance without importing transactions."
      : "Start with a holding, cash or a reported total."],
  });
  const initial = actionMenu({
    title:"Starting value",
    items:()=>[
      {label:"First holding",help:"Enter a symbol and quantity. Saved prices determine the value.",
        run() { holding = holdingEditor(path,{newAccount:{account,accountType,preview}}); }},
      {label:"Cash balance",help:"Enter uninvested cash only. You can add holdings later.",
        run() { step = "cash"; }},
      {label:"Account total",help:"This includes cash and holdings. Net worth uses this total even when holdings change.",
        run() { step = "accountValue"; }},
    ],
    details:(_,item)=>[[account+" · "+accountType,strong],item.help],
  });
  let step = types;

  function preview(input) {
    const proposal = bookCommand("holding",[],{input:JSON.stringify({...input,createAccount:true})},path);
    if (proposal.base_revision!==revision) throw new Error(stale);
    const total = input.kind==="accountValue";
    const value = input.kind==="position" ? input.symbol+" · "+(input.shares ? input.shares+" shares" : input.units+" crypto units")
      : (total ? "Account total" : "Cash balance")+"   "+dollarsAndCents(cents(input.accountValue ?? input.balance));
    confirmation = reader("New manual account",[
      [account,strong],[accountType+" · "+proposal.as_of,muted],"",[value,accent],
      ...(total ? ["Net worth uses this total even when holdings change."] : []),
    ],{
      label:"Create account",short:"Create",back:"Cancel",
      run(open,frame,back) {
        try { bookCommand("apply",[proposal.token],{},path); }
        catch (e) {
          confirmation = reader("New manual account",[[e.message.startsWith("stale_preview") ? stale : e.message,warning]],{label:"Back"});
          return;
        }
        back();
        saved(proposal.account_id);
      },
    });
  }

  function submit(value,key) {
    if (!key || !activate(key)) return;
    error = null;
    try {
      if (step==="name") {
        const db = readLedger(path);
        try { account = newAccountName(db,value); }
        finally { db.close(); }
        step = cashTypes.includes(accountType) ? "cash" : initial;
        return;
      }
      const number = value.trim().replace(/^(-?)\$/,"$1").replace(/^-?(?=\.)/,sign=>sign+"0");
      if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(number))
        throw new Error("Enter a dollar amount with up to two decimal places.");
      const dollars = number.replaceAll(",","");
      if (step==="accountValue" && dollars.startsWith("-")) throw new Error("Enter a nonnegative total.");
      preview({account,accountType,kind:step,[step==="cash"?"balance":"accountValue"]:dollars});
    } catch (e) { error = e.message; }
  }
  return {
    keys(key,...args) {
      if (confirmation) {
        if (key.name!=="escape") return confirmation.keys(key,...args);
        confirmation = null;
        return true;
      }
      if (holding) {
        if (holding.keys(key,...args)) return true;
        if (key.name!=="escape") return false;
        holding = null;
        return true;
      }
      if (step===types) return types.keys(key,...args);
      if (key.name==="escape") {
        error = null;
        amount = "";
        if (step==="name") { initial.reset(); step = types; }
        else step = step===initial || cashTypes.includes(accountType) ? "name" : initial;
        return true;
      }
      return step===initial && initial.keys(key,...args);
    },
    view(frame) {
      if (confirmation) return confirmation.view(frame);
      if (holding) return holding.view(frame);
      if (step===types || step===initial) return step.view(frame);
      const {x,width,rows,top,header,line,footer} = layout(frame,72);
      const naming = step==="name";
      header("New manual account");
      let y = top+2;
      line(y++,naming ? accountType : account+" · "+accountType,strong);
      if (rows>=14) y++;
      line(y++,naming ? "Account name" : step==="accountValue" ? "Account total in USD" :
        cashTypes.includes(accountType) ? "Current balance in USD" : "Uninvested cash in USD",accent);
      Input.Root(frame,{id:"new-account-"+step,defaultValue:naming ? account : amount,
        onValueChange:value=>{ if (naming) account=value; else amount=value; error=null; },
        onSubmit:submit},input=>Input.Field(input,{x,y,columns:width,rows:1}));
      if (error) for (const part of wrap(clean(error),width).slice(0,rows-y-2)) line(++y,part,warning);
      footer(naming ? "Enter next   Esc back" : "Enter preview   Esc back");
    },
  };
}
