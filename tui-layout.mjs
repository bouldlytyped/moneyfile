import {readFileSync} from "node:fs";
import {defaultTheme, paint, scrollByKey, scrollIntoView, text, truncate, widthOf, wrap} from "tui";

// Keep terminal controls from file names, bank descriptions and user labels
// out of both the drawing commands and the width calculations.
export const clean = value => String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g," ");
const ink = "#171A18";
const body = {fg:"#F6F6F0",bg:ink};
export const focus = {fg:"#F5FFDB",bg:"#3B5227",bold:true};
export const accent = {fg:"#D8FA66",bg:ink,bold:true};
export const muted = {fg:"#A1AA9C",bg:ink};
export const strong = {...body,bold:true};
export const warning = {fg:3,bg:ink};
const theme = {
  ...defaultTheme, primary:accent, heading:strong, muted, highlight:focus, selected:focus,
  success:accent, destructive:{...defaultTheme.destructive,bg:ink},
};

const artwork = readFileSync(new URL("./design/brand/terminal/moneyfile.txt",import.meta.url),"utf8")
  .trimEnd().split(/\r?\n/);
const logoWidth = Math.max(...artwork.map(s=>widthOf(s)));
export function wordmark(frame,width) {
  if (width < logoWidth || frame.rect.rows < 20 || frame.cells.ambiguousWidth !== 1 ||
      process.env.MONEYFILE_PLAIN_LOGO === "1") return ["moneyfile"];
  return artwork;
}

// A paste, modified Enter or key repeat must never dispatch an action.
export const activate = key => key.name === "enter" && key.alone && key.event === "press" &&
  !key.ctrl && !key.alt && !key.shift;

export const shortcut = (key,letter) => key.name === "char" && key.text === letter && !key.alt && !key.ctrl;

export function layout(frame, maxWidth = 96) {
  const {columns,rows} = frame.rect;
  const margin = columns >= 64 ? 4 : columns >= 38 ? 2 : 1;
  const width = Math.max(1, Math.min(maxWidth, columns - 2 * margin));
  const x = Math.floor((columns - width) / 2);
  const top = rows >= 18 ? 1 : 0;
  function line(y,value,style,at=0,space=width-at) {
    if (space > 0 && y >= 0 && y < rows)
      text(frame,x+at,y,truncate(clean(value),space),style);
  }
  function pair(y,left,right,style,rightStyle=style) {
    const pos = Math.max(0,width-widthOf(clean(right)));
    line(y,left,style,0,pos-1);
    line(y,right,rightStyle,pos);
  }
  function select(y,marker=true) {
    paint(frame,{x,y,columns:width,rows:1},focus);
    if (marker) line(y,"›",focus,1);
  }
  function rule(y) { line(y,"─".repeat(width),muted); }
  function header(title,meta="",y=top) {
    pair(y,title,meta,accent,muted);
    rule(y+1);
  }
  function footer(...labels) {
    line(rows-1,labels.find(s => widthOf(s)<=width) ?? labels.at(-1),muted);
  }
  return {x,rows,width,top,line,pair,select,rule,header,footer};
}

export function move(index,key,height,length) {
  return scrollByKey(index,key,height,length + height - 1);
}

// The parent is kept alive while a child is open, including its cursor, scroll
// offset and filter. A view can handle Esc itself (e.g. to cancel a search).
export function browserApp(root, quit) {
  const stack = [root];
  const open = child => stack.push(child);
  const back = () => {
    if (stack.length > 1) stack.pop();
    else quit();
  };
  return {
    theme,
    keys(key,frame) {
      const current = stack.at(-1);
      const fits = frame.rect.columns >= 28 && frame.rect.rows >= 10;
      const quitting = key.text === "q" && key.name === "char";
      try {
        // A sync waiting for an account choice still owns the writer lock.
        // Let it resolve cancellation before this screen can be popped.
        if (current.busy) {
          if (fits || quitting || key.name === "escape") current.keys(key,open,frame,back);
          return true;
        }
        if (quitting) { quit(); return true; }
        if (fits && current.keys(key, open, frame, back)) return true;
        if (key.name !== "escape") return false;
        back();
      } catch (error) {
        open(reader("Could not open", [error.message]));
      }
      return true;
    },
    view(frame) {
      if (frame.rect.columns < 28 || frame.rect.rows < 10) {
        const {line} = layout(frame);
        line(0,"moneyfile",accent);
        line(1,stack.at(-1).busy ? "Enlarge terminal" : "Enlarge terminal · q quit",muted);
      } else stack.at(-1).view(frame);
      // TUI writes style 0 for ordinary text, including editable input fields.
      // Give those cells and the empty margins the same paper-on-ink colors.
      const normal = frame.styles.style(body);
      const styles = frame.cells.styles;
      for (let i=0;i<styles.length;i++) if (styles[i] === 0) styles[i] = normal;
    },
  };
}

function bodyLines(content,width) {
  return content.flatMap(item => {
    const [value,style] = Array.isArray(item) ? item : [item];
    return (value ? wrap(clean(value),width) : [""]).map(s=>[s,style]);
  });
}

