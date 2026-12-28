# Version-specific BOBJ import and aeration

These excerpts come from the tested 12 × 8 × 9 Tideborn domain centered at (0,0,2.5). Use only on trusted locally generated caches. The binary layout and coordinate normalization must match the Blender build. Verify by measuring the raw first-frame bounds against the domain before joining water surfaces. Confirm triangle indices are valid. Adapt the height trim, frame range and visibility to the new shot.

The import is called from the same Blender build script with b for bpy, np for NumPy, root for the project directory and gate for the clamped smoothstep. ob creates and links an object. key inserts a keyframe for the named property at the given frame. material creates a node-based Principled material from a name, linear color, roughness, metallic, noise scale and emission strength. The shader assumes Blender 5.0 socket names. The optional spray_points table seeds a supplemental effect. Changes in mesh topology preclude interpolating these frames by vertex index.

## check.py

```python
from pathlib import Path
import gzip,numpy as np
def read(f):
 with gzip.open(f,'rb') as g:
  number=lambda:int.from_bytes(g.read(4),'little')
  v=np.frombuffer(g.read(12*number()),'<f').reshape(-1,3)*12+[0,0,2.5]
  g.read(12*number());faces=np.frombuffer(g.read(12*number()),'<i').reshape(-1,3)
 return v,faces
if __name__=='__main__':
 for f in sorted(Path('cache/mesh').glob('*.gz'))[::4]:
  v,fs=read(f);print(f.stem,len(v),v.min(0).round(2),v.max(0).round(2),sum(v[:,2]>.22))

```

## liquid.py

```python
# SPDX-License-Identifier: GPL-3.0-or-later
# Pack the moving portion of the baked Mantaflow surface. One mesh per sampled frame.
from runpy import run_path
read=run_path(str(root/'scripts/check.py'))['read']
exec((root/'scripts/aeration.py').read_text())
spray_points={}
def domain_blend(x,y,t):
 return np.clip((5.74-np.abs(x))*.9,0,1)*np.clip((3.76-np.abs(y))*.9,0,1)*gate(t,.11,.23)*(1-gate(t,.706,.84))
for f in range(13,85):
 t=(f-1)/100
 vtx,tri=read(root/f'cache/mesh/fluid_mesh_{f:04}.bobj.gz')
 x0,y0,z0=vtx.T
 w=domain_blend(x0,y0,t)
 tri=tri[z0[tri].max(axis=1)<6.65]
 z0[:]=w*(z0-.108)*(.86-.38*np.clip(z0/2.7,0,1))-(1-w)*.36
 spray_points[f]=vtx[(z0>.118)&(z0<1.8)&(np.abs(x0)<4.8)&(np.abs(y0)<2.9)]
 tri=tri[(z0[tri].max(axis=1)>-.32)]
 if not len(tri):continue
 ii,index=np.unique(tri.ravel(),return_inverse=True)
 m=b.data.meshes.new(f'FLIP {f:03}');m.vertices.add(len(ii));m.vertices.foreach_set('co',vtx[ii].astype('f').ravel())
 m.loops.add(index.size);m.loops.foreach_set('vertex_index',index.astype('i'))
 m.polygons.add(len(tri));m.polygons.foreach_set('loop_start',np.arange(0,index.size,3,dtype='i'));m.polygons.foreach_set('use_smooth',np.ones(len(tri),dtype=bool));m.update()
 a=ob(m.name,m);m.materials.append(surfMat)
 for k in [f-1,f,f+1]:
  a.hide_render=k!=f;a.hide_viewport=k!=f;key(a,'hide_render',k);key(a,'hide_viewport',k)

```

## aeration.py

```python
# SPDX-License-Identifier: GPL-3.0-or-later
# Shade whitewater from world elevation modulated by coherent capillary noise.
surfMat=material('Breaking liquid • aeration',(.166,.293,.352),.156,.06,11,.05)
nodes=surfMat.node_tree.nodes;link=surfMat.node_tree.links.new
bsdf=nodes['Principled BSDF'];bsdf.inputs['Transmission Weight'].default_value=.68;bsdf.inputs['IOR'].default_value=1.333
geo=nodes.new('ShaderNodeNewGeometry')
xyz=nodes.new('ShaderNodeSeparateXYZ');link(geo.outputs['Position'],xyz.inputs[0])
def remap(socket,lo,hi,outlo=0.,outhi=1.):
 a=nodes.new('ShaderNodeMapRange')
 for inp,vv in zip(list(a.inputs)[1:5],[lo,hi,outlo,outhi]):inp.default_value=vv
 link(socket,a.inputs[0]);return a.outputs[0]
def product(a,b):
 node=nodes.new('ShaderNodeMath');node.operation='MULTIPLY';link(a,node.inputs[0]);link(b,node.inputs[1]);return node.outputs[0]
def mixnode(amount,a,b):
 m=nodes.new('ShaderNodeMixShader');link(amount,m.inputs[0]);link(a,m.inputs[1]);link(b,m.inputs[2]);return m.outputs[0]
noise=nodes.new('ShaderNodeTexNoise');noise.inputs['Scale'].default_value=18;noise.inputs['Detail'].default_value=5
link(geo.outputs[0],noise.inputs['Vector'])
crest=remap(xyz.outputs['Z'],.02,.53,.025,1)
white=nodes.new('ShaderNodeBsdfPrincipled')
for name,value in [('Base Color',(.59,.779,.831,1)),('Roughness',.34),('Emission Color',(.42,.66,.79,1)),('Emission Strength',.35)]:white.inputs[name].default_value=value
foamcoat=mixnode(product(crest,remap(noise.outputs[0],.417,.682)),bsdf.outputs[0],white.outputs[0])
airy=mixnode(product(crest,remap(noise.outputs[0],.38,.65,.72,.16)),foamcoat,nodes.new('ShaderNodeBsdfTransparent').outputs[0])
link(mixnode(remap(xyz.outputs['Z'],-.038,.16),nodes.new('ShaderNodeBsdfGlass').outputs[0],airy),nodes['Material Output'].inputs[0])

```
