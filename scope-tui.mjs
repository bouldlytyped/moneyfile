import {Input,scrollIntoView,widthOf,wrap} from "tui";
import {bookCommand} from "./book/commands.mjs";
import {allScopes} from "./book/scopes.mjs";
import {signedAmount} from "./book/transactions.mjs";
import {accent,activate,clean,focus,layout,move,muted,reader,shortcut,strong,warning} from "./tui-layout.mjs";

export function nextScope(scopes,current,reverse) {
  const at=scopes.findIndex(s=>s.id===current);
  return scopes[(at+(reverse ? scopes.length-1 : 1))%scopes.length].id;
}

export function assignableScopes(scopes) {
  return scopes.length===1 ? [...scopes,{id:"business",name:"Business",kind:"business"}] : scopes;
}

// A report may combine scopes. Account defaults and payments always refer to
// one real scope, including when a new one is created during an assignment.
export function scopeView(path,{revision,accountId,current,saved}) {
  const directory=bookCommand("scopes",[],{},path);
  const stale="The file changed. Reopen this screen before editing scopes.";
  if (directory.book_revision!==revision) throw new Error(stale);
  const account=directory.accounts.find(a=>a.id===accountId);
  if (accountId && !account) throw new Error("Reopen the account to change its scope.");
  const scopes=account ? assignableScopes(directory.scopes) : [...directory.scopes];
  if (scopes.length>1 && !account) scopes.push(allScopes);
  current=account?.scope ?? current;
  let index=Math.max(0,scopes.findIndex(s=>s.id===current)), offset=0, height=1;
  let draft,renaming,error,confirmation;
  const owner=account?.business_name?.trim();
  const suggested=owner && !scopes.some(s=>s.name.toLowerCase()===owner.toLowerCase()) ? owner : null;
  function preview(name) {
    try {
      const cmd=account ? "account-scope" : "scope";
      const args=account ? [account.id] : renaming ? [renaming.id] : [];
      const input=account ? (name===undefined ? {scope:scopes[index].id} : {new_scope:name}) : {name};
      const proposal=bookCommand(cmd,args,{input:JSON.stringify(input)},path);
      if (proposal.base_revision!==revision) throw new Error(stale);
      const lines=[];
      if (account) lines.push([account.name,strong],"");
      if (proposal.previous_name) lines.push(["Current scope",muted],proposal.previous_name,"");
      lines.push([account?"Default scope":renaming?"New name":"New scope",muted],[proposal.name,accent]);
      if (account) {
        const count=proposal.changed.length;
        if (input.new_scope) lines.push("This will create a new scope.");
        lines.push("","Future payments will use this scope unless you or a rule choose another.","",
          [count+" existing "+(count===1?"payment":"payments")+" will move",strong]);
        for (const row of proposal.changed)
          lines.push(row.day+"   "+signedAmount(-BigInt(row.amount_minor)).padStart(12)+"   "+row.payee);
      }
      confirmation=reader(account?"Change account scope":renaming?"Rename scope":"Create scope",lines,{
        label:account?"Set default scope":renaming?"Save name":"Create scope",short:"Save",back:"Cancel",
        run(open,frame,back) {
          let result;
          try { result=bookCommand("apply",[proposal.token],{},path); }
          catch(e) { confirmation=null; error=e.message.startsWith("stale_preview") ? stale : e.message; return; }
          back();
          saved(result.scope_id ?? result.scope);
        },
      });
    } catch(e) { error=e.message; }
  }
  return {
    keys(key,open,frame,back) {
      if (key.name==="escape") {
        error=null;
        if (confirmation) confirmation=null;
        else if (draft!==undefined) draft=undefined;
        else back();
        return true;
      }
      if (confirmation) return confirmation.keys(key,open,frame,back);
      if (draft!==undefined) return false;
      error=null;
      if (suggested && shortcut(key,"b")) {
        preview(suggested);
        return true;
      }
      if (shortcut(key,"n") || (!account && shortcut(key,"r") && scopes[index].id!=="all")) {
        renaming=shortcut(key,"r") ? scopes[index] : null;
        draft="";
        return true;
      }
      if (activate(key)) {
        if (account) preview();
        else { back(); saved(scopes[index].id); }
        return true;
      }
      const next=move(index,key,height,scopes.length);
      if (next==null) return false;
      index=next;
      return true;
    },
    view(frame) {
      if (confirmation) return confirmation.view(frame);
      const {x,rows,width,top,header,line,select,footer}=layout(frame,72);
      let y=top+2;
      if (draft!==undefined) {
        header(renaming?"Rename scope":"New scope");
        if (renaming || account) line(y++,renaming?.name ?? account.name,strong);
        line(y++,renaming?"New name":"Scope name",accent);
        Input.Root(frame,{id:"scope-name",defaultValue:draft,onValueChange:value=>{draft=value;error=null;},
          onSubmit:(value,key)=>{if (key && activate(key)) {draft=value;preview(value);}}},
          input=>Input.Field(input,{x,y,columns:width,rows:1}));
        if (error) for (const part of wrap(clean(error),width).slice(0,rows-y-2)) line(++y,part,warning);
        footer("Enter preview   Esc cancel","↵ preview  Esc cancel");
        return;
      }
      header(account?"Account scope":"Scopes");
      if (account) line(y++,account.name,strong);
      if (rows>=15) y++;
      height=rows-y-2;
      offset=scrollIntoView(offset,index,height,scopes.length);
      for (const [i,s] of scopes.slice(offset,offset+height).entries()) {
        const active=offset+i===index;
        const hint=s.id===current ? (account?"default":"current") : "";
        const at=width-widthOf(hint)-1;
        if (active) select(y);
        line(y,s.name,active?focus:undefined,3,at-4);
        line(y++,hint,active?focus:muted,at);
      }
      if (error) line(rows-2,error,warning);
      else if (suggested) line(Math.min(rows-2,y+1),"b  Use "+suggested,accent);
      const rename=account || scopes[index].id==="all"?"":"r rename   ";
      footer("↑↓ select   Enter "+(account?"preview":"view")+"   n new   "+rename+"Esc back",
        "↵  n new  "+rename+"Esc");
    },
  };
}
