// Runs in the page. KEY (the review id) is added by record.mjs. See README.md in this folder.
const $=s=>document.querySelector(s),cl=(x,a=0,b=1)=>Math.min(b,Math.max(a,x))
const io=x=>{x=cl(x);return x<.5?8*x**4:1-(-2*x+2)**4/2}, out=x=>1-(1-cl(x))**4
const p=(t,a,d)=>cl((t-a)/d), lerp=(a,b,k)=>a+(b-a)*k
const app=$('#app'), D=()=>app.contentDocument, W=()=>app.contentWindow
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const q=(s,txt)=>[...D().querySelectorAll(s)].find(e=>!txt||e.textContent.includes(txt))
const R=(e,pad=0)=>{const r=e.getBoundingClientRect();return{x:r.x-pad,y:r.y-pad,w:r.width+2*pad,h:r.height+2*pad}}
// ---------- timeline ----------
const T={app:4.9, side:6.9, boring:8.9, why:10.9, hov:15.6, ask:18.4, flow:23.0, end:31.4}
window.DUR=35.2
window.GIF=[T.app+.9,T.end] // the GIF shows only the app: no intro, no end card
const cams=[], curs=[], spots=[], clicks=[]
const caps=[
 [T.side+.1,T.boring-.15,'Important code first.','Auth, money, data, public APIs.'],
 [T.boring-.1,T.why-.2,'Boring code: one line.','Tests and types, summed up.'],
 [T.why+.1,T.hov-.2,'Why did this file change?','The commit message never said.'],
 [T.hov+.1,T.ask-.1,'Hover any name.','One word. One plain sentence.'],
 [T.ask+.1,T.flow-.2,'Ask about it.','Answers are saved as review notes.'],
 [T.flow+.2,T.flow+3.5,'Trace what really runs.','',1],
 [T.flow+3.7,T.end+.2,'Every step checked.','Click one to jump to the code.',1],
]
// camera: target rect in app px -> {x,y,s}; s=1.3333 is full-bleed
const FULL={x:720,y:405,s:4/3}
function look(r,s,dy=0){const hw=960/s,hh=540/s;return{x:cl(r.x+r.w/2,hw,1440-hw),y:cl(r.y+r.h/2+dy,hh,810-hh),s}}
const cam=(t,d,to)=>cams.push({t,d,to}), cur=(t,d,x,y)=>curs.push({t,d,x,y})
const spot=(a,b,r)=>spots.push({a,b,r})
const mid=r=>[r.x+r.w/2,r.y+r.h/2]
function move(x,y){const e=D().elementFromPoint(x,y);e?.dispatchEvent(new (W().MouseEvent)('mousemove',{bubbles:true,clientX:x,clientY:y,view:W()}));
 e?.dispatchEvent(new (W().MouseEvent)('mouseover',{bubbles:true,clientX:x,clientY:y}))}
const sym=(name,n=0)=>[...D().querySelectorAll('.cm-symbol')].filter(e=>e.textContent===name)[n]
function type(el,s){Object.getOwnPropertyDescriptor(el.tagName==='INPUT'?W().HTMLInputElement.prototype:W().HTMLTextAreaElement.prototype,'value').set.call(el,s);el.dispatchEvent(new (W().Event)('input',{bubbles:true}))}
const acts=[]; const at=(t,f)=>acts.push({t,f})
function typing(t,d,get,text){const n=text.length;for(let i=1;i<=n;i++)at(t+d*i/n,()=>type(get(),text.slice(0,i)))}

