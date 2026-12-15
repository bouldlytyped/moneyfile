import {configureSchedule,scheduleAdvice,scheduleStatus,scheduleText} from "./book/schedule.mjs";
import {healthText,syncHealth,sourceNames,advice} from "./book/sync-health.mjs";
import {actionMenu,reader,strong,warning} from "./tui-layout.mjs";

export function syncMenu(path,inTerminal,manageFile,syncScreen) {
  const items = [
    {label:"Sync now",help:"Refresh connected banks and holding prices.",
      run(open,frame,back) { back(); open(syncScreen(frame)); }},
    {label:"Automatic sync",short:"Daily sync",help:"Set a daily time and manage notifications.",
      run:open=>open(scheduleMenu(path,inTerminal,manageFile))},
    {label:"Sync health",help:"Check each provider’s last attempt and last successful update.",run(open) {
      const health = syncHealth(path);
      open(reader("Sync health",health.length ? health.flatMap(row=>[healthText(row),""]) :
        ["No sync attempts recorded for this file on this computer."],{label:"Back"}));
    }},
  ];
  return actionMenu({title:"Sync",items:()=>items,details:(_,item)=>[item.help]});
}

function scheduleMenu(path,inTerminal,manageFile) {
  let status = scheduleStatus(path);
  function change(action) {
    return open => inTerminal(async()=>{
      try {
        if (action==="daily") await manageFile("schedule",path);
        else if (action==="notify") configureSchedule(path,"daily",{notifications:status.notifications ? "off" : "on"});
        else configureSchedule(path,"off");
        status=scheduleStatus(path);
      } catch (error) {
        open(reader("Automatic sync",[[error.message,warning]],{label:"Back"}));
      }
    });
  }
  return actionMenu({
    title:"Automatic sync",
    items:()=>[
      {label:status.enabled ? "Change time" : "Enable daily sync",short:status.enabled ? "Time" : "Enable",
        run:change("daily"),help:"Refresh banks and prices daily. For encrypted files, enable auto-unlock in Settings → Agent access."},
      ...(status.enabled ? [
        {label:status.notifications ? "Mute notifications" : "Enable notifications",short:"Notifications",run:change("notify"),
          help:"Show a private desktop alert when a sync needs your attention."},
        {label:"Turn off daily sync",short:"Turn off",run:change("off"),help:"Stop scheduling future syncs on this computer."},
      ] : []),
    ],
    details:(_,item)=>[
      ...scheduleText(status).split("\n").map(text=>[text,scheduleAdvice[status.status] ? warning : strong]),
      ...(status.issues ?? []).filter(i=>i.source!=="file").map(i=>[sourceNames[i.source]+" · "+advice[i.action],warning]),
      "",item.help,
    ],
  });
}
