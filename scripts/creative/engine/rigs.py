# SPDX-License-Identifier: GPL-3.0-or-later
import bpy as b,random,sys,json,math,os
from math import *
from pathlib import Path
from mathutils import Vector
out,k,stage=sys.argv[-3:];out=Path(out);cfg=next(v for v in json.loads((out/'plans.json').read_text()) if v['id']==k)
random.seed(cfg['seed']);R=random.uniform;mode=cfg['mode']
b.ops.wm.read_factory_settings(use_empty=True);s=b.context.scene
s.render.engine='CYCLES';s.cycles.use_denoising=True;s.cycles.samples=4;s.cycles.max_bounces=5;s.cycles.sample_clamp_indirect=3
s.render.resolution_x=s.render.resolution_y=800;s.render.resolution_percentage=100
s.frame_end=cfg['frames'];s.render.fps=cfg['fps'];s.view_settings.look='AgX - Medium High Contrast'
s.render.image_settings.file_format='PNG'
def color(x):return tuple((int(x[i:i+2],16)/255.)**2.2 for i in (0,2,4))
def mat(name,c,metal=.0,r=.3,trans=0,emit=0):
 m=b.data.materials.new(name);m.use_nodes=True;bs=m.node_tree.nodes.get('Principled BSDF')
 for key,v in [('Base Color',(*color(c),1)),('Metallic',metal),('Roughness',r),('Transmission Weight',trans),('Emission Color',(*color(c),1)),('Emission Strength',emit)]:bs.inputs[key].default_value=v
 return m
def empty(n,par=None):
 o=b.data.objects.new(n,None);s.collection.objects.link(o);o.parent=par;return o
root=empty(cfg['brand']);zero=(0,0,0)
gold=mat('Champagne','cd9851',.87,.21);steel=mat('Platinum','a9b6bf',.94,.19);dark=mat('Graphite','161922',.36,.3);white=mat('Ivory','f5efdb',.12,.28);accent=mat('Accent',cfg['accent'],.38,.25);floor=mat('Floor',cfg['bg'],.14,.38)
def finish(o,m,par,bevel=0,rot=zero):
 o.parent=par;o.rotation_euler=rot;o.data.materials.append(m)
 if bevel:
  d=o.modifiers.new('Chamfer','BEVEL');d.width=bevel;d.segments=3
  o.modifiers.new('Weighted','WEIGHTED_NORMAL')
 return o
def box(pos,size,m,bevel=.02,par=root,rot=zero):
 b.ops.mesh.primitive_cube_add(size=1,location=pos);o=b.context.object;o.dimensions=size;b.ops.object.transform_apply(location=False,rotation=False,scale=True)
 return finish(o,m,par,bevel,rot)
def cyl(pos,r,h,m,par=root,rot=zero,n=80):
 b.ops.mesh.primitive_cylinder_add(vertices=n,radius=r,depth=h,location=pos);return finish(b.context.object,m,par,min(.025,h*.17,r*.1),rot)
def ring(pos,r,w,m,par=root,rot=zero):
 b.ops.mesh.primitive_torus_add(major_segments=96,minor_segments=12,major_radius=r,minor_radius=w,location=pos)
 o=b.context.object
 for p in o.data.polygons:p.use_smooth=True
 return finish(o,m,par,0,rot)
def mesh(name,vs,fs,m,par=root,smooth=True):
 d=b.data.meshes.new(name);d.from_pydata(vs,[],fs);d.materials.append(m);d.update();o=b.data.objects.new(name,d);s.collection.objects.link(o);o.parent=par
 for p in d.polygons:p.use_smooth=smooth
 return o
def tube(pts,r,m,par=root):
 d=b.data.curves.new('line','CURVE');d.dimensions='3D';d.bevel_depth=r;d.bevel_resolution=2;sp=d.splines.new('POLY');sp.points.add(len(pts)-1)
 for p,a in zip(sp.points,pts):p.co=(*a,1)
 o=b.data.objects.new('Edge',d);s.collection.objects.link(o);o.parent=par;d.materials.append(m);return o
def label(st,pos,sz,m,par=root,rot=zero):
 d=b.data.curves.new('Stamp','FONT');d.body=st;d.size=sz;d.extrude=.003;d.align_x='CENTER';d.align_y='CENTER';d.space_character=1.2;o=b.data.objects.new(st,d);s.collection.objects.link(o);o.location=pos;o.rotation_euler=rot;o.parent=par;d.materials.append(m);return o
def aim(o,p):o.rotation_euler=(Vector(p)-o.location).to_track_quat('-Z','Y').to_euler()
def area(x,pow,c,w,h):
 d=b.data.lights.new('Softbox','AREA');d.energy=pow;d.color=color(c);d.shape='RECTANGLE';d.size=w;d.size_y=h;o=b.data.objects.new('Light',d);s.collection.objects.link(o);o.location=x;aim(o,zero);return o
