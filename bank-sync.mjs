import {namedAccounts} from "./book/nicknames.mjs";
import {saveSnapshot, syncWindow} from "./ledger.mjs";
import {chooseFeedAccounts} from "./book/account-matching.mjs";
import {loginNeeded, openBankBook} from "./book/bank-access.mjs";
import {snapshot} from "./robinhood.mjs";
import {brokerageSnapshot} from "./brokerage.mjs";
import {calendarMonth} from "./comparison.mjs";
import {mercuryActivity, mercuryWindow, mercuryMonth, saveMercurySnapshot} from "./mercury.mjs";
import {bankProfile, withBank} from "./bank-mcp.mjs";

export async function syncBank(name, month, {credentials, request=fetch, path, now=new Date(), skipUnconnected=false,
  accountChoices, chooseAccount, onAccount}={}) {
  const period = name === "mercury" && month !== undefined ? calendarMonth(month) : undefined;
  const profile = bankProfile(name);
  const {db, registrations} = openBankBook(path,true);
  const rosters = new Map();
  try {
    const stores = credentials ?? registrations(name);
    const connections = stores.map(store => ({store,record:store.load()}));
    if (!connections.length && skipUnconnected) return null;
    if (!connections.length) throw loginNeeded(name);
    if (name === "mercury") {
      const window = period ?? mercuryWindow(db,now);
      const {revision} = db.prepare("SELECT revision FROM sync_state").get();
      const accounts = [];
      for (const connection of connections) {
        onAccount?.();
        connection.accounts = await withBank(profile,connection.store,
          read => period ? mercuryMonth(read,period) : mercuryActivity(read,window,onAccount),request,connection.record);
        accounts.push(...connection.accounts);
      }
      accountChoices ??= await chooseFeedAccounts(db, accounts, chooseAccount);
      const changes = saveMercurySnapshot(db,{...window,revision,accountChoices},accounts);
      // A historical statement can predate some accounts. Only a full refresh
      // establishes the current roster for each independently authorized company.
      if (!period) {
        for (const login of connections) rosters.set(login.store, login.accounts.map(a => a.externalId));
        return {source:name,accounts:changes.map((row,i) => ({...row,start:accounts[i].startDay,end:window.end}))};
      }
      return {source:name,month,accounts:changes.map((row,i) => ({...row,reconciled:true,posted:accounts[i].rows.size}))};
    }
    const window = syncWindow(db,now);
    const {store,record} = connections[0];
    onAccount?.();
    return await withBank(profile,store,async read => {
      const accounts = await snapshot(read,window,onAccount);
      const brokerage = await brokerageSnapshot(read,onAccount);
      accountChoices ??= await chooseFeedAccounts(db, accounts, chooseAccount);
      const changes = saveSnapshot(db,{...window,accountChoices},accounts,undefined,brokerage);
      rosters.set(store, [...accounts.map(a => a.externalId ?? a.id), ...brokerage.map(a => "brokerage/" + a.key)]);
      const labels = db.prepare(`SELECT a.name FROM ${namedAccounts} a JOIN sources s ON s.account_id=a.id
        WHERE s.connection_id='robinhood' AND s.external_key=?`);
      return {source:name,accounts:changes,brokerage:brokerage.map(a => ({
        name:labels.get("brokerage/" + a.key).name,positions:a.positions.length,
      }))};
    },request,record);
  } finally {
    // An encrypted ledger commits on close. Publish membership only afterwards.
    db.close();
    for (const [store,keys] of rosters) store.recordAccounts(keys);
  }
}

export function syncText(report) {
  const lines = report.accounts.map(a => a.name + " · " + a.added + " added, " + a.updated + " updated, " +
    (a.reconciled ? a.posted + " posted · statement reconciled for " + report.month : a.start ? "posted activity " + a.start + " through " + a.end : a.removed + " pending removed") +
    (a.held_for_review ? " · " + a.held_for_review + " file rows held for review" : ""));
  for (const a of report.brokerage ?? []) lines.push(a.name + " · " + a.positions + " open positions");
  return lines.join("\n");
}
