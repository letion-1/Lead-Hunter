// Outlook and Google Sheets connections. Outlook uses Microsoft's device sign-in:
// the person signs in on microsoft.com; Lead Hunter never handles a password.
import { adminOnly, isAdmin, isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { disconnect, outlookConfigured, pollSignIn, readToken, startSignIn } from "../../lib/outlook";
import { serviceAccountEmail, sheetId, sheetsConfigured, syncTables } from "../../lib/sheets";
import { sheetTables } from "../../sheet-export";
import { dailyLimit, sendMode, testRecipient } from "../../send-store";

function status() {
  return {
    outlook: { configured: outlookConfigured(), account: readToken()?.account || "", connected: Boolean(readToken()) },
    sheets: { configured: sheetsConfigured(), serviceAccount: serviceAccountEmail(), sheetId: sheetId() },
    sending: { mode: sendMode(), dailyLimit: dailyLimit(), testRecipient: testRecipient() },
  };
}

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  return Response.json(status(), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 4000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  // Connecting or disconnecting accounts is for owners and admins.
  if (body.action !== "sheets_sync" && !isAdmin()) return adminOnly();
  try {
    switch (body.action) {
      case "outlook_start": {
        const code = await startSignIn();
        return Response.json({ device_code: code.device_code, user_code: code.user_code,
          verification_uri: code.verification_uri, interval: code.interval, expires_in: code.expires_in });
      }
      case "outlook_poll": {
        if (typeof body.device_code !== "string" || body.device_code.length > 2000) {
          return Response.json({ error: "Invalid request" }, { status: 400 });
        }
        return Response.json({ result: await pollSignIn(body.device_code), ...status() });
      }
      case "outlook_disconnect":
        await disconnect();
        return Response.json(status());
      case "sheets_sync":
        return Response.json({ synced: await syncTables((await sheetTables())), ...status() });
      default:
        return Response.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Connection failed";
    return Response.json({ error: message }, { status: 502 });
  }
}
