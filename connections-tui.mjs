import {healthLabel,healthText,sourceNames,syncHealth} from "./book/sync-health.mjs";
import {bankNames, listConnections, providerNames} from "./book/bank-access.mjs";
import {accessHelp, countText, loginLabel, robinhoodNotice} from "./bank-actions.mjs";
import {quoteKeyStatus,quoteProviders} from "./quotes.mjs";
import {accent, actionMenu, reader, strong, warning} from "./tui-layout.mjs";

const statusNames = {
  saved:"Login saved", missing:"Login missing", mixed:"Check logins", changed:"File changed",
  unknown:"Check credentials", disconnected:"Disconnected", new:"Not set up",
  renew:"Login required", setup:"Finish setup",
};

export function knownProviders(inventory) {
  const known = new Set(inventory.transactions?.accounts.map(a => a.source));
  if (inventory.brokerage?.accounts.length) known.add("robinhood");
  return bankNames.filter(name => known.has(name));
}

// A cached quote or an attempted sync doesn't advance these saved times.
function activity(inventory) {
  const {lastSync,lastImport} = inventory.transactions ?? {};
  const updates = [
    ["Last bank sync","Bank sync",lastSync],
    ["Prices fetched","Prices",inventory.lastPriceFetch],
    ["Last import","Import",lastImport],
  ].filter(([,,stamp])=>stamp).map(([label,short,stamp])=>({label,short,date:new Date(stamp)}));
  const latest = updates.sort((a,b)=>b.date-a.date)[0];
  const format = {month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit"};
  return {
    summary:latest ? latest.short+" · "+latest.date.toLocaleString("en-US",format) : "Banks and prices",
    short:latest && latest.short+" · "+latest.date.toLocaleDateString("en-US",{month:"short",day:"numeric"}),
    times:updates.map(({label,date})=>label.padEnd(17)+date.toLocaleString("en-US",{...format,second:"2-digit"})),
  };
}

// History travels with the book. A local registration is a separate fact.
// Keep ordinary offline browsing available on credential store errors.
export function connectionState(path, inventory, read = listConnections, updates = new Map()) {
  if (!inventory.netWorth) return;
  const known = knownProviders(inventory);
  const recent = activity(inventory);
  let connections;
  try {
    ({connections} = read(path,undefined,{details:true}));
  } catch (error) {
    return {...recent,summary:"Check bank access",error:error.message,providers:[]};
  }
  const history = syncHealth(path);
  const providers = bankNames.map(name => {
    const connection = connections.find(c => c.name === name);
    const health = history.find(item=>item.source===name);
    const update = updates.get(name) ?? health;
    let status = connection?.status ?? (known.includes(name) ? "disconnected" : "new");
    if (status === "saved") {
      if (["login","connect"].includes(update?.action)) status = "renew";
      else if (name === "simplefin" && !known.includes(name) && !connection.account_count) status = "setup";
    }
    const available = status === "saved" ? update?.available ?? 0 : 0;
    let hint = statusNames[status];
    if (available) hint = countText(available,"account") + " available to add";
    else if (status === "saved" && connection.account_count != null)
      hint += " · " + countText(connection.account_count,"account");
    const problem = status==="saved" && health && (health.stale || health.status!=="ok");
    if (problem) hint=healthLabel(health);
    return {name,status,hint,available,health,problem,hasHistory:known.includes(name),logins:connection?.logins ?? []};
  });
  const attention = providers.filter(p => p.problem || !["saved","new"].includes(p.status));
  return {...recent,providers,first:attention[0]?.name};
}

function description({name,status}) {
  if (status === "changed") return [["Check this file, then disconnect the old login before reconnecting.",warning]];
  if (status === "unknown") return [["Check the credential store on this computer.",warning]];
  return [accessHelp[name]];
}

function loginPrompt({name,status,logins}) {
  const label = status === "new" ? "Connect" : "Reconnect";
  if (name === "robinhood") return {label,help:robinhoodNotice};
  if (name === "mercury") {
    const instruction = logins.length ? "Choose a login to reconnect or add a new one." : "Sign in to one business at a time.";
    return {label:logins.length ? "Manage logins" : label,help:accessHelp.mercury + "\n" + instruction};
  }
  const instruction = status === "new"
    ? "Link your bank at bridge.simplefin.org, then copy your setup token."
    : "Get a new setup token at bridge.simplefin.org to reconnect.";
  return {label,help:accessHelp.simplefin + "\n" + instruction};
}

// Explain the choice before setup. A saved connection only needs its status
// and the short access description when someone comes back to sync.
function connectionGuide(bank) {
  if (!["new","disconnected"].includes(bank.status)) return description(bank);
  if (bank.name === "simplefin") return [
    "SimpleFIN Bridge is a paid service that gives Moneyfile read-only access to balances and transactions at supported banks.",
    ["Check your bank at bridge.simplefin.org → Supported institutions",strong],
  ];
  return ["Moneyfile syncs directly through " + providerNames[bank.name] + "’s MCP server."];
}

function mercuryLogins(logins) {
  const lines = [];
  for (const [i,login] of logins.entries()) {
    if (i) lines.push("");
    lines.push([loginLabel(login,i),strong]);
    for (const name of login.accounts) lines.push("  " + name);
    if (login.status === "saved" && login.accounts.length !== login.account_count)
      lines.push("Sync to refresh the account list.");
  }
  return reader("Mercury logins",lines,{label:"Back"});
}

function providerView(name, context) {
  const title = providerNames[name];
  const bank = () => context.state().providers.find(p => p.name === name);
  const viewAccounts = {label:"View accounts",help:"Open an account to browse its activity.",
    run:open => open(context.accounts(name))};
  let notice;
  function perform(action,open) {
    context.inTerminal(async () => {
      notice = undefined;
      let result, error;
      try { result = await context.manage(action,name); }
      catch (e) { error = e; }
      // A setup can save a login before account selection is cancelled.
      try { context.afterAction(name,result,error); }
      catch (e) { error ??= e; }
      menu.reset();
      if (error) open(reader(error.loginSaved ? "SimpleFIN setup" : title + " needs attention",[error.message],{label:"Back"}));
      else if (result.data.accounts) {
        const heading = action === "connect" ? "SimpleFIN connected" : "SimpleFIN accounts";
        const next = result.data.accounts.length ? {...viewAccounts,run:(open,frame,back) => {
          back();
          viewAccounts.run(open);
        }} : {label:"Back"};
        open(reader(heading,result.message.split("\n"),next));
      } else if (result.data.removed)
        open(reader(title,result.message.split("\n"),{label:"Back"}));
      else notice = result.message;
    });
  }
  function confirmDisconnect(open) {
    const multiple = bank().logins.length > 1;
    open(actionMenu({
      title:"Disconnect " + title + "?",
      items:() => [
        {label:"Cancel",run:(_open,_frame,back) => back()},
        {label:multiple ? "Continue" : "Disconnect",run:(_open,_frame,back) => { back(); perform("disconnect",open); }},
      ],
      details:() => [
        ["This computer will stop syncing with " + title + (multiple ? " for the selected businesses" : ""),strong],
        ...(multiple ? ["Next, choose one Mercury business or all of them"] : []),
        "You keep all your records",
        "You may also want to revoke permission in " + title,
      ],
    }));
  }
  const menu = actionMenu({
    title,
    items() {
      if (context.state().error) return [backItem];
      const current = bank();
      const {status,logins,available,hasHistory} = current;
      const bridge = name === "simplefin";
      const mercury = name === "mercury";
      const actions = [];
      const addAccounts = open => perform("accounts",open);
      if (status === "setup" || available)
        actions.push({label:"Add accounts",help:"Pick accounts to import and sync from SimpleFIN Bridge.",run:addAccounts});
      if (status === "saved") {
        actions.push({label:"Sync " + title,short:"Sync",
          help:bridge ? "Refresh linked accounts and check for new ones." :
            mercury ? "Refresh accounts for all connected businesses." : "Refresh balances, transactions and holdings.",
          run:(open,frame) => {
            notice = undefined;
            menu.reset();
            open(context.sync(frame,name,bridge ? () => addAccounts(open) : undefined));
          }});
        if (mercury) actions.push({label:"Add login",help:"Sign in to another Mercury business.",
          run:open => perform("add",open)});
      } else if (!["setup","changed","unknown"].includes(status)) {
        actions.push({...loginPrompt(current),
          run:open => perform(bridge ? "connect" : "login",open)});
      }
      if (mercury && logins.length)
        actions.push({label:"View logins",help:"See the accounts linked to each business.",run:open => open(mercuryLogins(logins))});
      if (hasHistory) actions.push(viewAccounts);
      if (logins.length) {
        actions.push({label:"Disconnect…",help:"Stop syncing on this computer and keep your records.",run:confirmDisconnect});
      }
      return [...actions,backItem];
    },
    details(index,item) {
      if (context.state().error) return [[context.state().error,warning]];
      const current = bank();
      const help = item.help && !["changed","unknown"].includes(current.status) ? item.help.split("\n") : description(current);
      const status = ["new","disconnected"].includes(current.status) ? [] : [[current.hint,strong]];
      return [...(notice && !index ? [[notice,accent]] : []),...status,...help];
    },
  });
  return menu;
}

const backItem = {label:"Back",help:"Return to Connections.",run:(_open,_frame,back) => back()};

// Price keys belong to this computer user across files. Only check local
// status on entry and after a prompt, never on Home or during a redraw.
function priceConnection({id,name,connection},context) {
  const readStatus = context.readPriceKeyStatus ?? quoteKeyStatus;
  const stock = connection === "stocks";
  const guide = stock
    ? ["Stock prices require your own Alpha Vantage API key.","Get a key at www.alphavantage.co/support/#api-key"]
    : ["Crypto prices work without a key. You can add a CoinGecko Demo API key.","Get a Demo key at www.coingecko.com/en/api/pricing"];
  const syncHelp = stock ? "Refresh stock prices for this file using ticker symbols."
    : "Refresh crypto prices for this file using CoinGecko IDs.";
  let status = readStatus(id);
  function screen() {
    function setup(open) {
      context.inTerminal(async () => {
        try {
          await context.setupPriceKey(id);
          // setupQuoteKey verifies the saved credential before returning.
          status = "saved";
        } catch (error) {
          status = readStatus(id);
          open(reader(name,[error.message],{label:"Back"}));
        }
        menu.reset();
      });
    }
    const menu = actionMenu({
      title:name,
      items() {
        const sync = {
          label:"Sync prices",help:[syncHelp,"Moneyfile contacts "+name+" only when a price needs updating."],
          run:(open,frame) => open(context.sync(frame,connection)),
        };
        const key = {
          label:status === "saved" ? "Replace API key" : "Set up API key",
          short:status === "saved" ? "Replace key" : "Set up key",
          help:[...guide,"Enter the key at the hidden prompt. All your moneyfiles on this computer use the same "+name+" key."],
          run:setup,
        };
        if (stock && status === "missing") return [key,backItem];
        return [sync,key,backItem];
      },
      details(index,item) {
        const lines = status === "saved" ? [["API key saved on this computer",strong]] :
          status === "unknown" ? [["Check your credential store. Setup replaces any existing key.",warning]] : [];
        return lines.concat(item.help);
      },
    });
    return menu;
  }
  return {
    connection,label:name,caption:sourceNames[connection],
    get hint() {
      if (status === "unknown") return "Check credentials";
      if (status === "saved") return "API key saved";
      return stock ? "API key required" : "API key optional";
    },
    details:() => status === "saved" ? [syncHelp,"Your saved API key applies to all your moneyfiles on this computer."] : [...guide],
    run:open => open(screen()),
  };
}

export function connectionsView(context, preferred) {
  const state = context.state();
  const prices = Object.values(quoteProviders).map(provider=>priceConnection(provider,context));
  const items = () => [
    ...context.state().providers.map(bank => ({
      connection:bank.name,label:providerNames[bank.name],caption:bank.name === "simplefin" ? "Other banks" : "Direct",
      short:bank.name === "simplefin" && bank.status === "new" ? "Other banks" : undefined,
      hint:bank.hint,run:open => open(providerView(bank.name,context)),
      details:() => [...(bank.health ? [[healthText(bank.health),bank.problem ? warning : strong]] : []),...connectionGuide(bank)],
    })),
    ...prices,
    {...backItem,label:"Back to Home",details:() => context.state().error
      ? [[context.state().error,warning]] : ["Return to your moneyfile."]},
  ];
  const target = preferred ?? state.first;
  const initial = target ? items().findIndex(item => item.connection === target) : state.error ? prices.length : 0;
  return actionMenu({
    title:"Connections",items,initial:Math.max(0,initial),
    details:(_index,item)=>{
      const {times} = context.state();
      return times.length ? [...item.details(),"",...times] : item.details();
    },
  });
}
