#!/usr/bin/env node
/* Optional licensed Brave keyword adapter. Read-only candidate discovery; never sends outreach. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const options = Object.create(null);
for (let i=2;i<process.argv.length;i+=2) options[process.argv[i]] = process.argv[i+1] || "";
function fail(reason) { console.error(reason); process.exitCode=2; }
const required = ["--industry","--city","--country","--output"];
if (required.some(key=>!options[key])) { fail("Missing required arguments"); }
else if (!process.env.BRAVE_SEARCH_API_KEY || process.env.BRAVE_STORAGE_RIGHTS_CONFIRMED !== "1") {
  fail("Licensed keyword search disabled. Requires BRAVE_SEARCH_API_KEY and explicitly confirmed data-storage rights.");
} else {
  (async () => {
    const destination = path.resolve(options["--output"]);
    const root = path.resolve(process.cwd());
    const leadData = path.join(root,"lead_data","discovery_jobs")+path.sep;
    if (!destination.startsWith(leadData) || path.basename(destination)!=="raw.csv") throw Error("Invalid output location");
    const industry=options["--industry"].slice(0,70), city=options["--city"].slice(0,70), country=options["--country"].slice(0,70);
    const q=`${industry} ${city} ${country} official company website`;
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q",q);
    url.searchParams.set("count",String(Math.min(20,Number(options["--target"])||10)));
    const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),20000);
    let response;
    try { response=await fetch(url,{headers:{Accept:"application/json","X-Subscription-Token":process.env.BRAVE_SEARCH_API_KEY},signal:controller.signal}); }
    finally {clearTimeout(timer);}
    if (!response.ok) throw Error(`Licensed keyword provider HTTP ${response.status}`);
    const json=await response.json(); const results=Array.isArray(json?.web?.results)?json.web.results:[];
    const blocked=/(^|\.)(google|bing|yahoo|duckduckgo|facebook|instagram|linkedin|youtube|wikipedia|reddit|tripadvisor|yelp|yellowpages|indeed|glassdoor|pinterest|tiktok|amazon|expedia|booking|trustpilot)\./i;
    const rows=[], seen=new Set();
    for (const result of results) {
      if (rows.length >= Math.min(30,Number(options["--target"])||10)) break;
      if(typeof result?.url!=="string"||typeof result?.title!=="string") continue;
      let landing;
      try { landing=new URL(result.url); }catch{ continue; }
      if(landing.protocol!=="https:" && landing.protocol!=="http:") continue;
      const host=landing.hostname.toLowerCase().replace(/^www\./,"");
      if(blocked.test(host)||host.includes("localhost")||seen.has(host))continue;
      const text=((result.title||"")+" "+(result.description||"")+" "+landing.pathname).toLowerCase();
      const meaningful = industry.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(v=>v.length>3&&!/^(luxury|premium|exclusive|company|business|agency|the|and)$/.test(v));
      if(meaningful.length && !meaningful.some(word=>text.includes(word))) continue;
      seen.add(host);
      const title=result.title.split(/\s+[|–—]\s+/)[0].replace(/<[^>]*>/g,"").trim().slice(0,140);
      if(!title)continue;
      const id="keyword:"+crypto.createHash("sha256").update(host).digest("hex").slice(0,22);
      rows.push({title,category:industry,address:`${city}, ${country}`,website:`${landing.protocol}//${landing.host}/`,phone:"",review_rating:"",review_count:"",link:result.url,cid:id,data_source:"brave_keyword_licensed",source_url:result.url});
    }
    const fields=["title","category","address","website","phone","review_rating","review_count","link","cid","data_source","source_url"];
    const cell=v=>'"'+String(v||"").replace(/"/g,'""')+'"';
    const csv=[fields.map(cell).join(","),...rows.map(row=>fields.map(k=>cell(row[k])).join(","))].join("\r\n")+"\r\n";
    fs.writeFileSync(destination,csv,"utf8");
    console.log(`Licensed keyword search candidates saved: ${rows.length}. All require human website/niche review. No outreach.`);
  })().catch(error=>fail(error instanceof Error?error.message:String(error)));
}
