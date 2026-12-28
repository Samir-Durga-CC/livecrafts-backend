# Moving collider example

The isolated Blender script below expects its motion functions from the same build.py as the visible rig. For this excerpt the necessary functions are inline below. Replace the exec line in solve.py with those functions in a standalone adaptation. Provide scene/ and cache/ under a fresh project and save the script in scripts/. Run an audited local Blender build in background with factory startup, auto-execution disabled and python-exit-code 1. This example resets the scene. Never run it in an active artist session. The 96 division test hit the ceiling. At 108 divisions a few high points still reached it. Measure clearance in the new shot rather than treating these numbers as defaults.

## Shared functions

```python
def smooth(x):
 x=min(1,max(0,x));return x*x*(3-2*x)
def gate(t,a,z):return smooth((t-a)/(z-a))
def path(t):
 rise=gate(t,.12,.596);near=gate(t,.49,.718)-gate(t,.735,.98);late=gate(t,.7,1)
 p=V((-.94+3.52*gate(t,0,.56)-1.15*near+.51*late,-2.9*near+.35*sin(9*t),-1.56+5.78*rise+.22*sin(t*15)-.66*near+.48*late))
 points=[p.copy()];rots=[]
 for j in range(N):
  u=j/N;theta=(.32+.92*sin(u*10.5+.21-3.55*(t-.58)))*gate(t,.16+u*.17,.45+u*.22)
  theta+=.19*cos(9*t-14*u)+.93*late*exp(-u*6)
  phi=.72*sin(11*u-7*t)+near*.79*exp(-u*4)
  mat=M.Rotation(-phi,3,'Z')@M.Rotation(-theta,3,'Y')
  rots.append(mat);p=p+mat@V((-step,0,0));points.append(p)
 return points,rots,near

```

## solve.py

```python
# SPDX-License-Identifier: GPL-3.0-or-later
# Adapted from Tideborn water_lab.py
import bpy as b, numpy as np,os
from mathutils import Vector as V,Matrix as M
from math import *
from pathlib import Path
root=Path(__file__).resolve().parents[1]
src=(root/'scripts/build.py').read_text()
exec(src[src.index('def smooth'):src.index('def key')]+src[src.index('def path'):src.index('basis=arm')])
N=44;step=12/N
b.ops.wm.read_factory_settings(use_empty=True)
s=b.context.scene;s.render.fps=20;s.frame_end=85
def block(n,x,size):
 b.ops.mesh.primitive_cube_add(size=1,location=x);a=b.context.object;a.name=n;a.dimensions=size;b.ops.object.transform_apply(location=False,rotation=False,scale=True);return a
def mod(o,kind):
 m=o.modifiers.new(kind,'FLUID');m.fluid_type=kind;b.context.view_layer.update();return m
D=block('Breach domain',(0,0,2.5),(12,8,9))
ds=mod(D,'DOMAIN').domain_settings
ds.domain_type='LIQUID';ds.resolution_max=int(os.getenv('RES','108'));ds.cache_type='ALL';ds.cache_directory='//../cache';ds.cache_frame_start=1;ds.cache_frame_end=85;ds.use_mesh=True;ds.mesh_scale=2;ds.timesteps_max=6;ds.time_scale=1.22;ds.mesh_particle_radius=1.37;ds.flip_ratio=.91;ds.mesh_smoothen_pos=2;ds.mesh_smoothen_neg=2
fill=block('Lagoon volume',(0,0,-.94),(11.95,7.95,2.1))
flow=mod(fill,'FLOW').flow_settings;flow.flow_type='LIQUID';flow.flow_behavior='GEOMETRY';fill.hide_render=True;fill.display_type='WIRE'
def hull(t):
 ps,rs,near=path(t);hd=M.Rotation(-.43-.81*near+.13*sin(t*10),3,'Z')@M.Rotation(-.14-.12*sin(t*14)+.28*near,3,'Y')
 rings=[(ps[0]+hd@V((x,0,0)),hd,r) for x,r in [(1.22,.22),(.8,.39),(.32,.59)]]
 rings.extend((ps[i],rs[i],(.51+.1*sin(i/4)**2)*(1-(i/N)**2.7)+.02) for i in range(N))
 return np.array([p+m@V((0,r*sin(a*pi/6),r*cos(a*pi/6))) for p,m,r in rings for a in range(12)],dtype='f')
v=hull(0);n=len(v)
faces=[(j+i,j+(i+1)%12,j+12+(i+1)%12,j+12+i) for j in range(0,n-12,12) for i in range(12)]+[tuple(reversed(range(12))),tuple(range(n-12,n))]
data=b.data.meshes.new('Watertight proxy');data.from_pydata(v,[],faces);data.update()
o=b.data.objects.new('Head and 44 spinal stations',data);s.collection.objects.link(o);o.shape_key_add(name='Rest')
for f in range(1,86,2):
 k=o.shape_key_add(name=str(f),from_mix=False);k.data.foreach_set('co',hull((f-1)/100).ravel())
 for j in [f-2,f,f+2]:k.value=float(j==f);k.keyframe_insert(data_path='value',frame=j)
e=mod(o,'EFFECTOR').effector_settings;e.surface_distance=.001;e.subframes=2
s.frame_set(1);b.ops.object.select_all(action='DESELECT');D.select_set(True);b.context.view_layer.objects.active=D
b.ops.wm.save_as_mainfile(filepath=str(root/'scene/solver.blend'))
print('BAKING',flush=True);print(b.ops.fluid.bake_all(),flush=True)

```
