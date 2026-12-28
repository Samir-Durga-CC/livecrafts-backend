from direct import generate,plan
from feedback import record
import json,sys
cases=json.load(open(sys.argv[1]))
p=generate(cases,{})
assert [x['mode'] for x in p]==['exploded','bloom','flyby','sunpath','pulse']
assert generate(cases,{})==p
for s in ['jewellery','watch perfume']:
 try:plan(dict(brand='X',brief=s),{})
 except ValueError:continue
 raise AssertionError(s)
b=dict(brand='Astra',brief='A green watch')
a=plan(b,{})
m={}
for i in range(5):record(m,a,'reject')
assert m=={'watch':{'exploded':-2}}
assert plan(b,m)['mode']=='orbit'
assert plan(b,m)['accent']=='287d69'
assert generate(cases,m)[1:]==p[1:]
print('Passed five routes, deterministic output, unknown and ambiguous briefs, preference cap, reranking, color and category isolation')
