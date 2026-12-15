import {signedAmount} from "./book/transactions.mjs";
import {dollarsAndCents} from "./accounts.mjs";

const monthLabel=new Intl.DateTimeFormat("en-US",{month:"short",year:"numeric",timeZone:"UTC"});
const shortMonth=month=>monthLabel.format(new Date(month+"-01")).slice(0,3);

export function averagePeriod(period) {
  if (!period) return "No past months";
  const {start,end}=period;
  const label=month=>monthLabel.format(new Date(month+"-01"));
  if (start===end) return label(start);
  if (start.slice(0,4)!==end.slice(0,4)) return label(start)+"–"+label(end);
  return shortMonth(start)+"–"+shortMonth(end);
}

export function categoryAverage(report) {
  return report.average_period ? averagePeriod(report.average_period)+" average   "+
    dollarsAndCents(report.monthly_average_minor)+" / month" : "No past months to average";
}

export function categoryComparison({months},index) {
  const row=months[index];
  const before=row.previous_to_date ?? months[index+1];
  if (!before) return;
  const current=shortMonth(row.month), previous=shortMonth(months[index+1].month);
  const days=row.previous_to_date ? " 1–"+Number(before.end.slice(-2)) : "";
  const count=row.positive_count-before.positive_count;
  const average=row.average_minor==null || before.average_minor==null ? "—"
    : signedAmount(BigInt(row.average_minor)-BigInt(before.average_minor));
  return [current+" vs "+previous+days,(count>0?"+":"")+count,average,
    signedAmount(BigInt(row.amount_minor)-BigInt(before.amount_minor))];
}

export function trendsTable({months,today,category}) {
  const labels=category ? ["Month","Count","Avg each","Total"] : ["Month","Income","Spending","Net"];
  const sizes=labels.map(label=>label.length);
  const rows=months.map(row=>{
    const current=row.month===today.slice(0,7);
    const cells=category ? [current?shortMonth(row.month)+" to date":monthLabel.format(new Date(row.start)),
      String(row.positive_count),row.average_minor==null?"—":dollarsAndCents(row.average_minor),dollarsAndCents(row.amount_minor)]
      : [monthLabel.format(new Date(row.start))+(current?" to date":""),dollarsAndCents(row.income_minor),
      dollarsAndCents(row.spending_minor),signedAmount(row.net_minor)];
    cells.forEach((value,i)=>sizes[i]=Math.max(sizes[i],value.length));
    return cells;
  });
  return {labels,sizes,rows};
}

export function trendsText(report) {
  const {labels,rows,sizes}=trendsTable(report);
  if (!rows.length) return "No posted activity.";
  const table=[labels,...rows].map(row=>row.map((cell,i)=>i===0 ? cell.padEnd(sizes[i]) : cell.padStart(sizes[i]))
    .join("   ")).join("\n");
  if (!report.category) return table;
  return report.category.name+" · "+(report.category.type==="income"?"Income":"Spending")+"\n"+
    categoryAverage(report)+"\n\n"+table;
}
