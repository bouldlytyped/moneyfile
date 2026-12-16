// Build from an explicit file list. Never stage the working tree or node_modules.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import manifest from "../package.json" with {type:"json"};
import lock from "../package-lock.json" with {type:"json"};

const output = resolve("dist");
const stage = mkdtempSync(join(tmpdir(),"moneyfile-package-"));
try {
  // Only the allowlisted archive is publishable. Keep npm publish disabled in the checkout.
  const {files,scripts,private:privateCheckout,...pkg} = manifest;
  assert.equal(privateCheckout,true);
  assert.equal(pkg.name,"moneyfile");
  for (const field of ["name","version","license","dependencies","engines","bin"]) {
    assert.deepEqual(lock.packages[""][field],pkg[field],"Update package-lock.json for "+field);
  }
  for (const path of files) {
    if (path.startsWith("design/brand/")) {
      assert.match(path,/^design\/brand\/(?:(?:document|favicon|terminal|web)\/)?[\w-]+\.(?:ans|icns|ico|md|png|svg|txt)$/);
    } else if (path !== "LICENSE") assert.match(path,/^(?:[\w-]+\/)?[\w-]+\.(?:mjs|md|sql|svg)$/);
    assert.ok(lstatSync(path).isFile(),"Expected a regular file at "+path);
    const target = join(stage,path);
    mkdirSync(dirname(target),{recursive:true});
    copyFileSync(path,target);
  }
  // Ship the reviewed dependency tree, including optional native variants.
  // Leave build and test scripts in the checkout.
  writeFileSync(join(stage,"package.json"),JSON.stringify(pkg,null,2)+"\n");
  copyFileSync("package-lock.json",join(stage,"npm-shrinkwrap.json"));
  const [packed] = JSON.parse(execFileSync(process.execPath,[process.env.npm_execpath,
    "pack","--ignore-scripts","--json"],{cwd:stage,encoding:"utf8"}));
  assert.deepEqual(packed.files.map(file=>file.path).sort(),[...files,"package.json","npm-shrinkwrap.json"].sort());
  const bytes = readFileSync(join(stage,packed.filename));
  const checksum = createHash("sha256").update(bytes).digest("hex")+"  "+packed.filename+"\n";
  mkdirSync(output,{recursive:true});
  writeFileSync(join(output,packed.filename),bytes);
  writeFileSync(join(output,packed.filename+".sha256"),checksum);
  console.log("Built "+join(output,packed.filename)+" and SHA-256 checksum");
} finally {
  rmSync(stage,{recursive:true,force:true});
}
