import {readFileSync,writeFileSync} from "node:fs";
import {direct,shortlist,briefSchema} from "../src/design/director.js";
const folder = new URL("../../perfume-studio/",import.meta.url);
try {
 const brief=briefSchema.parse(JSON.parse(readFileSync(new URL("brief.json",folder),"utf8")));
 const args=process.argv.slice(2);
 const result=args[0]==="--replay" ? {brief,model:"Codex session replay",...shortlist(JSON.parse(readFileSync(new URL("codex.json",folder),"utf8")),args.slice(1))}
   : await direct(brief,args,process.env.LIVECRAFT_DIRECTOR_MODEL);
 writeFileSync(new URL("run.json",folder),JSON.stringify(result,null,2));
 console.log(result.fingerprints);
} catch(e) { console.error(e instanceof Error ? e.message.slice(0,200) : "generation failed");process.exitCode=1; }
