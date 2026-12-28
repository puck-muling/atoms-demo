// 输入框和制作中的代码使用同一束光。起点取两只手逐帧投影后的掌心。
export function makeCurrent() {
  const layer=document.createElement('canvas');
  layer.id='current';layer.setAttribute('aria-hidden','true');
  const ctx=layer.getContext('2d');
  let active=false;
  function clear(){
    if(!active)return;
    ctx.clearRect(0,0,innerWidth,innerHeight);active=false;
  }
  function glow(x,y,r,alpha){
    const g=ctx.createRadialGradient(x,y,0,x,y,r);
    g.addColorStop(0,'#fffce9');g.addColorStop(.15,'#ffda90a0');
    g.addColorStop(.45,'#ffb86b43');g.addColorStop(1,'#ff9b5000');
    ctx.globalAlpha=alpha;ctx.fillStyle=g;ctx.fillRect(x-r,y-r,2*r,2*r);
  }
  function draw(hands,[x,y],time,code) {
    if(!layer.isConnected)document.body.append(layer);
    const dpr=Math.min(2,devicePixelRatio || 1), w=innerWidth,h=innerHeight;
    if(layer.width!==Math.round(w*dpr)||layer.height!==Math.round(h*dpr)){
      layer.width=Math.round(w*dpr);layer.height=Math.round(h*dpr);ctx.scale(dpr,dpr);
    }
    clear();active=true;
    const mobile=w<=980;
    const speed=code?1.26:.83;
    const phase=code?(time%3.3)/speed:time/speed;
    const opacity=Math.min(1,time*9,code?1:Math.max(0,(1.18-time)*5));
    ctx.lineCap='round';ctx.globalCompositeOperation='lighter';
    const burst=Math.exp(-Math.pow((phase-1)*6,2));
    hands.forEach(([a,b],i)=>{
      const side=i?1:-1;
      const u=Math.min(1,Math.max(0,phase-.035*i));
      const head=1-(1-u)**1.4,tail=Math.max(0,Math.min(1,(phase-.94)/.58));
      if(tail>=head)return;
      glow(a,b,mobile?46:84,.57*Math.sin(Math.PI*Math.min(1,phase/1.52)));
      const len=Math.hypot(x-a,y-b);
      const spread=Math.min(len*.32,mobile?57:126);
      for(let j=-1;j<=1;j++){
        const bend=side*spread+(j*spread*.14);
        const vertical=code||mobile;
        const cx=vertical?a+bend:a+(x-a)*.21;
        const cy=vertical?b+(y-b)*.32:b+bend;
        const dx=vertical?x+bend*.43:x+(a-x)*.34;
        const dy=vertical?y+(b-y)*.2:y-bend*.75;
        const at=(t)=>{
          if(mobile&&!code){
            // 两弧沿标题右侧的留白下落，在文字末尾相接。
            const edge=Math.min(w-8,Math.max(w*(i?.936:.824),x+12)+j*4);
            const r=t*Math.PI,turn=(b+y)*.5;
            return [t<.5?a+(edge-a)*Math.sin(r):x+(edge-x)*Math.sin(r),
                    turn-(y-b)*.5*Math.cos(r)];
          }

          const q=1-t;
          return [a*q*q*q+3*cx*t*q*q+3*dx*t*t*q+x*t*t*t,
                  b*q*q*q+3*cy*t*q*q+3*dy*t*t*q+y*t*t*t];
        };
        const path=new Path2D();path.moveTo(...at(tail));
        for(let k=1;k<=72;k++)path.lineTo(...at(tail+(head-tail)*k/72));
        const tip=at(head);
        const g=ctx.createLinearGradient(...at(tail),...tip);
        g.addColorStop(0,'#ffad6500');g.addColorStop(.35,'#ffba7699');
        g.addColorStop(.83,'#ffda96c9');g.addColorStop(1,'#fffbda');
        ctx.strokeStyle=g;
        const strength=opacity*(j===0?1:.38)*Math.min(1,(head-tail)*6);
        for(const [line,alpha] of (j===0?[[17,.055],[7,.15],[2.6,.27],[1.1,.98]]:[[.8,.9]])){
          ctx.globalAlpha=strength*alpha;ctx.lineWidth=line*(mobile?.86:1);ctx.stroke(path);
        }
        if(j===0)glow(...tip,mobile?22:31,strength*.78);
      }
    });
    const blink=code?.73+.27*Math.cos(time*5.5):1;
    glow(x,y,18+burst*20,opacity*(.34+.65*burst));
    ctx.globalAlpha=opacity*Math.min(1,blink+burst);
    ctx.fillStyle='#fff3bb';
    const height=code?(mobile?14:22):(mobile?20:23);
    ctx.fillRect(x-1.25,y-height*.5,2.5,height);
  }
  return {draw,clear,dispose:()=>layer.remove()};
}
