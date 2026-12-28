"""Local, explicit reviewer preferences. No implicit scoring based on clicks."""
import json,sys
from pathlib import Path
def record(memory,plan,vote):
 if vote not in ('keep','reject'):raise ValueError('Vote keep or reject')
 row=memory.setdefault(plan['id'],{})
 mode=plan['mode']
 row[mode]=max(-2,min(2,row.get(mode,0)+(1 if vote=='keep' else -1)))
 return memory
if __name__=='__main__':
 plans,subject,vote,destination=sys.argv[1:]
 plan=next(p for p in json.loads(Path(plans).read_text()) if p['id']==subject)
 f=Path(destination)
 memory=json.loads(f.read_text()) if f.exists() else {}
 f.write_text(json.dumps(record(memory,plan,vote),indent=2))
