import {authenticate} from "./book/protection.mjs";
import {bankNames, loginDetails, openBankBook, providerNames, withGrantLock} from "./book/bank-access.mjs";
import {loginChanged} from "./book/sync-health.mjs";
import {refreshBridge} from "./sync-all.mjs";
import {bridgeReportText} from "./simplefin.mjs";

const displayName = text => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
export const countText = (n, unit) => n + " " + unit + (n === 1 ? "" : "s");
export const accessHelp = {
  robinhood:"Moneyfile will only read from Robinhood",
  mercury:"Moneyfile can only read from Mercury",
  simplefin:"Moneyfile can only read from accounts connected through SimpleFIN Bridge",
};
export const robinhoodNotice = accessHelp.robinhood +
  ". Robinhood may grant permission to trade, but Moneyfile never uses that permission.";

export function loginLabel(login, index) {
  const label = login.business ? displayName(login.business) : "Login " + (index + 1);
  return label + " · " + login.status + (login.account_count == null ? "" : " · " + countText(login.account_count, "account"));
}

export function connectionsText(connections) {
  if (!connections.length) return "No matching bank connections for this moneyfile on this computer.";
  return connections.map(c => {
    const access = c.provider_access === "read_only" ? "Read only" : accessHelp[c.name];
    const lines = [[providerNames[c.name], c.status, countText(c.login_count, "login"),
      c.account_count == null ? "account count unavailable" : countText(c.account_count, "account"), access].join(" · ")];
    c.logins?.forEach((login, i) => {
      const grouped = c.name === "mercury";
      if (grouped) lines.push("  " + loginLabel(login, i));
      const prefix = login.business && login.business + " · ";
      for (const account of login.accounts) {
        const label = prefix && account.startsWith(prefix) ? account.slice(prefix.length) : account;
        lines.push((grouped ? "    " : "  ") + displayName(label));
      }
      if (c.name === "simplefin" && login.status === "saved" && !login.account_count)
        lines.push("    Run moneyfile simplefin accounts to add accounts.");
      else if (login.status === "saved" && login.accounts.length !== login.account_count)
        lines.push("    Run moneyfile sync " + c.name + " to update account names.");
    });
    return lines.join("\n");
  }).join("\n");
}

async function chooseMercury(db, stores, adding, ui) {
  const labels = loginDetails(db, "mercury", stores).map(loginLabel);
  const choices = labels.map((label,i) => (adding ? "Reconnect " : "Disconnect ") + label +
    (labels.indexOf(label) !== labels.lastIndexOf(label) ? " (login " + (i+1) + ")" : ""));
  const extra = adding ? "Add login" : "Disconnect all Mercury logins";
  const selection = await ui.select("Mercury", [...choices, extra]);
  if (!selection) return null;
  if (selection === extra) return adding ? [] : stores;
  return [stores[choices.indexOf(selection)]];
}

export function accountOptions({candidates}) {
  const labels = candidates.map(c => "Link to " + displayName(c.name) + " · " + displayName(c.scope_name ?? c.scope) +
    (c.first_day ? " · " + c.first_day + " through " + c.last_day : ""));
  const separate = "Keep separate as a new account";
  const options = labels.map((label,i) => {
    const value = candidates[i].id;
    if (labels.indexOf(label) !== labels.lastIndexOf(label)) label += " · " + value;
    return {label,value};
  });
  return [...options, {label:separate,value:"new"}];
}

export async function chooseFileAccount(ui, account) {
  const {provider, name, kind} = account;
  const choices = accountOptions(account);
  const choice = await ui.select(providerNames[provider] + " · " + displayName(name) + " · " + kind.replaceAll("_", " ") +
    "\nDid you already import this account? Linking keeps its name and sends overlapping file rows to review.",
    choices.map(c => c.label));
  return choices.find(c => c.label === choice)?.value;
}

