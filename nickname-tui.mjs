import {Input,wrap} from "tui";
import {bookCommand} from "./book/commands.mjs";
import {accent,activate,clean,layout,muted,reader,strong,warning} from "./tui-layout.mjs";

export function nicknameEditor(path,{id,name,original,revision,plan},saved) {
  const title = plan ? "Rename plan" : "Rename account";
  const stale = "The file changed. Reopen Moneyfile before renaming.";
  let draft = "", error, confirmation;
  function preview(value,key) {
    if (!key || !activate(key)) return;
    draft = value;
    try {
      if (!original && !value.trim()) throw new Error("Enter a name.");
      const nickname = original && !value.trim() ? null : value;
      const proposal = bookCommand("rename",[id],{input:JSON.stringify({nickname})},path);
      if (proposal.base_revision !== revision || clean(proposal.previous_name) !== name)
        throw new Error(stale);
      if (proposal.name === name && !(original && proposal.nickname === null)) throw new Error("Choose a different name.");
      confirmation = reader(title,[
        ["Current name",muted],[name,strong],"",
        [proposal.nickname ? "New name" : "Original name",muted],[proposal.name,accent],
      ],{
        label:proposal.nickname ? "Save name" : "Restore name",short:"Save",back:"Cancel",
        run(open,frame,back) {
          try {
            bookCommand("apply",[proposal.token],{},path);
          } catch (e) {
            confirmation = null;
            error = e.message.startsWith("stale_preview") ? stale : e.message;
            return;
          }
          back();
          saved();
        },
      });
    } catch (e) { error = e.message; }
  }
  return {
    keys(key,...args) {
      if (confirmation) return confirmation.keys(key,...args);
      return false;
    },
    view(frame) {
      if (confirmation) return confirmation.view(frame);
      const {x,rows,width,top,header,line,footer} = layout(frame,72);
      header(title);
      let y = top+2;
      line(y++,name,strong);
      if (original) line(y++,"Original name · "+original,muted);
      if (rows >= 14) y++;
      line(y++,"New name",accent);
      Input.Root(frame,{id:"nickname",defaultValue:draft,onSubmit:preview,
        onValueChange:value=>{ draft=value; error=null; }},input =>
        Input.Field(input,{x,y,columns:width,rows:1}));
      const note = error || (original && "Leave blank to restore the original name.");
      if (note) {
        for (const part of wrap(clean(note),width).slice(0,rows-y-2)) line(++y,part,error ? warning : muted);
      }
      footer("Enter preview   Esc cancel","↵ preview   Esc cancel");
    },
  };
}
