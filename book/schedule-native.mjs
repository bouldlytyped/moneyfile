// All three schedulers start a short-lived process in the owner's login
// session. Only the opaque job ID is passed to it. No shell evaluates paths.
import {execFileSync} from "node:child_process";
import {existsSync,rmSync} from "node:fs";
import {homedir} from "node:os";
import {join,isAbsolute} from "node:path";
import {fileURLToPath} from "node:url";
import {windowsTool,writeLocal} from "./platform.mjs";

const worker = fileURLToPath(new URL("./scheduled-sync.mjs",import.meta.url));
const xml = value => value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const unitArg = value => '"'+value.replace(/[\\"]/g,"\\$&").replaceAll("%","%%").replaceAll("$",()=>"$$")+'"';
const ps = value => "'"+value.replaceAll("'","''")+"'";
const powershell = () => windowsTool("WindowsPowerShell","v1.0","powershell.exe");
const label = id => "org.moneyfile.sync."+id;

export function jobDefinition(platform,id,time,node=process.execPath,runner=worker) {
  const name = label(id);
  const args = [node,runner,id];
  if (args.some(arg=>/[\r\n\0]/.test(arg))) throw new Error("Invalid scheduler path.");
  const [hour,minute] = time.split(":").map(Number);
  if (platform==="darwin") return {plist:`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${name}</string>
<key>ProgramArguments</key><array>${args.map(a=>"<string>"+xml(a)+"</string>").join("")}</array>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>
<key>RunAtLoad</key><true/>
</dict></plist>`};
  if (platform==="linux") return {
    service:`[Unit]
Description=Moneyfile sync
[Service]
Type=oneshot
ExecStart=${args.map(unitArg).join(" ")}
TimeoutStartSec=1h
`,
    timer:`[Unit]
Description=Daily Moneyfile sync
[Timer]
OnCalendar=*-*-* ${time}:00
Persistent=true
OnStartupSec=1min
AccuracySec=1s
[Install]
WantedBy=timers.target
`};
  if (platform==="win32") return {script:`
$ErrorActionPreference='Stop'
$user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action=New-ScheduledTaskAction -Execute ${ps(node)} -Argument ${ps('"'+runner+'" '+id)}
$daily=New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.AddHours(${hour}).AddMinutes(${minute}))
$login=New-ScheduledTaskTrigger -AtLogOn -User $user
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)
Register-ScheduledTask -TaskName '${name}' -Action $action -Trigger @($daily,$login) -Settings $settings -Principal $principal -Force | Out-Null`};
  throw new Error("Scheduling requires macOS, Linux with systemd, or Windows.");
}

function run(program,...args) {
  execFileSync(program,args,{stdio:"pipe",timeout:30000,windowsHide:true});
}

export function nativeSchedule(id,time) {
  const name = label(id);
  const job = jobDefinition(process.platform,id,time ?? "00:00");
  if (job.plist) {
    const domain = "gui/"+process.getuid();
    const file = join(homedir(),"Library","LaunchAgents",name+".plist");
    let loaded = false;
    try { run("/bin/launchctl","print",domain+"/"+name); loaded=true; }
    catch { /* A first install has no existing job. */ }
    if (loaded) run("/bin/launchctl","bootout",domain+"/"+name);
    if (!time) return rmSync(file,{force:true});
    writeLocal(file,job.plist);
    run("/bin/launchctl","bootstrap",domain,file);
  } else if (job.timer) {
    const base = process.env.XDG_CONFIG_HOME;
    const dir = join(base && isAbsolute(base) ? base : join(homedir(),".config"),"systemd","user");
    const control = (...args)=>run("/usr/bin/systemctl","--user",...args);
    const service = join(dir,name+".service"), timer = join(dir,name+".timer");
    if (time) {
      writeLocal(service,job.service);
      writeLocal(timer,job.timer);
      control("daemon-reload");
      control("enable",name+".timer");
      control("restart",name+".timer");
    } else {
      if (existsSync(timer)) control("disable","--now",name+".timer");
      for (const file of [timer,service]) rmSync(file,{force:true});
      control("daemon-reload");
    }
  } else {
    const remove = `$ErrorActionPreference='Stop'
Get-ScheduledTask | Where-Object TaskName -eq '${name}' | Unregister-ScheduledTask -Confirm:$false`;
    run(powershell(),"-NoProfile","-NonInteractive","-Command",time ? job.script : remove);
  }
}

// Keep even the name of the institution and the file off the lock screen.
export function notifyAttention() {
  const message = "Sync needs attention. Open Moneyfile and check Settings.";
  const mark = file => fileURLToPath(new URL("../design/brand/favicon/"+file,import.meta.url));
  if (process.platform==="darwin")
    run("/usr/bin/osascript","-e",'display notification "'+message+'" with title "Moneyfile"');
  else if (process.platform==="linux") run("/usr/bin/notify-send","--icon",mark("favicon-32.png"),"Moneyfile",message);
  else if (process.platform==="win32")
    run(powershell(),"-NoProfile","-NonInteractive","-Command",`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
$icon=New-Object System.Windows.Forms.NotifyIcon
try {
  try {
    $mark=[System.Drawing.Icon]::new(${ps(mark("favicon.ico"))},16,16)
    $icon.Icon=$mark
  } catch { $icon.Icon=[System.Drawing.SystemIcons]::Information }
  $icon.Visible=$true
  $icon.ShowBalloonTip(5000,'Moneyfile','${message}',[System.Windows.Forms.ToolTipIcon]::Warning)
  Start-Sleep -Seconds 6
} finally {
  $icon.Dispose()
  if ($mark) { $mark.Dispose() }
}`);
}