// A short list of actions with context for the highlighted item.
export function actionMenu({title,items,details,initial=0,guide,welcome=false}) {
  let index = initial, offset = 0, height = 1;
  let detailOffset = 0, detailHeight = 1, detailRows = 0;
  return {
    reset() { index = offset = detailOffset = 0; },
    keys(key,open,frame,back) {
      const entries = items();
      if (activate(key)) {
        entries[index].run(open,frame,back);
        index = Math.min(index,items().length-1);
        return true;
      }
      if (detailRows > detailHeight && (key.name === "pagedown" || key.name === "pageup")) {
        detailOffset = scrollByKey(detailOffset,key,detailHeight,detailRows);
        return true;
      }
      const next = move(index,key,height,entries.length);
      if (next == null) return false;
      detailOffset = 0;
      index = next;
      return true;
    },
    view(frame) {
      const {header,top,width,rows,line,rule,select} = layout(frame,72);
      const entries = items();
      index = Math.min(index,entries.length-1);
      let heading = top;
      const logo = welcome ? wordmark(frame,width) : [];
      // Keep the welcome actions, help text and location visible together.
      if (logo.length > 1 && rows >= top+logo.length+entries.length+10) {
        for (const row of logo) line(heading++,row,accent);
        heading++;
      }
      header(title,"",heading);
      const start = heading + (rows >= 16 ? 3 : 2);
      height = Math.min(entries.length,rows-start-4);
      offset = scrollIntoView(offset,index,height,entries.length);
      for (const [i,item] of entries.slice(offset,offset+height).entries()) {
        const active = i+offset === index;
        const y = start+i;
        if (active) select(y);
        const split = item.hint && width >= 44 ? 19 : width-9;
        const caption = width >= 60 && item.caption;
        const compact = widthOf(item.label) > split-4 || (item.caption && !caption);
        const label = compact && item.short ? item.short : item.label;
        line(y,label,active ? focus : strong,3,split-4);
        if (item.hint && width >= 44) {
          const hintAt = caption ? split+15 : split;
          if (caption) line(y,caption,active ? focus : undefined,split,hintAt-split-1);
          line(y,item.hint,active ? focus : undefined,hintAt,width-hintAt-9);
        }
        if (active) line(y,"[Enter]",focus,width-8);
      }
      let y = start+height;
      if (rows >= 16) y++;
      rule(y++);
      const body = details(index,entries[index]);
      if (width < 44 && entries[index].hint) body.unshift([entries[index].hint,strong]);
      const lines = bodyLines(body,width);
      detailHeight = rows-y-1;
      detailRows = lines.length;
      detailOffset = Math.min(detailOffset,Math.max(0,detailRows-detailHeight));
      for (const [value,style] of lines.slice(detailOffset,detailOffset+detailHeight)) line(y++,value,style);
      const help = guide ?? (width >= 34 ? "↑↓ select   Esc back   q quit" : "↑↓ move  Esc back  q quit");
      line(Math.min(rows-1,y+1),detailRows > detailHeight ? "↑↓  PgUp/Dn more  Esc back" : help);
    },
  };
}

export function reader(title, content, action, maxWidth, shortcuts = []) {
  let offset = 0, height = 1, total = 0;
  return {
    keys(key,open,frame,back) {
      for (const [letter,,run] of shortcuts) {
        if (shortcut(key,letter)) { run(open); return true; }
      }
      if (action && activate(key)) {
        if (action.run) action.run(open,frame,back);
        else back();
        return true;
      }
      const next = scrollByKey(offset,key,height,total);
      if (next == null) return false;
      offset = next;
      return true;
    },
    view(frame) {
      const {rows,top,width,header,line,footer} = layout(frame,maxWidth);
      const lines = bodyLines(typeof content === "function" ? content(width) : content,width);
      height = rows-top-4;
      total = lines.length;
      if (action && total > height) height--;
      offset = Math.min(offset,Math.max(0,total-height));
      const range = (offset+1)+"–"+(offset+height)+" / "+total;
      header(title, total > height && widthOf(title)+range.length < width ? range : "");
      lines.slice(offset,offset+height).forEach(([value,style],i) => line(top+3+i,value,style));
      if (action) {
        const y = total > height ? rows-2 : Math.min(rows-1,top+4+total);
        const label = action.short && widthOf(action.label)+13 > width ? action.short : action.label;
        line(y,(action.run ? " › " : " ‹ ") + label + "  [Enter] ",focus);
        if (width >= 54 && action.back) line(y,action.back+"  [Esc]",strong,width-widthOf(action.back)-7);
        else if (width >= 48) line(y,"Esc back",undefined,width-8);
        else if (y+1 < rows && total <= height) line(y+1,"Esc back");
        if (total > height) footer(...(action.scrollFooter ?? ["↑↓ scroll   PgUp/PgDn page   q quit","↑↓ scroll   Esc back"]));
      } else {
        const keys = shortcuts.map(([key,label])=>key+" "+label);
        if (total > height) keys.unshift("↑↓ scroll");
        footer([...keys,"Esc back","q quit"].join("   "),
          [...keys,"Esc back"].join("  "),
          [...keys.map(label=>label.replace("↑↓ scroll","↑↓")),"Esc"].join(" "),
          [...shortcuts.map(([key,label])=>key+" "+label),"Esc"].join(" "),
          [...shortcuts.map(([key,label,,short])=>key+" "+(short ?? label)),"Esc"].join(" "));
      }
    },
  };
}
