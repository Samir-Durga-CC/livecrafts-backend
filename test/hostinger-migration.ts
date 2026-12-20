import assert from "node:assert/strict";
import { checkApproval, migrationTarget, migration, destination, installerParams } from "../src/hostingerMigration.js";
import type { Site } from "../src/types.js";

process.env.LC_HOSTINGER_APPROVAL="test-only-approval-code";
const target={domain:"launch.example",host:"host.example",port:65002,user:"u1234",keyFile:"/keys/key",knownHosts:"/keys/hosts"};
process.env.LC_HOSTINGER_SSH=JSON.stringify(target);
assert.deepEqual(migrationTarget(),target);
const plan={phase:"ready",id:"release",domain:target.domain,site:"a",until:200,pages:[{id:19,title:"Home"}]};
const approval={code:process.env.LC_HOSTINGER_APPROVAL,domain:target.domain,id:plan.id,home:19};
checkApproval(plan,approval,100);
for(const change of [{id:"old"},{domain:"other.example"},{code:""},{code:"test-only-approval-fake"},{home:12}])
  assert.throws(()=>checkApproval(plan,{...approval,...change},100));
assert.throws(()=>checkApproval(plan,approval,200));
assert.throws(()=>checkApproval({...plan,phase:"Uploading"},approval,100));
await assert.rejects(migration({id:"connected"} as Site,"prepare"),/Railway/);
for(const change of [{domain:"bad/path"},{port:0},{host:"-option"},{user:"other"},{knownHosts:"relative"}]){
  process.env.LC_HOSTINGER_SSH=JSON.stringify({...target,...change});
  assert.throws(()=>migrationTarget());
}
const project={...target,domain:"project-in-progress.com",directory:"wp-remote-connection-by-sam",adminEmail:"admin@example.com"};
for(const directory of [undefined,"", "../other","wp-admin","folder/child","test;cmd","/"]){
  process.env.LC_HOSTINGER_SSH=JSON.stringify({...project,directory});
  assert.throws(()=>migrationTarget());
}
process.env.LC_HOSTINGER_SSH=JSON.stringify(project);
assert.equal(destination(migrationTarget()),"project-in-progress.com/wp-remote-connection-by-sam");
const params=installerParams(migrationTarget(),"7.0");
assert.equal(params.overwrite,false);
assert.equal(params.directory,project.directory);
assert.ok(!("database" in params));
assert.throws(()=>checkApproval({...plan,domain:destination(project)},{...approval,domain:project.domain},100));
await assert.rejects(migration({id:"sandbox"} as Site,"approve",approval,undefined,true),/Owner approval/);
console.log("Hostinger target, folder isolation, provisioning, approval, expiry, agent restrictions and source checks passed.");
