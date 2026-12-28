# Working shader and input binding

Use response.md first. This specimen expects a WebGL2 canvas, four buttons with IDs wind, anger, gills, closeup, a pause button, a state element, and the data contract below. Provide a fallback for missing WebGL2 or decompression. Load the model metadata and response code before the renderer. Adapt the tag mapping and key lighting to the subject.

The packed format is little endian. A base64 gzip stream contains two uint32 counts (vertices and indices), then 13 signed 16-bit values per vertex, then uint32 triangle indices. The 26-byte record stores position times 2048, normal times 32760, square-root color times 1000, semantic ID, tip weight times 1000, spine station times 500, and side sign. The model.spine array has 44 relative centers. The example uses a specific local head yaw and Z-up coordinates. Recalibrate both when changing assets. Tags 1 through 15 are iris, pupil, upper lid, brow, gill, mane, whisker, mandible, beard, lower lid, mouth, limb fringe, nostril, antler and eye socket. Zero is general geometry. Never assume an arbitrary glTF already has these attributes.

## live.js

```js
const el=q=>document.querySelector(q),c=el('canvas'),sim=life(),{s,input}=sim
const vs=`#version 300 es
precision highp float;
layout(location=0) in vec3 p;layout(location=1) in vec3 n;layout(location=2) in vec3 color;layout(location=3) in vec4 data;
uniform vec3 spine[44];uniform vec4 mood,air,view;uniform vec2 lens;
out vec3 norm,albedo,local,world;flat out int tag;out float flap;
mat2 rot(float a){float k=cos(a),h=sin(a);return mat2(k,h,-h,k);}
vec3 twist(vec3 x,vec3 axis,float a){return x*cos(a)+cross(axis,x)*sin(a)+axis*dot(axis,x)*(1.-cos(a));}
void main(){
 vec3 v=p/2048.,N=n/32760.;local=v;albedo=color/1000.;int k=int(data.x),i=min(42,int(data.z/500.));tag=k;
 float tip=data.y/1000.,side=data.w,tm=air.x,b=air.y,wind=air.z,ang=mood.z,blink=mood.w,dx=mood.x,dy=mood.y;
 flap=tip;
 float turn=sin(tm*.71)*.042+dx*.36+view.x*.3-.115*ang;
 float nod=.044*b+.21*dy-.115*ang+.018*sin(tm*1.8);
 if(k!=0&&k!=12){
  v.xy=rot(.969)*v.xy;N.xy=rot(.969)*N.xy;
  if(k==1||k==2){
   float h=1.-.96*blink-.25*ang;
   v.z=.176+(v.z-.176)*h+.018*dy;
   v.x-=.016*dx*side;
   if(k==2){v.x-=.034*dx*side;v.z+=.019*dy;v.x=.42+(v.x-.42)*(1.-.38*ang);}
   v.y+=side*(.026*ang-.087*blink);
  }
  if(k==3||k==4){v.z-=(k==3?.107*blink:.0)+ang*(k==4?.034:.017)*smoothstep(.0,.48,v.x);v.y+=.006*side*ang;}
  if(k==10)v.z+=.037*blink;
  if(k==5){v.y+=side*tip*(.018+.128*air.w);v.z+=tip*(.062*b+.032*ang);v.x-=.087*tip*air.w;}
  if(k==8||k==9||k==11){float open=-.034*b-.146*ang;v.xz=rot(open)*v.xz;N.xz=rot(open)*N.xz;}
  if(k==6||k==7||k==9){
   float a=tm*(2.15+wind*1.7)-tip*4.+v.y*2.;
   v.z+=tip*(.086+.22*wind)*(sin(a)+.4*sin(2.6*a))+.17*wind*tip;
   v.y+=tip*(.07+.26*wind)*sin(a*.79+side);v.x-=tip*.42*wind;
  }
  v.xy=rot(-.969)*v.xy;N.xy=rot(-.969)*N.xy;
 }
 if(k==12)v.z+=tip*(.06+.12*wind)*sin(tm*2.8-tip*5.);
 float j=data.z/500.,h=exp(-.014*(j-8.)*(j-8.));
 vec3 base=mix(spine[i],spine[i+1],j-float(i));
 vec3 tangent=normalize(spine[i+1]-spine[i]);
 float axial=smoothstep(0.,7.,j)*(.45*view.x+.085*sin(j*.36-1.37*tm));
 v=base+twist(v-base,tangent,axial);N=twist(N,tangent,axial);
 v=base+(v-base)*(1.+h*(.07*b+.046*ang)*smoothstep(0.,4.,j));
 float a=clamp(-.26*local.x-.18*local.z,0.,1.);
 float body=sin(tm*1.14+local.x*1.6)*.13+view.x*.63+dx*.14;
 float head=1.-smoothstep(0.,6.,j);
 float yaw=mix(body,turn,head), pitch=mix(-.13*view.y+.068*sin(tm+local.x),nod,head);
 float roll=(view.x*.56+.13*sin(tm*1.32+local.x*1.8))*(1.-head);
 v.yz=rot(roll)*v.yz;N.yz=rot(roll)*N.yz;
 v.xy=rot(yaw)*v.xy;N.xy=rot(yaw)*N.xy;
 v.xz=rot(pitch)*v.xz;N.xz=rot(pitch)*N.xz;
 v.z+=.088*b+.042*sin(tm*.84)+a*.15*sin(1.9*tm+local.x);
 v.y-=ang*.53;
 float zoom=view.z,aspect=view.w;
 world=v;norm=N;
 float d=8.+v.y;float height=mix(lens.x,lens.y,zoom);
 vec2 off=mix(vec2(aspect<1.15?-.18:-1.32,aspect<1.15?-.63:-.82),vec2(aspect<1.15?.04:-.56,.16),zoom);
 gl_Position=vec4(2.*(v.xz-off)*8./(height*vec2(aspect,1.)),d-.8,d);
}`
const fs=`#version 300 es
precision highp float;
in vec3 norm,albedo,local,world;flat in int tag;in float flap;
uniform vec4 mood,air;
out vec4 frag;
uniform highp sampler3D grain;
float noise(vec3 pos){return texture(grain,pos/48.).r;}
void main(){
 vec3 N=normalize(norm),V=normalize(vec3(0,-8,0)-world);
 if(dot(N,V)<0.)N=-N;
 float g=noise(local*39.),q=noise(local*8.);
 N=normalize(N+.13*vec3(g-.5,q-.5,noise(local*56.)-.5));
 float anger=mood.z;
 vec3 L=normalize(vec3(-.52,-.73,1.)),S=normalize(vec3(.84,.35,.63));
 float key=max(0.,dot(N,L)),sun=max(0.,dot(N,S)),edge=pow(1.-max(0.,dot(N,V)),2.45);
 vec3 base=albedo*(.54+.52*q+.36*g);
 vec3 rgb=base*(vec3(.34,.48,.55)*(.6+.36*N.z)+vec3(.62,.87,1.)*key+vec3(1.,.77,.45)*sun*1.3);
 rgb+=vec3(.79,.91,1.)*pow(max(0.,dot(normalize(V+L),N)),49.)*.38;
 rgb+=vec3(1.,.77,.47)*(pow(max(0.,dot(normalize(V+S),N)),24.)*.89+edge*sun*.81);
 rgb+=edge*vec3(.18,.32,.33);
 if(tag==5)rgb=mix(vec3(.018,.046,.043)+vec3(.29,.068,.028)*(.24+anger)*air.w,rgb,smoothstep(.02,.71,flap))+smoothstep(.8,1.,flap)*vec3(.15,.13,.074);
 if(tag==1){
  float rim=pow(max(0.,dot(N,V)),.52);
  vec3 m=vec3(mat2(.566,.824,-.824,.566)*local.xy,local.z);
  float ray=atan(m.z-.185,m.x-.39);
  float fibre=.82+.11*sin(ray*41.)+.09*sin(ray*73.)+.07*g;
  rgb=mix(vec3(1.34,.84,.192),vec3(1.34,.214,.075),anger)*(.22+.87*rim)*fibre;
  rgb+=vec3(.92)*pow(max(0.,dot(N,normalize(V+L))),43.);
 }
 if(tag==2||tag==13||tag==15||tag==11)rgb*=.17;
 if(tag==2)rgb+=vec3(.98)*pow(max(0.,dot(normalize(V+L),N)),19.);
 if(tag==6||tag==9)rgb*=.78;
 if(tag==14)rgb*=vec3(.92,.84,.72);
 rgb*=smoothstep(-5.5,-2.1,world.z)*.9+.11;
 rgb+=vec3(.105,.025,.008)*anger*max(0.,dot(N,-S));
 frag=vec4(rgb,1.);
}`
const pref=matchMedia('(prefers-reduced-motion:reduce)')
let paused=pref.matches,drag=null,tilt=0,last=0,raf=0,draw=()=>{}
function queue(){if(!raf&&!document.hidden)raf=requestAnimationFrame(loop)}
function loop(t){
 raf=0;let dt=last?(t-last)/1000:0;last=t
 if(!paused)sim.step(dt)
 draw()
 const status=paused?'Still':s.anger>.36?'Provoked':s.wind>.42?'Windswept':Math.abs(s.bend)>.23?'Turning':'Breathing'
 if(el('#state').textContent!==status)el('#state').textContent=status
 if(!paused)queue()
}
function pause(value){paused=value;el('#pause').textContent=paused?'Resume':'Pause';last=0;queue()}
function toggle(name,id){pause(false);input[name]=1-input[name];el(id).setAttribute('aria-pressed',!!input[name])}
el('#gills').onclick=()=>toggle('gills','#gills')
el('#wind').onclick=()=>toggle('wind','#wind')
el('#anger').onclick=()=>{input.pulse=0;toggle('anger','#anger');el('#anger').textContent=input.anger?'Soothe':'Provoke'}
el('#closeup').onclick=()=>{toggle('zoom','#closeup');el('#closeup').textContent=input.zoom?'Pull back':'Look closer'}
el('#pause').onclick=()=>pause(!paused)
pref.onchange=()=>pause(pref.matches)
const limit=x=>Math.max(-1,Math.min(1,x))
function track(e){
 input.x=limit(e.clientX/innerWidth*2-1);input.y=limit(1-2*e.clientY/innerHeight)
 if(drag){input.bend=limit(drag.b+(e.clientX-drag.x)*3/innerWidth);tilt=limit((e.clientY-drag.y)*3/innerHeight);drag.moved||=Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>6}
}
c.onpointerdown=e=>{pause(false);c.setPointerCapture(e.pointerId);drag={x:e.clientX,y:e.clientY,b:input.bend};track(e)}
c.onpointermove=track
function release(){drag=null;tilt=0;input.bend=0}
c.onpointerup=e=>{if(drag&&!drag.moved)input.pulse=1;release()}
c.onpointercancel=release
c.onpointerleave=()=>{if(!drag)input.x=input.y=0}
c.onkeydown=e=>{
 if(e.code==='Space'){e.preventDefault();el('#anger').click()}
 if(e.code==='KeyG')el('#gills').click()
 if(e.code==='KeyW')el('#wind').click()
 if(e.key.startsWith('Arrow')){pause(false);e.preventDefault();input.bend=limit(input.bend+({ArrowLeft:-.32,ArrowRight:.32}[e.key]||0));input.y=limit(input.y+({ArrowDown:-.35,ArrowUp:.35}[e.key]||0))}
 if(e.key==='Escape'){release();input.x=input.y=input.anger=input.pulse=0;el('#anger').textContent='Provoke';el('#anger').setAttribute('aria-pressed',false)}
}
async function start(){
 const gl=c.getContext('webgl2',{antialias:true,alpha:true})
 if(!gl)throw Error('WebGL 2 unavailable')
 const program=gl.createProgram()
 for(const [type,source] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){
  const sh=gl.createShader(type);gl.shaderSource(sh,source);gl.compileShader(sh)
  if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(sh))
  gl.attachShader(program,sh)
 }
 gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program))
 gl.useProgram(program)
 const grain=new Uint8Array(48**3);let seed=516
 for(let i=0;i<grain.length;i++){seed=seed*16807%2147483647;grain[i]=seed%256}
 gl.bindTexture(gl.TEXTURE_3D,gl.createTexture())
 gl.texImage3D(gl.TEXTURE_3D,0,gl.R8,48,48,48,0,gl.RED,gl.UNSIGNED_BYTE,grain)
 gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
 gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
 const stream=new Blob([Uint8Array.from(atob(binary),v=>v.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream('gzip'))
 const buf=await new Response(stream).arrayBuffer()
 const [N,count]=new Uint32Array(buf,0,2)
 for(const [type,data] of [[gl.ARRAY_BUFFER,new Int16Array(buf,8,N*13)],[gl.ELEMENT_ARRAY_BUFFER,new Uint32Array(buf,8+26*N,count)]]){
  gl.bindBuffer(type,gl.createBuffer());gl.bufferData(type,data,gl.STATIC_DRAW)
 }
 for(let i=0;i<4;i++){gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,i===3?4:3,gl.SHORT,false,26,6*i)}
 const u=k=>gl.getUniformLocation(program,k)
 gl.uniform3fv(u('spine[0]'),model.spine.flat());gl.enable(gl.DEPTH_TEST)
 const view=u('view'),mood=u('mood'),air=u('air'),lens=u('lens')
 let y=0
 function resize(){const scale=Math.min(devicePixelRatio,1.5,Math.sqrt(1280000/innerWidth/innerHeight));c.width=innerWidth*scale;c.height=innerHeight*scale;gl.viewport(0,0,c.width,c.height);queue()}
 draw=()=>{
  const aspect=c.width/c.height
  if(!paused)y+=.105*(tilt-y)
  gl.uniform4f(view,s.bend,y,s.zoom,aspect);gl.uniform4f(mood,s.x,s.y,s.anger,s.blink)
  gl.uniform4f(air,s.time,s.breath,s.wind,s.flare)
  gl.uniform2f(lens,Math.max(5.6,4.53/aspect),Math.max(3.26,3.12/aspect))
  gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.drawElements(gl.TRIANGLES,count,gl.UNSIGNED_INT,0)
 }
 window.addEventListener('resize',resize);document.addEventListener('visibilitychange',()=>{last=0;queue()})
 c.addEventListener('webglcontextlost',()=>{pause(true);document.body.classList.add('failed')})
 resize();pause(paused)
}
start().catch(e=>{console.error(e);document.body.classList.add('failed')})

```
