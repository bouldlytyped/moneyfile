import {averageMinor,flowKey} from "./flows.mjs";
import {normalizeMatch} from "./rule-conditions.mjs";
import {categoryDirectory} from "./store.mjs";

// All categories in a scope share the same denominator. Include intervening
// quiet months, but never extend the average beyond the file's posted history.
export function categoryDirectoryForTrends(months,today,first,last) {
  const recent=months.filter(row=>row.month>=first && row.month<=last && row.end<today).slice(0,6);
  const groups=new Map(), sums=new Map();
  for (const month of months) {
    for (const {name,type,category_id,amount_minor} of month.categories) {
      const key=flowKey({type,category_id});
      groups.set(key,{type,category_id,name});
      if (recent.includes(month)) sums.set(key,(sums.get(key) ?? 0n)+BigInt(amount_minor));
    }
  }
  const categories=[...groups.values()].map(group=>({
    ...group,monthly_average_minor:averageMinor(sums.get(flowKey(group)) ?? 0n,recent.length),
  })).sort((a,b)=>a.type.localeCompare(b.type) || Number(!a.category_id)-Number(!b.category_id) ||
    a.name.localeCompare(b.name,"en-US"));
  return {categories,average_period:recent.length ? {
    start:recent.at(-1).month,end:recent[0].month,months:recent.length,
  } : null};
}

export function resolveTrendCategory(db,value) {
  const key=normalizeMatch(value);
  const categories=db.prepare(`SELECT id AS category_id,kind AS type,name FROM ${categoryDirectory}
    WHERE state IN ('active','archived') AND id NOT IN ('income','expense')`).all();
  for (const type of ["expense","income"]) categories.push({type,category_id:null,name:"Uncategorized"});
  const id=categories.find(g=>(g.category_id ?? g.type)===value);
  if (id) return id;
  const matches=categories.filter(g=>normalizeMatch(g.name)===key);
  if (!matches.length) throw new Error("Unknown category. Choose a category name or ID from moneyfile categories.");
  if (matches.length>1) throw new Error("Choose a category by ID. For Uncategorized use expense or income.");
  return matches[0];
}

const empty={amount_minor:"0",transaction_count:0,positive_count:0,average_minor:null};

export function categoryHistory(report,group,reference) {
  const key=flowKey(group);
  const {type,category_id,name,monthly_average_minor}=report.categories.find(g=>flowKey(g)===key)
    ?? {...group,monthly_average_minor:report.average_period ? "0" : null};
  const stats=groups=>{
    const found=groups.find(g=>flowKey(g)===key);
    if (!found) return empty;
    const {amount_minor,transaction_count,positive_count,average_minor}=found;
    return {amount_minor,transaction_count,positive_count,average_minor};
  };
  const {contract_version,book_revision,currency,metric,scope,today,average_period}=report;
  const months=report.months.map(({month,start,end,categories,held_count,previous_to_date})=>{
    const current=month===today.slice(0,7);
    const period={month,start,end:current ? today : end};
    return {...period,held_count,...stats(categories),
      ...(previous_to_date && {previous_to_date:{end:previous_to_date.end,...stats(previous_to_date.categories)}}),
      ...(reference && {explain_ref:reference([{...period,type,category_id}])})};
  });
  return {contract_version,book_revision,currency,metric,scope,today,category:{type,category_id,name},
    average_period,monthly_average_minor,months};
}
