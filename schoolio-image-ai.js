"use strict";
const crypto = require("node:crypto");

// Render only validated drawing primitives, never model-supplied XML or code.
const esc = v => String(v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[c]));
const color = (v, fallback="none") => typeof v === "string" && /^(?:#[0-9a-f]{3}|#[0-9a-f]{6}|none|transparent)$/i.test(v) ? v : fallback;
const num = (v, fallback=0, min=-2048, max=2048) => typeof v === "number" && Number.isFinite(v) ? Math.max(min,Math.min(max,v)) : fallback;
function renderDrawing(d) {
  if(!d || !Array.isArray(d.shapes) || !d.shapes.length || d.shapes.length>180) throw new Error("The AI did not return a usable drawing. Try a simpler description.");
  const w=num(d.width,800,320,1200), h=num(d.height,600,240,1200);
  let body=`<rect width="${w}" height="${h}" fill="${color(d.background,"#ffffff")}"/>`;
  let count=0;
  for(const s of d.shapes){
    if(!s || typeof s!=="object") continue;
    const n=(k,f=0,a=-2048,b=2048)=>num(s[k],f,a,b);
    const style=`fill="${color(s.fill)}" stroke="${color(s.stroke)}" stroke-width="${n("strokeWidth",2,0,30)}" stroke-linecap="round" stroke-linejoin="round" opacity="${n("opacity",1,0,1)}"`;
    let tag="";
    switch(s.type){
      case "rect":tag=`<rect x="${n("x")}" y="${n("y")}" width="${n("width",100,0,2400)}" height="${n("height",50,0,2400)}" rx="${n("radius",0,0,100)}" ${style}/>`;break;
      case "circle":tag=`<circle cx="${n("cx")}" cy="${n("cy")}" r="${n("r",30,0,1200)}" ${style}/>`;break;
      case "ellipse":tag=`<ellipse cx="${n("cx")}" cy="${n("cy")}" rx="${n("rx",30,0,1200)}" ry="${n("ry",20,0,1200)}" ${style}/>`;break;
      case "line":tag=`<line x1="${n("x1")}" y1="${n("y1")}" x2="${n("x2")}" y2="${n("y2")}" ${style}/>`;break;
      case "polygon":case "polyline":{
        if(!Array.isArray(s.points)||s.points.length<2||s.points.length>200||!s.points.every(p=>Array.isArray(p)&&p.length===2&&p.every(v=>typeof v==="number"&&Number.isFinite(v))))break;
        const pts=s.points.map(p=>p.map(v=>num(v)).join(",")).join(" ");tag=`<${s.type} points="${pts}" ${style}/>`;break;
      }
      case "path":{
        // Only SVG path commands and numbers are permitted; no markup or references.
        if(typeof s.d!=="string"||s.d.length>1600||!/^\s*[Mm][MmZzLlHhVvCcSsQqTtAa0-9eE+.,\s-]+$/.test(s.d))break;
        tag=`<path d="${esc(s.d)}" ${style}/>`;break;
      }
      case "text":{
        const anchor=["start","middle","end"].includes(s.anchor)?s.anchor:"start";
        const weight=s.bold===true?"700":"400";
        tag=`<text x="${n("x")}" y="${n("y")}" fill="${color(s.fill,"#172033")}" font-family="Arial,sans-serif" font-size="${n("fontSize",18,8,90)}" font-weight="${weight}" text-anchor="${anchor}">${esc(String(s.text||"").slice(0,220))}</text>`;break;
      }
    }
    if(tag){body+=tag;count++;}
  }
  if(!count)throw new Error("No valid drawing elements were returned. Try again.");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><title>${esc(String(d.title||"Schoolio illustration").slice(0,160))}</title>${body}</svg>`;
}
const instructions = `You are a visual illustration designer. Produce ONLY a JSON object representing a polished, readable vector drawing for the user's request. Never return SVG, HTML, scripts, URLs or code. Use a simple but visually detailed composition, contrasting colors, appropriate labels, and enough whitespace. For charts use accurate provided data, not invented data. For educational diagrams label key parts and be accurate. Do not make explicit sexual, abusive, or dangerous instructional imagery. If a request is inappropriate, return {"refusal":"I can't create that image."}. Otherwise use this format: {"title":"Short title","caption":"One brief description","width":800,"height":600,"background":"#ffffff","shapes":[{"type":"rect","x":40,"y":40,"width":200,"height":120,"radius":12,"fill":"#e8eefc","stroke":"#223355","strokeWidth":2},{"type":"text","x":140,"y":95,"text":"Example","fontSize":20,"anchor":"middle","bold":true,"fill":"#172033"}]}. Allowed shape types and fields: rect(x,y,width,height,radius), circle(cx,cy,r), ellipse(cx,cy,rx,ry), line(x1,y1,x2,y2), polygon/polyline(points:[[x,y],...]), path(d using standard SVG path commands only), text(x,y,text,fontSize,anchor,start/middle/end,bold). Shapes can have fill, stroke, strokeWidth, opacity. All colors must be hex or none. Draw in layering order; no more than 120 shapes. Draw the requested subject rather than describing it with text alone. Keep all elements within the canvas. No external references.`;
module.exports=function installSchoolioImageAI(app){
  const key=String(process.env.GROQ_API_KEY||"").trim();
  const code=String(process.env.SCHOOLIO_IMAGE_ACCESS_CODE||"");
  const model=String(process.env.SCHOOLIO_DRAWING_MODEL||"openai/gpt-oss-20b").trim();
  const expected=crypto.createHash("sha256").update(code).digest();
  const limit=Math.max(1,Math.min(60,Number(process.env.SCHOOLIO_IMAGE_HOURLY_LIMIT)||12));
  let active=false, attempts=[];
  const configured=Boolean(key&&code.length>=16);
  app.get("/api/ai/image/status",(req,res)=>res.json({configured,model,provider:"Groq",format:"svg",capability:"vector illustrations and diagrams"}));
  app.post("/api/ai/image",async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    if(!configured)return res.status(503).json({error:"Set GROQ_API_KEY and SCHOOLIO_IMAGE_ACCESS_CODE (at least 16 characters) on Render."});
    const supplied=crypto.createHash("sha256").update(String(req.body?.accessCode||"")).digest();
    if(!crypto.timingSafeEqual(expected,supplied))return res.status(401).json({error:"Incorrect image-service access code."});
    const prompt=typeof req.body?.prompt==="string"?req.body.prompt.trim():"";
    if(!prompt||prompt.length>4000)return res.status(400).json({error:"Enter a drawing description of 1–4,000 characters."});
    attempts=attempts.filter(t=>Date.now()-t<3600000);
    if(active||attempts.length>=limit)return res.status(429).json({error:"Drawing service is busy or has reached its hourly limit."});
    active=true;attempts.push(Date.now());
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),100000);
    try{
      const upstream=await fetch("https://api.groq.com/openai/v1/chat/completions",{method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify({model,messages:[{role:"system",content:instructions},{role:"user",content:prompt}],response_format:{type:"json_object"},max_completion_tokens:12000,temperature:0.4,stream:false}),signal:controller.signal});
      let data={};try{data=await upstream.json();}catch{}
      if(!upstream.ok)return res.status(upstream.status).json({error:typeof data.error?.message==="string"?data.error.message.slice(0,350):"Groq returned HTTP "+upstream.status});
      const content=data.choices?.[0]?.message?.content;
      if(typeof content!=="string"||content.length>250000)throw new Error("Groq did not return a usable drawing.");
      const drawing=JSON.parse(content);
      if(drawing.refusal)return res.status(400).json({error:String(drawing.refusal).slice(0,220)});
      const svg=renderDrawing(drawing);
      return res.json({answer:typeof drawing.caption==="string"?drawing.caption.slice(0,500):"Here is your vector illustration.",image:"data:image/svg+xml;base64,"+Buffer.from(svg,"utf8").toString("base64"),format:"svg",model});
    }catch(e){return res.status(e.name==="AbortError"?504:502).json({error:e.name==="AbortError"?"Drawing generation timed out.":"Could not create the drawing. Try a simpler prompt or check the Groq logs."});}
    finally{clearTimeout(timeout);active=false;}
  });
};
