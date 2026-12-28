# Independent timing core

Use as an ordinary JS script in a browser. Call life() once per subject. Set input.x, input.y and input.bend in [-1,1], wind, anger, gills and zoom in [0,1]. Set pulse to one for a short startle. Call step(elapsedSeconds) only while active. Read s after each update. The implementation caps large elapsed times so a hidden tab cannot jump far ahead. The seeded blink intervals allow comparison across runs.

Map breath to local chest radius, flare to a gill fan or another delayed secondary channel, anger to the eye aperture and jaw hinge, blink to both eyelids. The example rates are for a fantasy guardian. For a different species, replace them and confirm the result in motion. A tapped reaction should pass from an obvious peak to resting without another click. Test at 30 and 60 Hz.

## life.js

```js
// Seconds, normalized intent. Keep time simulation independent of render rate.
function life(){
 const s={time:0,phase:0,breath:0,blink:0,wind:0,anger:0,x:0,y:0,bend:0,zoom:0,flare:0},input={x:0,y:0,bend:0,wind:0,anger:0,zoom:0,pulse:0,gills:0}
 let next=2.7,seed=712
 function step(dt){
  dt=Math.max(0,Math.min(.1,dt));s.time+=dt
  function ease(k,t,r){s[k]+=(t-s[k])*(1-Math.exp(-dt*r))}
  input.pulse=Math.max(0,input.pulse-dt*.42)
  const want=Math.max(input.anger,Math.min(1,input.pulse*3))
  ease('anger',want,want>s.anger?7:2.3)
  for(let k of ['x','y','wind','bend','zoom'])ease(k,input[k],k==='zoom'?4:k==='wind'?2.3:6)
  s.phase+=dt*(1.47+.13*Math.sin(s.time*.67)+s.anger*1.45)
  s.breath=Math.sin(s.phase)-.14*Math.sin(2*s.phase)
  ease('flare',.32+.28*s.breath+.55*s.anger+input.gills*.94,6)
  const d=s.time-next
  s.blink=d<0||d>.26?0:Math.min(1,d/.075,(.26-d)/.16)
  if(d>.26){seed=seed*16807%2147483647;next=s.time+2.1+seed/2147483647*3.6}
  return s
 }
 return {s,input,step}
}

```
