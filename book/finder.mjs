import {execFileSync} from "node:child_process";
import {copyFileSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import manifest from "../package.json" with {type:"json"};

const bundle = "org.moneyfile.terminal";
const type = "org.moneyfile.document";
const documentIcon = "Moneyfile.icns";
const cli = fileURLToPath(new URL("../bin/moneyfile.mjs", import.meta.url));

// Terminal opens a private, single-use .command file. This avoids typing a
// command into an existing shell or saving the document path in shell history.
// Quote for AppleScript at build time, then for the shell at launch time.
export function finderScript(node, executable) {
  return `on run
  launchMoneyfile("")
end run

on open documentsToOpen
  repeat with documentToOpen in documentsToOpen
    set filePath to POSIX path of documentToOpen
    if filePath does not end with ".moneyfile" then error "Choose a .moneyfile document."
    launchMoneyfile(filePath)
  end repeat
end open

on launchMoneyfile(filePath)
  set nodePath to ${JSON.stringify(node)}
  set cliPath to ${JSON.stringify(executable)}
  set invocation to "exec " & quoted form of nodePath & " " & quoted form of cliPath
  if filePath is not "" then
    set invocation to "unset MONEYFILE_LEDGER_PATH" & linefeed & invocation & " -- " & quoted form of filePath
  end if
  set launchDir to do shell script "/usr/bin/mktemp -d /tmp/moneyfile.XXXXXXXXXX"
  set launcher to launchDir & "/Moneyfile.command"
  set launchText to "#!/bin/sh" & linefeed & "cd ~" & linefeed & "/bin/rm -f " & quoted form of launcher & linefeed & "/bin/rmdir " & quoted form of launchDir & linefeed & invocation & linefeed
  try
    do shell script "umask 077; /usr/bin/printf %s " & quoted form of launchText & " > " & quoted form of launcher & " && /bin/chmod 700 " & quoted form of launcher & " && /usr/bin/open -b com.apple.Terminal " & quoted form of launcher
  on error reason
    do shell script "/bin/rm -f " & quoted form of launcher & "; /bin/rmdir " & quoted form of launchDir
    error reason
  end try
end launchMoneyfile`;
}

function run(command,...args) {
  return execFileSync(command,args,{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
}

function info(app) {
  return JSON.parse(run("/usr/bin/plutil","-convert","json","-o","-",join(app,"Contents","Info.plist")));
}

export function installFinder() {
  if (process.platform !== "darwin") throw new Error("Finder integration requires macOS.");
  const applications = join(homedir(),"Applications");
  const path = join(applications,"Moneyfile.app");
  mkdirSync(applications,{recursive:true});
  const existing = lstatSync(path,{throwIfNoEntry:false});
  if (existing && (!existing.isDirectory() || info(path).CFBundleIdentifier !== bundle))
    throw new Error("Another app already exists at " + path + ". Move it before installing.");
  const stage = mkdtempSync(join(applications,".moneyfile-"));
  const app = join(stage,"Moneyfile.app");
  const previous = join(stage,"previous");
  try {
    run("/usr/bin/osacompile","-o",app,"-e",finderScript(process.execPath,cli));
    copyFileSync(new URL("../design/brand/document/"+documentIcon,import.meta.url),join(app,"Contents","Resources",documentIcon));
    const plist = info(app);
    // osacompile supplies generic permission descriptions and a wildcard
    // document handler. The launcher only needs Moneyfile documents.
    for (const key of Object.keys(plist)) if (key.endsWith("UsageDescription")) delete plist[key];
    // The template's named "droplet" asset can override CFBundleIconFile.
    delete plist.CFBundleIconName;
    Object.assign(plist,{
      CFBundleIdentifier:bundle, CFBundleShortVersionString:manifest.version, CFBundleVersion:"5",
      CFBundleIconFile:documentIcon, LSUIElement:true,
      CFBundleDocumentTypes:[{
        CFBundleTypeName:"Moneyfile",CFBundleTypeRole:"Editor",LSHandlerRank:"Owner",
        LSItemContentTypes:[type],CFBundleTypeIconFile:documentIcon,
      }],
      UTExportedTypeDeclarations:[{
        UTTypeIdentifier:type,UTTypeDescription:"Moneyfile",UTTypeConformsTo:["public.data"],
        UTTypeIconFile:documentIcon,UTTypeTagSpecification:{"public.filename-extension":["moneyfile"]},
      }],
    });
    const file = join(app,"Contents","Info.plist");
    writeFileSync(file,JSON.stringify(plist));
    run("/usr/bin/plutil","-convert","xml1",file);
    run("/usr/bin/codesign","--force","--sign","-",app);
    run("/usr/bin/codesign","--verify","--strict",app);
    if (existing) renameSync(path,previous);
    try { renameSync(app,path); }
    catch (error) {
      if (existing) renameSync(previous,path);
      throw error;
    }
    const probe = join(stage,"Document.moneyfile");
    writeFileSync(probe,"",{flag:"wx"});
    return {path,default_handler:register(path,probe) === path};
  } finally { rmSync(stage,{recursive:true,force:true}); }
}

function register(path,probe) {
  // Register the declared type without overriding an explicit user choice.
  return run("/usr/bin/osascript","-l","JavaScript","-e",`
    ObjC.import("AppKit");
    ObjC.import("CoreServices");
    function run(args) {
      const status = $.LSRegisterURL($.NSURL.fileURLWithPath(args[0]),true);
      if (status) throw Error("Launch Services registration failed (" + status + ")");
      const url = $.NSURL.fileURLWithPath(args[1]);
      return ObjC.unwrap($.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL(url).path) || "";
    }`,path,probe);
}