cam(0,.01,{x:720,y:405,s:1.1})
cam(T.app+.9,1.1,FULL)
at(T.side-.1,()=>{const r=R(q('.file-list-section'),4);cam(T.side,1,look(r,2.5,20));spot(T.side+.7,T.boring-.1,r);cur(T.side,.9,210,170)})
at(T.boring-.1,()=>{const r=R([...D().querySelectorAll('.file-list-section')][1],4);cam(T.boring,.7,look(r,2.5,-20));spot(T.boring+.5,T.why-.2,r);cur(T.boring,.6,235,r.y+20)})
at(T.why-.2,()=>{const b=R(q('.file-header-why'));cam(T.why-.1,.9,look(b,2,0));cur(T.why-.1,.9,...mid(b));clicks.push(T.why+.95)})
at(T.why+1,()=>q('.file-header-why').click())
at(T.why+1.15,()=>{const r=R(q('.why-modal-path').closest('dialog,[role=dialog],.base-modal')||q('.why-modal'));cam(T.why+1.2,.9,look(r,2.2,48));cur(T.why+1.2,.8,r.x+r.w-60,r.y+r.h+25)})
at(T.hov-.25,()=>{const x=q('[role=dialog] button,dialog button,.base-modal button');x.click()})
at(T.hov-.1,()=>{const r=R(sym('requireSession'));cam(T.hov-.1,.9,look({x:r.x+60,y:r.y,w:r.w,h:90},2.5,20));cur(T.hov-.1,.75,r.x+r.w*.6,r.y+r.h*.65)})
at(T.hov+.7,()=>{const r=R(sym('requireSession'));move(r.x+r.w*.6,r.y+r.h*.5)})
at(T.ask-.55,()=>{const b=R(q('.symbol-hover-card-ask'));cur(T.ask-.55,.45,...mid(b));clicks.push(T.ask-.05)})
at(T.ask,()=>q('.symbol-hover-card-ask').click())
at(T.ask+.1,()=>{const v=D().querySelector('.cm-content');v.dispatchEvent(new (W().MouseEvent)('mousemove',{bubbles:true,clientX:400,clientY:760}));D().querySelector('.cm-editor').dispatchEvent(new (W().MouseEvent)('mouseleave',{clientX:5,clientY:5}));v.dispatchEvent(new (W().MouseEvent)('mouseleave',{clientX:5,clientY:5}))})
at(T.ask+.35,()=>{const r=R(q('.ask-panel'));cam(T.ask+.3,.8,look({...r,y:810,h:0},2.25));cam(T.ask+1.75,.9,look({...r,y:r.y,h:0},2.25,235));const i=R(q('.ask-panel textarea'));cur(T.ask+.3,.8,i.x+150,i.y+30)})
typing(T.ask+.6,.9,()=>q('.ask-panel textarea'),'Is this change risky? Two sentences.')
at(T.ask+1.65,()=>{const b=q('.ask-panel button[type=submit]')||q('.ask-panel button','Ask');b.click()})
at(T.flow-.05,()=>{const b=R(q('.review-view-tabs button','Flow'));cam(T.flow-.05,1.1,look({x:0,y:70,w:280,h:200},2.5,0));cur(T.flow-.05,1,...mid(b));clicks.push(T.flow+1)})
at(T.flow+1.05,()=>q('.review-view-tabs button','Flow').click())
at(T.flow+1.2,()=>{const i=R(q('.flow-panel-input'));cur(T.flow+1.15,.3,i.x+i.w-12,i.y+i.h-4)})
typing(T.flow+1.4,1.1,()=>q('.flow-panel-input'),'What runs when checkout is submitted?')
at(T.flow+2.6,()=>{const b=R(q('.flow-panel-form button'));cur(T.flow+2.5,.3,...mid(b));clicks.push(T.flow+2.85)})
at(T.flow+2.9,()=>q('.flow-panel-form button').click())
at(T.flow+3.6,()=>{cam(T.flow+3.7,1.2,look({x:0,y:100,w:560,h:640},1.65,30))})
at(T.flow+5.5,()=>{const s=q('.flow-panel-step-button','chargeCard in');window.stepEl=s;const r=R(s);cur(T.flow+5.4,.6,...mid(r));clicks.push(T.flow+6.1)})
at(T.flow+6.15,()=>{window.stepEl.click();cam(T.flow+6.2,1.2,FULL)})
at(T.flow+6.9,()=>{const r=R(q('.review-view-main'));spot(T.flow+7,T.end+.2,{x:r.x+2,y:r.y+2,w:r.w-4,h:r.h-4})})

