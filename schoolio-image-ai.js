"use strict";
const crypto = require("node:crypto");
// Mount after existing JSON/CORS middleware, before app.listen or catch-all routes.
module.exports = function installSchoolioImageAI(app) {
  const key=String(process.env.OPENAI_API_KEY||"").trim();
  const code=String(process.env.SCHOOLIO_IMAGE_ACCESS_CODE||"");
  const model=String(process.env.SCHOOLIO_IMAGE_MODEL||"gpt-image-2.5-flare");
  const maxPerHour=Math.max(1,Math.min(30,Number(process.env.SCHOOLIO_IMAGE_HOURLY_LIMIT)||6));
  const expected=crypto.createHash("sha256").update(code).digest();
  let active=false, attempts=[];
  app.get("/api/ai/image/status",(req,res)=>res.json({configured:Boolean(key&&code.length>=16),model}));
  app.post("/api/ai/image",async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    if(!key||code.length<16)return res.status(503).json({error:"Image generation is not configured. Set OPENAI_API_KEY and SCHOOLIO_IMAGE_ACCESS_CODE (at least 16 characters) on Render."});
    const supplied=crypto.createHash("sha256").update(String(req.body?.accessCode||"")).digest();
    if(!crypto.timingSafeEqual(expected,supplied))return res.status(401).json({error:"Incorrect image-service access code."});
    const prompt=typeof req.body?.prompt==="string"?req.body.prompt.trim():"";
    if(!prompt||prompt.length>4000)return res.status(400).json({error:"Enter an image description of 1–4,000 characters."});
    attempts=attempts.filter(t=>Date.now()-t<3600000);
    if(active||attempts.length>=maxPerHour)return res.status(429).json({error:"Image service is busy or has reached its hourly limit. Try again later."});
    active=true;attempts.push(Date.now());
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),150000);
    try{
      const upstream=await fetch("https://api.openai.com/v1/images/generations",{method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify({model,prompt,size:"1024x1024",quality:"medium",n:1,output_format:"png"}),signal:controller.signal});
      let data={};try{data=await upstream.json();}catch{}
      if(!upstream.ok){const message=typeof data.error?.message==="string"?data.error.message.slice(0,350):"Image provider returned HTTP "+upstream.status;return res.status(upstream.status>=400&&upstream.status<=599?upstream.status:502).json({error:message});}
      const b64=data.data?.[0]?.b64_json;
      if(typeof b64!=="string"||b64.length>19000000||!/^[A-Za-z0-9+/=]+$/.test(b64))return res.status(502).json({error:"Image provider did not return a valid PNG."});
      return res.json({answer:"Here is your image.",image:"data:image/png;base64,"+b64,model});
    }catch(e){return res.status(e.name==="AbortError"?504:502).json({error:e.name==="AbortError"?"Image generation timed out.":"Could not reach the image provider."});}
    finally{clearTimeout(timeout);active=false;}
  });
};
