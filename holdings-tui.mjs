import {scrollIntoView, widthOf} from "tui";
import {dollarsAndCents, hasRecordedValue} from "./accounts.mjs";
import {recordedPositions} from "./valuation.mjs";
import {holdingEditor} from "./holding-editor-tui.mjs";
import {accent, activate, clean, focus, layout, move, muted, reader, shortcut, strong, warning} from "./tui-layout.mjs";

const dollars = new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
const price = new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:20});
const quantity = new Intl.NumberFormat("en-US",{maximumFractionDigits:20});
const amount = cents => cents == null ? "—" : dollarsAndCents(cents);

function fields(width,items) {
  return items.flatMap(([label,value])=>{
    if (value == null) return [];
    const line = label.padEnd(24)+value;
    return widthOf(line) <= width ? [line] : [[label,muted],String(value)];
  });
}

function holding(p) {
  const short = p.record.side === "short";
  const closed = Number(p.quantity) === 0;
  const kind = {stock:"Shares",crypto:"Crypto units",option:"Contracts"}[p.kind];
  const tag = closed ? "closed" : short ? "short" : p.kind === "crypto" ? "crypto" : "";
  return {
    ...p,kindLabel:kind,closed,
    label:clean(p.symbol)+(tag ? " · "+tag : ""),
    units:quantity.format(p.quantity),
    unitPrice:p.price == null ? "—" : price.format(p.price),
    value:amount(p.cents),
  };
}

function positionDetails(name,p,maxWidth) {
  const {record} = p;
  const missing = p.kind === "option" ? "Individual option prices are unavailable." : p.reason;
  return reader("Position details",width=>[
    [p.symbol,accent],[name,muted],"",
    ...fields(width,[
      [p.kindLabel,p.units],
      ["Side",record.side],
      ["Held on",p.date],
      ["Market value",p.value],
      ["Unit price",p.unitPrice],
      ["Price date",p.priceDate],
      ["Price source",p.closed ? null : p.source],
    ]),
    ...(p.closed ? [["Closed position",muted]] : p.cents == null ? [[missing,warning]] : []),
    "",
    ...fields(width,[
      ["Total cost basis",record.basis_cents == null ? null : amount(record.basis_cents)],
      ["Average buy price",record.average_buy_price == null ? null : price.format(record.average_buy_price)],
      ["Reported price paid",record.reported_price == null ? null : price.format(record.reported_price)],
      ["Reported NAV",record.nav_per_share == null ? null : price.format(record.nav_per_share)],
      ["NAV date",record.nav_as_of],
      ["Dividend reinvestment",record.reinvest_dividends == null ? null : record.reinvest_dividends ? "On" : "Off"],
    ]),
  ],undefined,maxWidth);
}

