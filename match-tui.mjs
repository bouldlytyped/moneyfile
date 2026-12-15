import {bookCommand} from "./book/commands.mjs";
import {signedAmount} from "./book/transactions.mjs";
import {actionMenu,reader,strong,warning} from "./tui-layout.mjs";

const describe = row => [row.day+"   "+signedAmount(row.amount_minor),row.account+" · "+row.payee];

export function matchEditor(path,row,revision,saved) {
  const held = row.status==="held";
  const ref = held ? row.evidence_id : row.transaction_id;
  const stale = "Activity changed. Reopen the list before matching.";
  function preview(title,lines,cmd,args,input,nested=true) {
    const proposal = bookCommand(cmd,args,{input:JSON.stringify(input)},path);
    if (proposal.base_revision!==revision) throw new Error(stale);
    return reader(title,lines,{
      label:title,short:"Confirm",back:"Cancel",
      run(open,frame,back) {
        bookCommand("apply",[proposal.token],{},path);
        back();
        if (nested) back();
        saved(back);
      },
    });
  }
  if (row.counterpart) {
    return preview("Unlink transfer",[...describe(row),row.counterpart.name,"",
      "Restore both payments and their previous categories. Sync will leave them separate."],"unmatch",[ref],undefined,false);
  }
  const {candidates,book_revision} = bookCommand("matches",[ref],{},path);
  if (revision!==book_revision) throw new Error(stale);
  const choices = candidates.map(candidate=>({
    label:candidate.day,hint:held ? candidate.payee : candidate.account,
    body:[...describe(row),"",[held?"Possible duplicate":"Other side",strong],...describe(candidate),"",
      ...(held ? ["Keep one transaction with both records as evidence."] :
        [...(candidate.classified || row.lines[0].category && !["income","expense"].includes(row.lines[0].category_id)
          ? [["This replaces an existing classification.",warning]] : []),
        "Exclude both payments from income and spending."])],
    run(open) {
      open(held ? preview("Mark duplicate",this.body,"overlap",[ref],{decision:"duplicate",target:candidate.ref})
        : preview("Match transfer",this.body,"transfer",[ref,candidate.ref]));
    },
  }));
  if (held) choices.push({
    label:"Keep separate",body:[...describe(row),"","Include this record as a separate transaction."],
    run(open) { open(preview("Keep separate",this.body,"overlap",[ref],{decision:"include"})); },
  });
  else if (!row.lines[0].confirmed_transfer) choices.push({
    label:"Confirm transfer",short:"Confirm",
    body:[...describe(row),"",...(candidates.length ? [] : ["No opposite payment found within seven days.",""]),
      "Confirm this transfer without a matching payment. Exclude it from income and spending."],
    run(open) { open(preview("Confirm transfer",this.body,"categorize",[ref],{type:"transfer"})); },
  });
  if (!choices.length) return reader("Match transfer",["No opposite payment found within seven days."]);
  return actionMenu({title:held?"Resolve overlap":"Match transfer",items:()=>choices,details:(_,item)=>[...item.body]});
}