s.world=b.data.worlds.new('Sky');s.world.color=tuple(x*.64+.035 for x in color(cfg['bg']))
b.ops.object.camera_add();cam=b.context.object;s.camera=cam;cam.data.lens=53
key=area((-4,-4,6),720,'fff3d8',4,6);rim=area((4,3,4),1050,'ffffff',1,6);area((-3,3,1),430,'c2dbff',3,2)
def move(o,pos,rot=zero):
 o.location=pos;o.rotation_euler=rot
 for f in ['location','rotation_euler']:o.keyframe_insert(data_path=f,frame=frame)
def shot(x,target=zero):
 cam.location=x;aim(cam,target)
 for f in ['location','rotation_euler']:cam.keyframe_insert(data_path=f,frame=frame)
def deck(z,m=floor):
 pts=[];fs=[]
 for j in range(18):
  a=(j-1)*pi/32; yy=-40 if j==0 else 4+4*sin(a);zz=z if j==0 else z+4*(1-cos(a));pts.extend([(-48,yy,zz),(48,yy,zz)])
  if j:fs.append((2*j-2,2*j-1,2*j+1,2*j))
 pts.extend([(-48,8,50),(48,8,50)]);fs.append((34,35,37,36));mesh("Cyclorama",pts,fs,m,None)
if k=='watch':
 dial=mat('Night blue','0c2637',.48,.32);leather=mat('Alligator','0e1921',.13,.43)
 deck(-2.94);face=empty('Dial',root);mechanism=empty('Movement',root);hands=empty('Hands',root);bezel=empty('Bezel',root)
 for sign in [-1,1]:
  box((0,sign*2.18,0), (1.06,2,.19),leather,.09)
  for a in [-1,1]:
   box((a*.59,sign*1.28,0),(.175,.58,.24),gold,.065,rot=(0,0,a*sign*.18))
   for n in range(15):box((a*.434,sign*(1.48+.107*n),.096),(.014,.062,.011),gold,0)
 cyl(zero,1.33,.26,steel);ring((0,0,.08),1.31,.079,gold)
 cyl((1.409,0,0),.167,.23,gold,root,(0,pi/2,0),32)
 for r in (1.16,1.24,1.31):ring((0,0,.29),r,.036 if r<1.3 else .063,gold,bezel)
 cyl((0,0,.24),1.19,.076,dial,face)
 for n in range(60):
  a=n*pi/30;h=.16 if n%5==0 else .062
  box(((1.1-h/2)*sin(a),(1.1-h/2)*cos(a),.29),(.049 if n%5==0 else .014,h,.023),gold,.003,face,(0,0,-a))
 for j in range(12):ring((0,0,.281),.4+j*.038,.003,steel,face)
 label(cfg['brand'].upper(),(0,.59,.295),.137,white,face)
 for i,(x,y,r) in enumerate([(-.46,.36,.51),(.49,.3,.39),(.08,-.53,.49),(-.79,-.36,.23),(.81,-.36,.23)]):
  gear=empty('Wheel',mechanism);gear.location=(x,y,.161)
  ring(zero,r,.039,gold,gear);cyl(zero,.097,.064,steel,gear)
  for z in range(24):
   a=pi*z/12;box(((r+.042)*sin(a),(r+.042)*cos(a),0),(.055,.069,.043),gold,.005,gear,(0,0,-a))
   if z%4==0:box((.5*r*sin(a),.5*r*cos(a),0),(.036,r,.032),steel,.004,gear,(0,0,-a))
 for a,l,w in [(1.04,.66,.076),(-.91,.92,.057),(-2.9,1.05,.016)]:box((-sin(a)*l*.45,cos(a)*l*.45,.332), (w,l*1.15,.031),accent,.008,hands,(0,0,a))
 cyl((0,0,.36),.079,.061,gold,hands)
 def animate(t):
  spread=sin(t*pi)**2 if mode=='exploded' else .0
  move(root,(0,0,-.93*spread),(.87-.49*spread,.27+.18*sin(t*pi),-.52+t*.95))
  for a,i in [(bezel,2.25),(hands,1.62),(face,1.18),(mechanism,.47)]:move(a,((.35 if a==mechanism else -.45)*spread,0,i*spread))
  for j,a in enumerate(mechanism.children):move(a,a.location.copy(),(0,0,t*4*(-1)**j))
  shot((-.4+3.95*spread,-6.6,2.99-1.28*spread))
