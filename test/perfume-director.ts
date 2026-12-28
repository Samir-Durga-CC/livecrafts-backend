import assert from "node:assert/strict";
import {shortlist,briefSchema} from "../src/design/director.js";
const plans=Array.from({length:6},(_,i)=>({
 name:"Study "+i,mode:i<3?"journey":"index",artwork:["dusk","fig","amber","stone","sea","fig"][i],
 headline:"The scent",intro:"The scent of dusk "+i,chapters:Array(3).fill("A quiet dusk."),
 pacing:i<3?"slow":"brisk",angle:i*4
}));
const first=shortlist(plans);
assert.deepEqual(first.selected.map(d=>d.mode),["journey","index"]);
assert.equal(shortlist(plans,first.fingerprints).fingerprints.some(f=>first.fingerprints.includes(f)),false);
assert.throws(()=>shortlist(plans.map(p=>({...p,artwork:"fig"}))));
assert.throws(()=>shortlist(plans.slice(1)));
assert.throws(()=>briefSchema.parse({brand:"Demo"}));
console.log("Director tests passed");
