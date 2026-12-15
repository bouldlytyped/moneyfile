import {backups} from "./book/backup.mjs";
import {basename} from "node:path";
import {pinned, recentFiles} from "./book/selection.mjs";
import {runApp} from "tui";
import {actionMenu, browserApp, reader, strong, warning} from "./tui-layout.mjs";

export function unlockChoice(choose) {
  const items = [
    {label:"Ask for my passphrase each time",short:"Ask each time",run:()=>choose(false)},
    {label:"Automatically unlock on this computer",short:"Auto-unlock",run:()=>choose(true)},
  ];
  return browserApp(actionMenu({
    title:"Unlock this moneyfile",
    items:()=>items,
    details:()=>[
      ["Auto-unlock lets local agents read and edit your entire moneyfile.",strong],
      "",
      "It saves a key on this computer. Any app with access to the key and file can open it.",
      "You can then schedule daily sync separately under Sync.",
      "",
      "Change this later in Settings → Agent access.",
    ],
    guide:"↑↓ select   Enter confirm   Esc ask each time",
  }),()=>choose(false));
}

export async function chooseUnlock() {
  let automatic = false;
  const app = runApp(unlockChoice(value=>{
    automatic = value;
    app.stop();
  }));
  await app.done();
  return automatic;
}

export function fileMenu({path,welcome,error,manageFile,inTerminal,access,guide}) {
  const entries = [];
  function action(label, command, description, source, short, list=entries) {
    list.push({label,short,description,run(open) {
      inTerminal(async () => {
        try {
          const result = await manageFile(command,path,source);
          if (result?.directory) open(reader("Backups",backupDetails(result),{label:"Back"}));
          if (result?.destination) open(reader("Backup saved",[result.destination,
            ...(result.ok ? [] : [["Run moneyfile verify to review discrepancies.",warning]])],{label:"Back"}));
        } catch (error) {
          open(reader(label,[[error.message,warning]],{label:"Back"}));
        }
      });
    }});
  }
  if (welcome || !pinned) action("Create a new moneyfile","init",
    "Choose a name and passphrase. Save your recovery key separately.",!welcome,"Create new");
  if (!pinned) {
    action("Open an existing moneyfile","open","Enter a path to make this file the default for future commands.",undefined,"Open file");
    const paths = recentFiles().filter(item => welcome || item !== path);
    if (paths.length) entries.push({label:"Recent files",description:"Open a previously selected moneyfile.",run(open) {
      const items = [];
      for (const file of paths) action(basename(file),"open",file,file,undefined,items);
      open(actionMenu({title:"Recent files",items:()=>items,details:(_,item)=>[item.description]}));
    }});
    if (!welcome) action("Move or rename","move","Move to a new path and remove the old file. Reconnect banks and set up auto-unlock and daily sync again. Review backup settings at the new path.");
  }
  if (!welcome) {
    action("Save a backup as…","backup","Save a verified copy at a new path with the same protection.");
    entries.push({label:"Backups",description:"Save now, browse snapshots or set up daily backups.",run(open) {
      open(backupMenu(path,action));
    }});
    entries.push({label:"Agent access",description:"Manage auto-unlock for this file on this computer.",run:open=>open(access())});
  }
  if (welcome && !pinned) entries.push(browseSnapshots(path,action));
  if (!pinned) action("Restore a backup","restore","Restore to a new path. The archive and your current file stay intact.",undefined,"Restore");
  action("Explore a sample","sample","Try two months of invented activity. Changes disappear when you leave the sample.",undefined,"Try sample");
  entries.push({label:"Command guide",description:"Browse the commands available to you and your agent.",run:open=>open(guide())});
  return actionMenu({
    title:welcome ? "Welcome to Moneyfile" : "Settings",welcome,
    items:()=>entries,
    details:(_,item)=>[
      [item.description,strong],
      ...(error ? [["Could not open " + path + " · " + error,warning]] : []),
      ...(pinned ? [["MONEYFILE_LEDGER_PATH is set. Unset it to switch files.",warning]] : []),
      ...(!error ? [welcome ? "Default location" : "Current moneyfile",path] : []),
    ],
  });
}

function backupDetails({daily,keep,directory,snapshot_count,total_bytes}) {
  const details = [[daily ? "Daily backups · keep "+keep : "Daily backups off",strong],directory];
  if (snapshot_count!=null) details.push(snapshot_count+" snapshots · "+total_bytes.toLocaleString()+" bytes");
  return details;
}

function browseSnapshots(path,action) {
  return {label:"Browse snapshots",description:"Find snapshots by filename in this folder. Restore to a new file to keep the original intact.",run(open) {
    try {
      const {directory,snapshots} = backups(path,["list"]);
      if (!snapshots.length) return open(reader("Snapshots",["No matching snapshots in this folder.",directory],{label:"Back"}));
      const items = [];
      for (const copy of snapshots) {
        const label = new Date(copy.created).toLocaleString()+" · "+copy.kind;
        if (!pinned) action(label,"restore",copy.path,copy.path,undefined,items);
        else items.push({label,description:copy.path,run:open=>open(reader("Snapshot",[copy.path,
          "Unset MONEYFILE_LEDGER_PATH before restoring."],{label:"Back"}))});
      }
      open(actionMenu({title:"Snapshots",items:()=>items,details:(_,item)=>[
        item.description,pinned ? "Enter for details" : "Enter to restore a separate working copy.",
      ]}));
    } catch (error) { open(reader("Snapshots",[[error.message,warning]],{label:"Back"})); }
  }};
}

function backupMenu(path,action) {
  const entries = [];
  const add = (label,command,help,choice) => action(label,command,help,choice,undefined,entries);
  add("Save now","backup","Create a verified snapshot here. Manual backups never expire.","default");
  entries.push(browseSnapshots(path,action));
  add("Daily backups","backups","Save before the first change each day. Keep 7 days by default or use 0 to turn off. Safety copies rotate automatically. Manual and pre-upgrade copies stay.","daily");
  add("Choose folder","backups","Use a private folder for new snapshots. Existing copies stay where they are. If the folder is unavailable, changes requiring a backup stop.","folder");
  return actionMenu({title:"Backups",items:()=>entries,details:(_,item)=>{
    try { return [...backupDetails(backups(path)),"",item.description]; }
    catch (error) { return [[error.message,warning]]; }
  }});
}
