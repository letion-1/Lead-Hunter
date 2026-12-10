import { connection } from "next/server";
import { Suspense } from "react";
import { existsSync } from "node:fs";
import path from "node:path";
import { listProspects, workspaceDir } from "./lib/db";
import Dashboard, { type Lead } from "./lead-dashboard";
import { requirePageTenant } from "./lib/page-auth";

export default function Home() {
  return <Suspense fallback={<div className="shell-loading"><div className="loading-pulse"/><p>Loading prospect database…</p></div>}><HomeContent /></Suspense>;
}

async function HomeContent() {
  await connection();
  await requirePageTenant();
  let leads: Lead[] = [];
  let error = "";
  try {
    leads = (await listProspects()) as Lead[];
    if (!leads.length && existsSync(path.join(workspaceDir(), "intrigue_review_queue.csv"))) {
      error = "The database is empty but legacy lead files exist. From the repo root run: .venv\\Scripts\\python lead_db_migrate.py";
    }
  } catch (err) {
    console.error("Could not load prospects:", err);
    error = err instanceof Error ? err.message : "Unable to load leads";
  }
  return <Dashboard leads={leads} error={error} />;
}
