import json,re,hashlib,sys,os,subprocess,shutil,argparse
from pathlib import Path
base=Path(__file__).resolve().parents[1]
catalog={
 'watch':('watch watches horology timepiece chronograph dial',('exploded','precision mechanism mechanical hidden craft'),('orbit','silhouette polished classic'),'152536','d2ab68',['Under the dial','The escapement','In perfect time']),
 'scent':('perfume fragrance scent cologne parfum',('bloom','floral flower opens botanical'),('orbit','minimal glass sculptural'),'e5ac95','9a2925',['First light','In bloom','The dry down']),
 'auto':('car automotive coupe roadster sedan vehicle',('flyby','sports speed fast driver'),('orbit','silhouette sculptural calm'),'11151f','ef5429',['Velocity','Slipstream','After dark']),
 'space':('architecture house home pavilion architect villa',('sunpath','sun daylight light quiet'),('exploded','structure assembly modular'),'bab9a2','98734e',['Approach','Into the shade','Long shadows']),
 'audio':('speaker speakers audio sound hifi stereo',('pulse','playful feels sound bass portable'),('exploded','engineering inside parts'),'f5be42','f34118',['Turn it up','Feel the beat','Find your rhythm'])}
def plan(row,memory):
 brand=row['brand'].strip();brief=row['brief'].strip()
 if not brand or len(brand)>32 or not brief or len(brief)>900:raise ValueError('Expected a short brand and a one-sentence brief')
 words=set(re.findall('[a-z]+',brief.lower()))
 scores={k:len(words.intersection(v[0].split())) for k,v in catalog.items()}
 winners=[k for k in catalog if scores[k]==max(scores.values())]
 if not max(scores.values()) or len(winners)!=1:raise ValueError('Unknown or ambiguous subject. Add a supported product noun or an original rig.')
 name=winners[0];_,first,second,bg,accent,copy=catalog[name]
 options=[]
 for mode,hints in [first,second]:
  reasons=sorted(words.intersection(hints.split()))
  votes=memory.get(name,{}).get(mode,0)
  options.append(dict(mode=mode,match=reasons,preference=max(-2,min(2,votes)),score=len(reasons)+max(-2,min(2,votes))))
 chosen=max(options,key=lambda c:c['score'])['mode']
 key=hashlib.sha256((brief+brand).encode()).hexdigest()
 if 'blue' in words:accent='2968b1'
 if 'green' in words:accent='287d69'
 if 'red' in words:accent='c12919'
 return dict(brand=brand,brief=brief,id=name,bg=bg,accent=accent,chapters=copy if chosen==first[0] else ['First impression','Study the form','The details'],options=options,mode=chosen,seed=int(key[:7],16),fps=20,frames=49,industry=['Luxury watches','Fine fragrance','Automotive','Architecture','Consumer products'][list(catalog).index(name)])
def generate(briefs,memory):
 plans=[plan(a,memory) for a in briefs]
 if len({p['id'] for p in plans})!=len(plans):raise ValueError('Use separate output folders for multiple brands in the same industry')
 return plans
if __name__=='__main__':
 ap=argparse.ArgumentParser();ap.add_argument('input',type=Path);ap.add_argument('--memory',type=Path);ap.add_argument('--out',type=Path,required=True);ap.add_argument('--stage',choices=['plan','preview','render','site','all'],default='plan');ap.add_argument('--only',choices=catalog)
 args=ap.parse_args();out=args.out.resolve();out.mkdir(exist_ok=True,parents=True)
 plans=generate(json.loads(args.input.read_text()),json.loads(args.memory.read_text()) if args.memory else {})
 for f in ['scene','work','site','evidence']:(out/f).mkdir(exist_ok=True)
 (out/'plans.json').write_text(json.dumps(plans,indent=2,ensure_ascii=False))
 for p in plans:
  k=p['id']
  if args.only and args.only!=k:continue
  print(k,p['mode'],flush=True)
  if args.stage in ['preview','render','all']:
   stamp=out/'work'/(k+'.json')
   if args.stage!='preview':stamp.unlink(missing_ok=True)
   with open(out/'evidence'/(k+'-'+args.stage+'.log'),'w') as log:
    subprocess.run([os.environ.get('B','blender'),'-b','-t','16','--factory-startup','--disable-autoexec','--python-exit-code','1','-P',str(base/'engine/rigs.py'),'--',str(out),k,args.stage],stdout=log,stderr=subprocess.STDOUT,check=True)
   if args.stage!='preview':stamp.write_text(json.dumps(p))
 if args.stage in ['site','all']:
  for p in plans:
   stamp=out/'work'/(p['id']+'.json')
   if not stamp.exists() or json.loads(stamp.read_text())!=p:raise ValueError('Render this plan before publishing '+p['id'])
  subprocess.run([sys.executable,str(base/'engine/publish.py'),str(out)],check=True)
