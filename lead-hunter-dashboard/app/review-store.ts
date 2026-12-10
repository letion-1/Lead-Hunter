import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

export type Decision =
  | "PENDING"
  | "SHORTLIST"
  | "NEEDS_RESEARCH"
  | "REJECTED";

export type ReviewRecord = {
  company: string;
  decision: Decision;
  notes: string;
  updated_at: string;
};

export const dataDir = path.resolve(
  process.cwd(), "..", "lead_data"
);

export const queuePath = path.join(
  dataDir, "intrigue_review_queue.csv"
);

export const storePath = path.join(
  dataDir, "intrigue_review_decisions.json"
);

export function reviewKey(lead: {
  company: string;
  website?: string;
  phone?: string;
}): string {
  const identity = [
    lead.company,
    lead.website,
    lead.phone,
  ]
    .map(value => (value || "").trim().toLowerCase())
    .join("\n");

  return createHash("sha256")
    .update(identity)
    .digest("hex");
}

export async function readReviewStore():
  Promise<Record<string, ReviewRecord>> {
  try {
    const content = await readFile(storePath, "utf8");
    const parsed: unknown = JSON.parse(content);

    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      throw new Error("Invalid review storage format");
    }

    return parsed as Record<string, ReviewRecord>;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return {};
    }
    throw error;
  }
}
