import json,sys,subprocess,html,shutil
from pathlib import Path
out=Path(sys.argv[1]);site=out/'site';src=Path(__file__).parent
plans=json.loads((out/'plans.json').read_text())
cards=''
for i,p in enumerate(plans,1):
 k=p['id'];d=site/k;d.mkdir(exist_ok=True)
 def run(*args):subprocess.run(['ffmpeg','-loglevel','error','-y',*map(str,args)],check=True)
 run('-framerate',20,'-start_number',1,'-i',out/'work'/(k+'%03d.png'),'-frames:v',49,'-c:v','libx264','-pix_fmt','yuv420p','-crf',16,'-g',5,'-bf',0,'-movflags','+faststart',d/'film.mp4')
 run('-i',out/'work'/(k+'012.png'),'-quality',91,d/'cover.webp')
 brand=html.escape(p['brand']);industry=p['industry'];mode=p['mode']
 cards+=f'<a href="{k}/index.html"><img src="{k}/cover.webp" alt="{industry}"><small>0{i} / {industry}</small><strong>{brand} ↗</strong></a>'
 page=(src/'show.html').read_text()
 for key,value in dict(brand=brand,industry=industry,mode=mode,id=k,chapters=html.escape(json.dumps(p['chapters'])),brief=html.escape(p['brief'])).items():page=page.replace('@'+key,value)
 (d/'index.html').write_text(page)
dragon='<a href="dragon/index.html">Tideborn ↗</a>' if (site/'dragon/index.html').exists() else ''
(site/'index.html').write_text((src/'gallery.html').read_text().replace('@cards',cards).replace('@dragon',dragon))