if k=='scent':
 deck(-1.51);glass=mat('Crystal','ffdbac',.09,.1,.91);liquid=mat('Essence','e88533',.09,.18,.56);silk=mat('Petal','ef8267',.0,.57);clay=mat('Coral','ba4933',.14,.41)
 box((0,0,-.345),(2,1.08,2.28),glass,.31)
 box((0,0,-.43),(1.79,.88,1.86),liquid,.25)
 for x in [-.83,.83]:box((x,0,-.4),(.044,.98,1.83),glass,.019)
 cyl((0,0,.86),.334,.27,gold);cyl((0,0,.97),.343,.079,accent)
 cap=empty('Stopper',root);cyl((0,0,1.29),.55,.57,clay,cap,n=12)
 for j in range(3):ring((0,0,1.11+j*.16),.547,.011,gold,cap)
 box((0,-.552,-.29),(1.28,.025,1.01),white,.009)
 label(cfg['brand'].upper(),(0,-.57,-.2),.244,accent,root,(pi/2,0,0));label('EAU  DE  PARFUM',(0,-.57,-.55),.068,dark,root,(pi/2,0,0))
 petals=[]
 for j in range(43):
  pts=[];fs=[];size=R(.19,.58)
  for i in range(11):
   x=i*.1
   for l in range(7):
    u=l/3-1;pts.append((x*size,u*size*.43*sin(pi*x)**.69,size*(.33*x*x+.16*u*u+.09*sin(x*5))))
    if i*l:q=len(pts)-1;fs.append((q-8,q-7,q,q-1))
  obj=mesh('Petal',pts,fs,random.choice([clay,silk,white]),None);petals.append((obj,R(0,tau),R(1.15,2.42),R(-1.4,2)))
 def animate(t):
  v=sin(pi*t)**2 if mode=='bloom' else 0
  move(root,(0,0,.13*v),(0,.14*v,-.44+.88*t));move(cap,(0,0,v*.47),(0,0,1.5*t))
  for ob,a,r,z in petals:
   b0=a+t*2.65;move(ob,(r*sin(b0),r*cos(b0)+.59,-1.46+.045*sin(a)+(1.52+z)*v),(v*2+a*v,1.22*v*cos(b0),b0))
  shot((.3,-6.91-v*.62,1.58-1.4*v),(0,0,.11+.25*v))
if k=='audio':
 deck(-1.64);shell=mat('Ochre rubber','ff6826',.11,.35);poly=mat('Rubber','232528',.1,.53)
 box(zero,(2.47,1.12,3.23),shell,.29);box((0,-.54,0),(2.16,.14,2.91),dark,.064)
 front=(pi/2,0,0);drum=empty('Cone',root)
 for x,z,r in [(0,-.34,.94),(-.51,.94,.281)]:
  cyl((x,-.652,z),r,.1,poly,root,front);ring((x,-.709,z),r*.92,r*.052,steel,root,front)
  for j in range(6):ring((x,-.71-j*.013,z),r*(.815-j*.073),.023,poly,drum,front)
  cyl((x,-.751,z),r*.36,.13,accent,drum,front);ring((x,-.815,z),r*.29,.012,gold,drum,front)
 label(cfg['brand'].upper(),(.444,-.645,.99),.156,white,root,front)
 for j in range(8):box((.147+.081*j,-.64,.73),(.035,.05,.046+.129*sin(pi*j/8)),shell,.008)
 for j in range(4):cyl((-.64+j*.411,0,1.65),.13,.102,poly)
 rings=[ring((0,0,0),1,.016,accent,root,front) for _ in range(4)]
 def animate(t):
  move(root,(0,0,.16*sin(pi*t)),(.07*sin(t*tau),.16*sin(t*tau),-.66+1.32*t))
  move(drum,(0,-(sin(pi*t)**2 if mode=='exploded' else .12*sin(t*6*pi)**2),0))
  for j,o in enumerate(rings):
   a=(t*2+j*.25)%1
   move(o,(0,-.86-a*1.4,-.34),front);o.scale=(1.25*sin(pi*a)**.7*sin(pi*t),)*3;o.keyframe_insert(data_path='scale',frame=frame)
  shot((0,-7.39,2.03-.8*sin(pi*t)))
