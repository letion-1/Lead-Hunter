"use client";
import { useState } from "react";
import "./ai-search-planner.css";

type Provider = "osm" | "keyword";
type Plan = { industry:string; provider:Provider; providerReady:boolean; intent:string; category:string|null;
  niche:string|null; source:"ai"|"rules_fallback"; searchPhrases:string[]; reason:string; warning:string|null; };
export default function AiSearchPlanner({industry,city,country,onUse}: {
  industry:string;city:string;country:string;onUse:(industry:string,provider:Provider)=>void;
}) {
  const [plan,setPlan]=useState<Plan|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  async function planSearch() {
    setLoading(true); setError(""); setPlan(null);
    try {
      const response=await fetch("/api/discovery/plan",{
        method:"POST",headers:{"Content-Type":"application/json","X-Intrigue-Local":"1"},
        body:JSON.stringify({industry,city,country}),
      });
      const result=await response.json();
      if(!response.ok) throw new Error(result.error||"Planner unavailable");
      setPlan(result.plan as Plan);
    } catch(e) {setError(e instanceof Error?e.message:"Planning failed");}
    finally{setLoading(false);}
  }
  return <section className="intrigue-plan-box" aria-label="AI Search Router">
    <div className="intrigue-plan-header">
      <div><strong>AI Search Router</strong><p>Interpret any business niche before choosing a provider. Planning does not launch discovery.</p></div>
      <button type="button" onClick={planSearch} disabled={loading}>{loading?"Analyzing…":"Plan search with AI"}</button>
    </div>
    {error&&<p className="intrigue-plan-error" role="alert">{error}</p>}
    {plan&&<div className="intrigue-plan-result">
      <div><span className="intrigue-plan-tag">{plan.source==="ai"?"AI interpreted":"Rules fallback (AI unavailable)"}</span><span className="intrigue-plan-tag">{plan.provider==="osm"?"OpenStreetMap broad category":"Licensed keyword discovery"}</span></div>
      <p><b>Why:</b> {plan.reason}</p>
      {plan.searchPhrases.length>0&&<p><b>Suggested searches:</b> {plan.searchPhrases.join(" · ")}</p>}
      {plan.warning&&<p className="intrigue-plan-warning">{plan.warning}</p>}
      <button type="button" disabled={!plan.providerReady} onClick={()=>onUse(industry,plan.provider)}>
        {plan.providerReady?"Use this provider for my search":"Keyword provider not configured"}
      </button>
      <small>Review the selection and press Start discovery separately. No email is sent.</small>
    </div>}
  </section>;
}