// ---------- intro wall ----------
const hot=/expiresAt = Math|createStripeCharge\(\{|await sleep|retryOn.includes|keep long checkouts|idempotencyKey =|shouldRetry\(err, attempt|headers\['Idem/
async function init(){
 await document.fonts.load('700 20px Mono');await document.fonts.load('400 20px Next')
 const L=(await (await fetch('/s/diff.txt')).text()).split('\n').filter(l=>!/^(index|---|\+\+\+)/.test(l))
 for(let c=0;c<3;c++){for(const id of['wall','xr']){const col=document.createElement('div');col.className='col';col.style.left=c*640+15+'px'
  for(let i=0;i<150;i++){const l=L[(i+c*61)%L.length],e=document.createElement('div');const k=l[0]=='+'?'a':l[0]=='-'?'d':'c'
   if(id=='wall'||hot.test(l)){e.textContent=l;e.className=id=='xr'?'hot':k}else{e.className='bar';e.innerHTML=`<i style="width:${Math.min(560,l.length*9)}px"></i>`}col.append(e)}
  $('#'+id).append(col)}}
 app.src='/review/'+KEY;await new Promise(r=>app.onload=r)
 for(let i=0;i<100&&!D().querySelector('.cm-symbol');i++)await wait(100)
 const st=D().createElement('style');st.textContent='*{scrollbar-width:none!important;caret-color:transparent!important}';D().head.append(st)
 for(const e of D().querySelectorAll('.flow-panel-step'))e.remove()
 await wait(500)
}
function head(a,b,t,h1,h2,d2=.45){const k=$('#head');const on=t>=a&&t<b;if(!on)return false
 k.style.display='';[h1,h2].forEach((s,i)=>{const e=k.children[i].firstChild;e.textContent=s;const inn=out(p(t,a+i*d2,.45)),o=io(p(t,b-.3,.3));e.style.transform=`translateY(${(1-inn)*102-o*102}%)`});return true}
let ai=0;acts.sort((a,b)=>a.t-b.t)
window.seek=async t=>{
 while(ai<acts.length&&acts[ai].t<=t){const a=acts[ai++];try{a.f()}catch(e){console.error('ACT',a.t,String(e))}}
 // wall
 const wall=t<T.app+.5, sc=-(1-Math.pow(1-cl(t/4.2),2.2))*2500
 $('#wall').style.display=$('#xr').style.display=wall?'':'none'
 const bx=lerp(-30,1950,io(p(t,2.85,1.35)))
 $('#beam').style.display=t>2.8&&t<4.25?'':'none';$('#beam').style.left=bx-5+'px'
 $('#xr').style.clipPath=`inset(0 ${1920-cl(bx,0,1920)}px 0 0)`
 ;[...document.querySelectorAll('.col')].forEach((c,i)=>c.style.transform=`translateY(${sc*(1-(i%3)*.16)}px)`)
 const up=io(p(t,T.app-.25,.75));$('#wall').style.transform=$('#xr').style.transform=`translateY(${-up*1080}px)`
 $('#head').style.display='none'
 head(.0,2.75,t+.35,'AI wrote 600 lines.','You can’t read them all.',.75)||head(3.35,T.app,t,'X-ray the pull request.','See what matters.',.4)
 // camera
 cams.sort((a,b)=>a.t-b.t);let c={...cams[0].to}
 for(const k of cams){if(t<k.t)break;const e=io((t-k.t)/k.d);c={x:lerp(c.x,k.to.x,e),y:lerp(c.y,k.to.y,e),s:Math.exp(lerp(Math.log(c.s),Math.log(k.to.s),e))}}
 const en=out(p(t,T.app-.2,1.1)), tilt=(1-en)*34, rise=(1-en)*900
 $('#world').style.display=t>T.app-.3?'':'none'
 $('#world').style.transform='' ;const tx=960-c.x*c.s,ty=540-c.y*c.s+rise
 $('#cam').style.transform=tilt>.01?`translate(${tx}px,${ty}px) rotateX(${tilt}deg) scale(${c.s})`:`translate(${tx}px,${ty}px) scale(${c.s})`
 // cursor
 let m={x:900,y:620};for(const k of curs){if(t<k.t)break;const e=io((t-k.t)/k.d);m={x:lerp(m.x,k.x,e),y:lerp(m.y,k.y,e)}}
 const cx=tx+m.x*c.s,cy=ty+m.y*c.s;let press=1,ring=0
 for(const k of clicks){const d=t-k;if(d>-.1&&d<.12)press=.8;if(d>=0&&d<.45)ring=d/.45}
 const vis=t>T.app+.9&&t<T.end+.3;$('#cur').style.display=vis?'':'none'
 $('#cur').style.transform=`translate(${cx-8}px,${cy-4}px) scale(${1.35*press})`
 $('#ring').style.display=vis&&ring?'':'none';$('#ring').style.transform=`translate(${cx}px,${cy}px) scale(${.3+out(ring)*1.1})`;$('#ring').style.opacity=1-ring
 // spotlight
 const s=spots.find(s=>t>=s.a&&t<s.b);const sp=$('#spot');sp.style.display=s?'':'none'
 if(s){const o=Math.min(p(t,s.a,.3),p(s.b,t,.25));const g=(1-out(p(t,s.a,.4)))*30;Object.assign(sp.style,{left:s.r.x-g+'px',top:s.r.y-g+'px',width:s.r.w+2*g+'px',height:s.r.h+2*g+'px',opacity:o})}
 // captions
 const cp=caps.find(k=>t>=k[0]&&t<k[1]);$('#cap').style.display=cp?'':'none'
 if(cp){const k=$('#cap');k.style.left=cp[4]?'auto':'64px';k.style.right=cp[4]?'64px':'auto'}
 if(cp)[0,1].forEach(i=>{const l=$('#cap').children[i],e=l.firstChild;l.style.display=cp[2+i]?'':'none';e.textContent=cp[2+i];const inn=out(p(t,cp[0]+.25+i*.2,.5)),o=io(p(t,cp[1]-.3,.3));e.style.transform=`translateY(${(1-inn)*102+o*102}%)`})
 // flow steps cascade
 const tf=T.flow+3.3;[...D().querySelectorAll('.flow-panel-step')].forEach((e,i)=>{const k=out(p(t,tf+i*.13,.35));e.style.opacity=k;e.style.transform=k<1?`translateX(${(1-k)*-30}px)`:''})
 // end
 const E=$('#end'),e=io(p(t,T.end,.6));E.style.display=t>=T.end?'':'none';E.style.clipPath=`inset(0 0 0 ${(1-e)*100}%)`
 const r=(s,a)=>E.querySelector(s).style.transform=`translateY(${(1-out(p(t,a,.5)))*110}%)`
 r('.nm>div',T.end+.45);r('.tg>div',T.end+.65);E.querySelector('.logo').style.transform=`scale(${out(p(t,T.end+.4,.4))})`
 const cmd='npx skills add miladd3/pr-xray',n=Math.floor(p(t,T.end+1,.8)*cmd.length);E.querySelector('.cmd').textContent='$ '+cmd.slice(0,n)+(n<cmd.length?'█':'')
 E.querySelector('.cmd').style.opacity=t>T.end+.85?1:0;E.querySelector('.ft').style.opacity=t>T.end+1.9?1:0
 await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
}
