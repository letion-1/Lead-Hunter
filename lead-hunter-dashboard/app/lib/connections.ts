// Sign-in tokens of connected accounts (Outlook, YouTube, X, LinkedIn, TikTok) and
// pending sign-ins. Local mode: files in the workspace's connections/ folder (git-ignored),
// as before. Postgres mode: rows in workspace_files, encrypted with LEAD_HUNTER_SECRET_KEY,
// loaded once per request with the settings so they can be read synchronously.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { workspaceDir } from "./db";
import { removeStored, writeStored } from "./files";
import { seal, unseal } from "./settings";
import { usePostgres } from "./sql";
import { currentSlot } from "./tenant";

const rel = (name: string) => {
  if (!/^[a-z0-9_-]+(\/[a-z0-9_-]+)?\.json$/i.test(name)) throw new Error("Invalid connection file.");
  return `connections/${name}`;
};
const diskFile = (name: string) => path.join(workspaceDir(), ...rel(name).split("/"));

export function readConnection(name: string): string | null {
  if (usePostgres()) {
    const value = currentSlot()?.connections?.get(rel(name));
    return value ? unseal(value) || null : null;
  }
  try { return readFileSync(diskFile(name), "utf8"); } catch { return null; }
}

export async function writeConnection(name: string, content: string | null): Promise<void> {
  if (usePostgres()) {
    const slot = currentSlot();
    if (content === null) {
      await removeStored(rel(name));
      slot?.connections?.delete(rel(name));
    } else {
      const sealed = seal(content);
      await writeStored(rel(name), sealed);
      slot?.connections?.set(rel(name), sealed);
    }
    return;
  }
  if (content === null) { rmSync(diskFile(name), { force: true }); return; }
  mkdirSync(path.dirname(diskFile(name)), { recursive: true });
  writeFileSync(diskFile(name), content, { encoding: "utf8", mode: 0o600 });
}
