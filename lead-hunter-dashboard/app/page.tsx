import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { readReviewStore, reviewKey } from "./review-store";
import { connection } from "next/server";
import { Suspense } from "react";
import Dashboard, { type Lead } from "./lead-dashboard";



export default function Home() {
  return <Suspense fallback={<div className="shell-loading"><div className="loading-pulse"/><p>Loading prospect database…</p></div>}><HomeContent /></Suspense>;
}

async function HomeContent() {
  await connection();
  const csvPath = path.resolve(
    process.cwd(),
    "..",
    "lead_data",
    "intrigue_review_queue.csv"
  );

  let leads: Lead[] = [];
  let error = "";

  try {
    const csv = await readFile(csvPath, "utf8");

    leads = parse(csv, {
      columns: true,
      bom: true,
      skip_empty_lines: true,
    }) as Lead[];
  } catch (err) {
    error = err instanceof Error ? err.message : "Unable to load leads";
  }

  try {
    const savedReviews = await readReviewStore();

    leads = leads.map(lead => {
      const saved = savedReviews[reviewKey(lead)];

      return saved
        ? {
            ...lead,
            human_decision: saved.decision,
            reviewer_notes: saved.notes,
          }
        : lead;
    });
  } catch (err) {
    console.error("Could not load saved reviews:", err);
    error += " Review decisions could not be loaded.";
  }
  // Imported leads are kept separate so re-running the original review-queue
  // generator does not erase discovery imports.
  try {
    const importedCsv = await readFile(
      path.resolve(process.cwd(), "..", "lead_data", "intrigue_imported_leads.csv"),
      "utf8"
    );
    const importedLeads = parse(importedCsv, {
      columns: true, bom: true, skip_empty_lines: true,
    }) as Lead[];
    const savedReviews = await readReviewStore();
    leads = [...leads, ...importedLeads.map(lead => {
      const saved = savedReviews[reviewKey(lead)];
      return saved ? {
        ...lead,
        human_decision: saved.decision,
        reviewer_notes: saved.notes,
      } : lead;
    })];
  } catch (err) {
    if (!(err instanceof Error && "code" in err && err.code === "ENOENT")) {
      console.error("Could not load imported leads:", err);
      error += " Imported leads could not be loaded.";
    }
  }

  return <Dashboard leads={leads} error={error} />;
}


