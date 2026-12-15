import {scrollIntoView,widthOf} from "tui";
import {dollarsAndCents} from "./accounts.mjs";
import {flowKey} from "./book/flows.mjs";
import {averagePeriod,categoryAverage,categoryComparison,trendsTable} from "./trends-table.mjs";
import {accent,activate,clean,focus,layout,move,muted,strong,warning} from "./tui-layout.mjs";

const typeName=type=>type==="income" ? "Income" : "Spending";

export function categoryPicker(report,current,choose) {
  const {categories,average_period}=report;
  let index=Math.max(0,categories.findIndex(g=>current && flowKey(g)===flowKey(current)));
  let offset=0,height=1;
  return {
    keys(key,open,frame,back) {
      if (!categories.length) return false;
      if (activate(key)) {
        back();
        choose(categories[index]);
        return true;
      }
      const next=move(index,key,height,categories.length);
      if (next==null) return false;
      index=next;
      return true;
    },
    view(frame) {
      const {rows,width,top,header,pair,line,select,footer}=layout(frame,72);
      const scope=report.scopes.find(s=>s.id===report.scope).name;
      header("Categories",widthOf(scope)+12<=width ? scope : "");
      let y=top+2;
      if (!categories.length) {
        line(y,"No categories in use.",muted);
        footer("Esc back");
        return;
      }
      if (average_period) pair(y++,averagePeriod(average_period),"Avg/month ",muted);
      if (rows>=17) y++;
      const mixed=categories[0].type!==categories.at(-1).type;
      height=rows-y-2-Number(mixed);
      offset=scrollIntoView(offset,index,height,categories.length);
      for (let i=offset;i<categories.length && y<rows-1;i++) {
        const group=categories[i];
        if (i===offset || group.type!==categories[i-1].type) {
          if (y+1>=rows-1) break;
          line(y++,typeName(group.type),accent);
        }
        const active=i===index;
        if (active) select(y);
        const amount=group.monthly_average_minor==null ? "" : dollarsAndCents(group.monthly_average_minor)+" ";
        pair(y++,(active?" › ":"   ")+group.name,amount,active?focus:undefined,active?focus:strong);
      }
      footer("↑↓ category   Enter history   Esc back","↑↓  ↵ history  Esc back");
    },
  };
}

// Use one scale for the whole series, even while scrolling. A net refund
// extends left of the zero line. All widths are calculated in integer cents.
function bars(months) {
  let left=0n,right=0n;
  const values=months.map(row=>{
    const n=BigInt(row.amount_minor);
    if (-n>left) left=-n;
    if (n>right) right=n;
    return n;
  });
  return (index,width,partial)=>{
    if (width<3 || left+right===0n) return "";
    const scale=left+right;
    const room=width-Number(left>0n);
    const span=n=>Number((n*BigInt(room)+scale/2n)/scale);
    const negative=left ? Math.max(1,Math.min(room-Number(right>0n),span(left))) : 0;
    const n=values[index];
    const size=n===0n ? 0 : Math.min(n<0n?negative:room-negative,Math.max(1,span(n<0n?-n:n)));
    const mark=(partial?"▒":"█").repeat(size);
    return (n<0n?mark:"").padStart(negative)+(left?"│":"")+(n>0n?mark:"");
  };
}

export function categoryTable(history) {
  const {months,today,category}=history;
  const {labels,sizes,rows:cells}=trendsTable(history);
  const bar=bars(months);
  const hasReversals=months.some(row=>row.transaction_count!==row.positive_count);
  const partialIndex=months.findIndex(row=>row.month===today.slice(0,7));
  const comparisons=months.map((_,i)=>categoryComparison(history,i));
  for (const row of comparisons) if (row) {
    for (let i=1;i<=3;i++) sizes[i]=Math.max(sizes[i],row[i].length);
  }
  let offset=0;
  return function draw(ui,index,selector) {
    const {rows,width,top,header,line,pair,rule,select,footer}=ui;
    const name=clean(category.name);
    const title="Trends / "+name+" [c]";
    const compact=rows<16;
    let y=top+2;
    if (widthOf(title+selector)+1<=width) header(title,selector);
    else if (widthOf(name+selector)+1<=width) header(name,selector);
    else {
      header(name);
      if (selector) line(y++,selector,muted);
    }
    const average=categoryAverage(history);
    const brief=history.average_period ? "Avg "+dollarsAndCents(history.monthly_average_minor)+"/mo" : "No prior months";
    const type=typeName(category.type);
    const context=average.length+type.length+2<=width ? average : brief;
    if (context.length+type.length+2<=width) pair(y++,context,type+" ",muted);
    else line(y++,context,muted);
    const current=months[index];
    const held=current.held_count;
    if (held) line(y++,held+" on hold this month",warning);
    if (hasReversals && !compact && width>=41) line(y++,"Count and average use positive payments.",muted);
    if (!compact) y++;

    // Keep the total visible first. Drop the average, then count, then bars.
    const totalAt=width-1-sizes[3];
    const first=3+sizes[0]+2;
    const showAverage=totalAt-first>=sizes[1]+sizes[2]+10;
    const meanAt=totalAt-(showAverage?sizes[2]+2:0);
    const showCount=meanAt-first>=sizes[1]+5;
    const countAt=meanAt-(showCount?sizes[1]+2:0);
    const barWidth=countAt-first-2;
    const columns=(y,row,style)=>{
      if (showCount) line(y,row[1],style,countAt+sizes[1]-row[1].length);
      if (showAverage) line(y,row[2],style,meanAt+sizes[2]-row[2].length);
      line(y,row[3],style,width-1-row[3].length);
    };
    if (rows-y>=6) {
      line(y,labels[0],muted,3);
      columns(y++,labels,muted);
    }
    const gap=Number(!compact && partialIndex>=0);
    const summary=!showAverage && rows-y>=4;
    const bottom=rows-(compact?2:4)-Number(summary);
    const height=Math.max(1,bottom-y-gap);
    offset=scrollIntoView(offset,index,height,months.length);
    for (let i=offset;i<Math.min(offset+height,months.length);i++) {
      const active=i===index, partial=i===partialIndex;
      if (active) select(y);
      line(y,cells[i][0],active?focus:partial?muted:undefined,3,countAt-4);
      line(y,bar(i,barWidth,partial),active?focus:partial?muted:accent,first);
      columns(y++,cells[i],active?focus:undefined);
      if (partial) y+=gap;
    }
    if (!compact) rule(y++);
    const comparison=comparisons[index];
    if (comparison) {
      const label=comparison[0].length<=countAt-4 ? comparison[0] : comparison[0].replace(/^... /,"");
      line(y,label,muted,3,countAt-4);
      columns(y,comparison,strong);
    } else line(y,"First recorded month",muted,3);
    if (summary) {
      const count=current.positive_count;
      const unit=category.type==="income" ? "deposit" : "purchase";
      const label=count+" "+unit+(count===1?"":"s");
      pair(y+1,label,current.average_minor==null ? "" : cells[index][2]+" avg ",muted);
    }
    footer("↑↓ month   Enter payments   c category   s scopes   Esc back",
      "↑↓ month  ↵ payments  c category  Esc","↵ payments  c category  Esc","↵ open  c category  Esc");
    return height;
  };
}
