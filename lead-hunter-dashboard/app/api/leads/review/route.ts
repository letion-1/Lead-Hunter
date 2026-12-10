import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { parse } from "csv-parse/sync";
import {
  dataDir,
  queuePath,
  storePath,
  readReviewStore,
  reviewKey,
  type Decision,
  type ReviewRecord,
} from "../../../review-store";

type QueueLead = {
  lead_number: string;
  company: string;
  website: string;
  phone: string;
};

const allowed: Decision[] = [
  "PENDING",
  "SHORTLIST",
  "NEEDS_RESEARCH",
  "REJECTED",
];

let writeQueue: Promise<unknown> = Promise.resolve();

export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    const host = request.headers.get("host");

    if (origin && new URL(origin).host !== host) {
      return Response.json(
        { error: "Cross-origin request rejected." },
        { status: 403 }
      );
    }

    const raw = await request.text();

    if (raw.length > 8000) {
      return Response.json(
        { error: "Request too large." },
        { status: 413 }
      );
    }

    const input = JSON.parse(raw);

    const leadNumber = String(input.lead_number ?? "");
    const company = String(input.company ?? "");
    const decision = String(input.decision ?? "");
    const notes = String(input.notes ?? "").trim();

    if (
      !allowed.includes(decision as Decision) ||
      notes.length > 2000
    ) {
      return Response.json(
        { error: "Invalid decision or notes." },
        { status: 400 }
      );
    }

    const csv = await readFile(queuePath, "utf8");

    const leads = parse(csv, {
      columns: true,
      bom: true,
      skip_empty_lines: true,
    }) as QueueLead[];

    // Include imported leads when saving review decisions.
    let importedLeads: QueueLead[] = [];
    try {
      const extraCsv = await readFile(
        dataDir + "/intrigue_imported_leads.csv", "utf8"
      );
      importedLeads = parse(extraCsv, {
        columns: true, bom: true, skip_empty_lines: true,
      }) as QueueLead[];
    } catch (err) {
      if (!(err instanceof Error && "code" in err && err.code === "ENOENT")) {
        throw err;
      }
    }
    const lead = [...leads, ...importedLeads].find(
      item =>
        item.lead_number === leadNumber &&
        item.company === company
    );

    if (!lead) {
      return Response.json(
        { error: "Prospect not found in current queue." },
        { status: 404 }
      );
    }

    const task = writeQueue.then(async () => {
      const records = await readReviewStore();

      const saved: ReviewRecord = {
        company: lead.company,
        decision: decision as Decision,
        notes,
        updated_at: new Date().toISOString(),
      };

      records[reviewKey(lead)] = saved;

      await mkdir(dataDir, { recursive: true });

      const tempFile =
        storePath + "." + process.pid + "." +
        Date.now() + ".tmp";

      await writeFile(
        tempFile,
        JSON.stringify(records, null, 2),
        { encoding: "utf8", flag: "wx" }
      );

      await rename(tempFile, storePath);

      return saved;
    });

    writeQueue = task.then(
      () => undefined,
      () => undefined
    );

    const saved = await task;

    return Response.json({ ok: true, saved });
  } catch (error) {
    console.error("Review save failed:", error);
    return Response.json(
      { error: "Could not save review decision." },
      { status: 500 }
    );
  }
}