if k=='auto':
 deck(-.03)
 key.data.energy=380;rim.data.energy=500
 paint=mat('Lacquer',cfg['accent'],.59,.215);rubber=mat('Tyre','0d1013',0,.62);tint=mat('Glass','142231',.55,.119);lamp=mat('LED','eafaff',0,.13,0,5);red=mat('Tail','fc1705',0,.2,0,4)
 # left end is the nose
 def shell(rows,m):
  v=[];fs=[]
  for i,(x,w,lo,hi) in enumerate(rows):
   for j in range(40):
    a=j*pi/20;z=sin(a);y=cos(a)
    v.append((x,w*copysign(abs(y)**.47,y),lo+(hi-lo)*(.5+.5*copysign(abs(z)**.56,z))))
    if i:q=i*40+j;p=i*40+(j+1)%40;fs.append((q-40,p-40,p,q))
  fs.extend([tuple(range(39,-1,-1)),tuple(range(len(v)-40,len(v)))])
  o=mesh('Coachwork',v,fs,m);o.modifiers.new('Curvature','SUBSURF').render_levels=2
 shell([(-2.52,.74,.18,.47),(-2.47,.98,.12,.58),(-1.63,.94,.13,.87),(-1.08,.95,.16,.82),(.48,.93,.12,.76),(1.55,1.065,.14,.99),(2.19,1,.17,.9),(2.37,.936,.24,.85)],paint)
 shell([(-1.32,.78,.66,.73),(-.84,.815,.66,.93),(-.28,.742,.63,1.341),(.48,.72,.68,1.4),(1.35,.837,.69,.97),(1.82,.76,.71,.854)],tint)
 box((.18,0,1.31),(.89,1.184,.071),paint,.035)
 for side in [-1,1]:
  tube([(-1.11,.724*side,.79),(-.338,.58*side,1.269),(.06,.583*side,1.337),(.589,.58*side,1.319),(1.75,.833*side,.85)],.037,paint)
  tube([(-1.25,.97*side,.19),(.98,1.01*side,.18),(1.45,1.02*side,.26)],.058,rubber)
  box((-.68,side*.951,1.01),(.266,.265,.09),paint,.044)
  box((-2.45,side*.66,.527),(.103,.544,.053),lamp,.02,rot=(0,.12,-side*.29))
  box((2.35,side*.46,.718),(.048,.882,.048),red)
  for x in [-1.57,1.535]:
   front=(pi/2,0,0);p=(x,side*1.03,.472)
   cyl((x,side*.91,.472),.476,.32,rubber,root,front)
   ring((x,side*1.066,.472),.407,.072,rubber,root,front);ring((x,side*1.104,.472),.337,.019,steel,root,front)
   cyl((x,side*1.1,.472),.306,.025,dark,root,front);cyl((x,side*1.14,.472),.071,.056,steel,root,front)
   for i in range(10):
    a=i*tau/10
    box((x+.188*sin(a),side*1.137,.472+.188*cos(a)),(.034,.028,.28),steel,.008,rot=(0,a+.163,0))
 box((-2.505,0,.305),(.08,1.36,.19),rubber,.035)
 for i in range(10):
  box((0,4+i*.21,1.12+i*.31),(19,.042,.034),red if i%3 else lamp,0,None)
 area((0,-3,5),480,'ffffff',8,.33)
 def animate(t):
  a=(-1.03+1.66*t) if mode=='flyby' else t*pi*1.7
  shot((8.55*sin(a),-8.55*cos(a),1.38+.95*sin(t*pi)),(0,0,.7))
  move(key,(-5+t*10,-3,5))
if k=='space':
 stone=mat('Travertine','d7bea0',0,.75);walnut=mat('Cedar','865336',0,.53);pane=mat('Smoke','739d9c',.4,.135,.22);pool=mat('Water','4a8988',.4,.134)
 deck(-.39);box((0,-3.5,-.19),(17,7,.21),pool);box((0,.53,0),(6,3.1,.22),stone)
 roof=empty('Canopy',root);box((0,.46,2.18),(6.59,3.67,.224),stone,.02,roof)
 box((-.43,1.98,1.08),(5.04,.164,2.04),stone);box((1.86,0,1.04),(1.76,1.64,2),stone)
 box((-.31,.162,1.04),(2.69,.067,2),pane)
 for i in range(22):box((-2.86+.074*i,-.743,1.12),(.031,.133,2.11),walnut,.004)
 for x in [-1.34,-.62,.12,.854]:box((x,.116,1.05),(.033,.06,2.1),dark,0)
 for i in range(13):box((1.84,-1.32-i*.48,.025),(1.21,.417,.093),stone)
 for i in range(34):box((-.26+i*.16,.335,2.046),(.101,3.24,.076),walnut,.005,roof)
 box((2.27,.88,1.57),(.52,.74,3.72),stone)
 b.ops.object.light_add(type='SUN');sun=b.context.object;sun.data.energy=4;sun.data.angle=.05;sun.data.color=(1,.726,.468)
 key.data.energy=162;rim.data.energy=168
 def animate(t):
  move(sun,(0,0,8),(.97,-1.05+t*2.07,0));move(roof,(0,0,1.46*sin(pi*t)**2 if mode=='exploded' else 0))
  shot((5.8-9*t,-12+.98*sin(t*pi),4.18-2.76*t),(0,-.48,1.12))
exec((Path(__file__).parent/'end').read_text())