export function holdingsView(row,{account,path,day,revision,maxWidth,rename,saved,selection}) {
  const {brokerage,manual} = row;
  const total = brokerage ?? manual.find(item=>item.total_cents != null);
  const cash = brokerage ?? manual.find(item=>item.cash_cents != null);
  const cashValue = brokerage ? dollars.format(brokerage.cash) : amount(cash?.cash_cents);
  // Keep the file's whole-account value or its once-rounded subtotal.
  // Individual market values can be from different dates and rounded to cents.
  const value = account && hasRecordedValue(account) ? amount(account.full_amount_minor) : total ? row.cells[2] : "—";
  const label = total ? "Reported value" : "Known value";
  const type = clean(manual?.[0].account_type);
  const name = clean(row.cells[0]);
  const title = type && !name.toLowerCase().includes(type.toLowerCase()) ? name+" · "+type : name;
  const all = recordedPositions(row,path,day).map(holding);
  const openPositions = manual ? all.filter(p=>!p.closed) : all;
  const hasClosed = openPositions.length !== all.length;
  let showClosed = hasClosed && !!selection?.showClosed;
  let positions = showClosed ? all : openPositions;
  const missing = all.filter(p=>p.cents == null).length;
  const note = missing + (missing === 1 ? " position" : " positions") + " missing a price";
  const shared = account && account.ownership_percent !== 100;
  const breakdown = () => reader("Account breakdown",width=>[
    [title,accent],[brokerage ? "Synced from Robinhood · Read only" : "Manually reported",muted],"",
    ...fields(width,[
      [label,value],
      ["Reported on",total?.day],
      ...(shared ? [["Ownership",account.ownership_percent+"%"],["In net worth",hasRecordedValue(account) ? amount(account.amount_minor) : "—"]] : []),
      ["Cash",cashValue],
      ["Cash as of",cash?.day],
      ["APY",cash?.apy == null ? null : cash.apy+"%"],
      ...Object.entries(brokerage?.breakdown ?? {}).filter(([,v])=>Number(v)!==0).map(([key,v])=>[key,dollars.format(v)]),
    ]),
    "",
    total ? "The reported total already includes cash and holdings. Individual prices can have different dates."
      : "Known value includes recorded cash and priced positions. Moneyfile rounds after adding them.",
    ...(missing ? [[note,warning]] : []),
  ],undefined,maxWidth);

  // Reserve enough room for the largest value in each numeric column.
  const columns = [["units","Quantity"],["unitPrice","Price"],["value","Market value"]].map(([key,heading])=>({
    key,heading,size:all.reduce((size,p)=>Math.max(size,widthOf(p[key])),heading.length),
  }));
  const numbers = columns.reduce((sum,col)=>sum+col.size,0);
  const widestLabel = all.reduce((size,p)=>Math.max(size,widthOf(p.label)),10);
  let index = 0, offset = 0, height = 1;
  function selectAsset(asset,fallback) {
    const found = asset == null ? -1 : positions.findIndex(p=>p.record.asset===asset);
    index = found >= 0 ? found : Math.max(0,Math.min(fallback,positions.length-1));
  }
  if (selection) selectAsset(selection.asset,selection.index);
  return {
    get selection() { return {asset:positions[index]?.record.asset,index,showClosed}; },
    keys(key,open) {
      if (shortcut(key,"r")) { rename(open); return true; }
      if (shortcut(key,"b")) { open(breakdown()); return true; }
      if (manual && shortcut(key,"e")) {
        open(holdingEditor(path,{manual,revision,current:positions[index],
          saved:asset=>saved({asset,index,showClosed})}));
        return true;
      }
      if (hasClosed && shortcut(key,"z")) {
        const asset = positions[index]?.record.asset;
        showClosed = !showClosed;
        positions = showClosed ? all : openPositions;
        selectAsset(asset,index);
        return true;
      }
      if (!positions.length) return false;
      if (activate(key)) { open(positionDetails(name,positions[index],maxWidth)); return true; }
      const next = move(index,key,height,positions.length);
      if (next == null) return false;
      index = next;
      return true;
    },
    view(frame) {
      const {width,rows,top,header,line,pair,select,footer} = layout(frame,maxWidth);
      header(title,positions.length ? (index+1)+" / "+positions.length : "");
      let y = top+2;
      function summary(key,text,date,style) {
        const left = date && widthOf(key+date+text)+5 <= width ? key+" · "+date : key;
        pair(y++,left,text+" ",style);
      }
      summary(label,value,total?.day,strong);
      summary("Cash",cashValue,brokerage ? null : cash?.day);
      if (shared && rows>=14) summary(account.ownership_percent+"% share",hasRecordedValue(account) ? amount(account.amount_minor) : "—",null,muted);
      if (rows>=14) y++;
      const edit = manual ? "e edit  " : "";
      const closed = hasClosed ? (showClosed ? "z hide closed  " : "z closed  ") : "";
      if (!positions.length) {
        line(y,all.length ? "No open positions." : "No positions recorded.",muted);
        footer(edit+closed+"b breakdown  r rename  Esc back",edit+closed+"r rename  Esc",edit+(hasClosed?"z closed  ":"")+"Esc");
        return;
      }

      const free = width-4-numbers;
      const stacked = free < 16;
      const gap = Math.max(2,Math.min(Math.floor(free/5),Math.floor((free-widestLabel)/3)));
      const nameWidth = free-3*gap;
      function tableRow(at,p,active) {
        const style = active ? focus : p ? undefined : muted;
        line(at,p?.label ?? "Holdings",style,3,nameWidth);
        let end = width-1;
        for (let i=columns.length-1;i>=0;i--) {
          const {key,heading,size} = columns[i];
          const text = p ? p[key] : heading;
          const numericStyle = p?.cents == null && text==="—" ? warning : p && key==="value" ? strong : style;
          line(at,text,active ? focus : numericStyle,end-widthOf(text));
          end -= size+gap;
        }
      }
      if (stacked) pair(y++,"   Holdings","Market value ",muted);
      else tableRow(y++);
      const end = rows-1-Number(missing>0);
      const splitPrice = stacked && columns[0].size+columns[1].size+7 > width;
      height = Math.max(1,Math.floor((end-y)/(splitPrice ? 3 : stacked ? 2 : 1)));
      offset = scrollIntoView(offset,index,height,positions.length);
      for (let n=offset;n<Math.min(offset+height,positions.length);n++) {
        const p = positions[n], active = n===index;
        if (active) select(y);
        if (stacked) {
          line(y,p.label,active ? focus : strong,3,width-5-widthOf(p.value));
          line(y++,p.value,active ? focus : strong,width-1-widthOf(p.value));
          if (active) select(y,false);
          if (splitPrice) {
            line(y++,p.units,active ? focus : muted,3);
            if (active) select(y,false);
            line(y++,"× "+p.unitPrice,active ? focus : muted,3);
          } else line(y++,p.units+" × "+p.unitPrice,active ? focus : muted,3);
        } else tableRow(y++,p,active);
      }
      if (missing) line(Math.min(y+1,end),widthOf(note)<=width ? note : missing+" unpriced positions",warning);
      footer("↑↓ select  Enter details  "+edit+closed+"b breakdown  r rename  Esc back",
        "↑↓  ↵ info  "+edit+closed+"b totals  r rename  Esc",
        "↵ info  "+edit+closed+"r rename  Esc",
        "↵ "+edit+(hasClosed?"z  ":"")+"b  r  Esc");
    },
  };
}