async function authorize(name, book, ui, addLogin) {
  const {bankProfile, loginBank, loginMercury} = await import("./bank-mcp.mjs");
  let label = providerNames[name];
  if (name === "mercury") {
    const stores = book.registrations(name);
    const selected = !addLogin && stores.length ? await chooseMercury(book.db, stores, true, ui) : [];
    if (!selected) return {data:{},message:"Login cancelled."};
    ui.message("In your browser, sign in to the Mercury business you want to connect.");
    const businesses = await loginMercury(selected[0] ?? book.mercuryStore(), stores);
    label += " · " + businesses.map(displayName).join(", ");
  } else {
    ui.message(robinhoodNotice);
    ui.message("Opening your bank in the default browser. Return here after approving access.");
    await loginBank(bankProfile(name), book.credentials(name));
  }
  return {data:{connection:name,authorized:true},message:"Authorized " + label + "."};
}

async function disconnect(name, book, ui) {
  const stores = book.registrations(name);
  const selected = stores.length > 1 ? await chooseMercury(book.db, stores, false, ui) : stores;
  if (!selected) return {data:{},message:"Disconnect cancelled."};
  for (const store of selected) store.disconnect();
  const removed = selected.length;
  const provider = providerNames[name];
  if (!removed) return {data:{name,removed},message:provider + " was already disconnected on this computer."};
  const label = stores.length > 1 ? countText(removed, provider + " login") : provider;
  return {data:{name,removed},message:"Disconnected " + label + " on this computer.\nYour records are still in your local moneyfile."};
}

async function chooseBridgeAccount(ui, name) {
  const kinds = {"Skip this account":undefined, "Credit card":"credit_card", Checking:"checking", Savings:"savings"};
  const choice = await ui.select("How should Moneyfile import " + displayName(name) + "?", Object.keys(kinds));
  if (!choice) throw new Error("Selection cancelled. No accounts imported.");
  return kinds[choice];
}

async function setupBridge(path, connect, ui) {
  let setupToken;
  if (connect) {
    const book = openBankBook(path);
    try {
      const store = book.credentials("simplefin");
      store.checkSetup();
      if (store.registered) ui.message("This replaces the SimpleFIN login for this file on this computer.");
    } finally { book.db.close(); }
    ui.message("Sign in at bridge.simplefin.org and link your bank if needed.\n" +
      "Choose New App Connection in SimpleFIN Bridge.\n" +
      "Name it Moneyfile, create the connection, then copy the setup token.");
    setupToken = ui.secret("Paste the token here (hidden) and press Enter. Leave blank to cancel.\n> ").trim();
    if (!setupToken) return {data:{status:"cancelled"},message:"Connection cancelled."};
    ui.message("Connecting to SimpleFIN Bridge…");
  }
  const report = await withGrantLock(() => refreshBridge({
    path,setupToken,select:name => chooseBridgeAccount(ui,name),chooseAccount:account => chooseFileAccount(ui,account),
    onAccount:() => ui.message((connect ? "Connected. " : "") + "Checking for new accounts and syncing linked accounts…"),
  }));
  return {data:report,message:bridgeReportText(report,{setup:true})};
}

// Both entry points hand control to the owner's terminal. No credentials or
// browser callbacks pass through the full-screen view or its action objects.
export async function bankAction(action, name, path, ui) {
  if (!bankNames.includes(name)) throw new Error("Choose one of " + bankNames.join(", ") + ".");
  const bridge = name === "simplefin";
  const addLogin = name === "mercury" && action === "add";
  if (!addLogin && action !== "disconnect" && !(bridge ? ["connect","accounts"].includes(action) : action === "login"))
    throw new Error("Unsupported action for " + providerNames[name] + ".");
  ui.message("Moneyfile · " + displayName(path));
  authenticate(path);
  if (bridge && action !== "disconnect") return setupBridge(path,action === "connect",ui);
  return withGrantLock(async () => {
    const book = openBankBook(path);
    try {
      const result = action === "disconnect" ? await disconnect(name,book,ui) : await authorize(name,book,ui,addLogin);
      if (result.data.removed || result.data.authorized)
        loginChanged(path,name,book.registrations(name).length>0);
      return result;
    } finally { book.db.close(); }
  });
}
