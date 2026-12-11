// Outlook and Google Sheets connections. Outlook sign-in happens on Microsoft's own page
// (browser sign-in, or a device code); Lead Hunter never handles a password.
import { adminOnly, isAdmin, isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { adminConsentUrl, browserSignIn, disconnect, ownApp, outlookConfigured, pollSignIn, readToken, redirectUri, sendMail, startBrowserSignIn, startSignIn } from "../../lib/outlook";
import { serviceAccountEmail, sheetId, sheetsConfigured, syncTables } from "../../lib/sheets";
import { sheetTables } from "../../sheet-export";
import { dailyLimit, sendMode, testRecipient } from "../../send-store";

function status(origin: string) {
  return {
    outlook: { configured: outlookConfigured(), account: readToken()?.account || "", connected: Boolean(readToken()),
      browser: browserSignIn(), redirectUri: redirectUri(origin), ownApp: ownApp(), adminConsentUrl: adminConsentUrl(origin) },
    sheets: { configured: sheetsConfigured(), serviceAccount: serviceAccountEmail(), sheetId: sheetId() },
    sending: { mode: sendMode(), dailyLimit: dailyLimit(), testRecipient: testRecipient() },
  };
}

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  return Response.json(status(new URL(request.url).origin), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 4000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  // Connecting or disconnecting accounts is for owners and admins.
  if (body.action !== "sheets_sync" && !isAdmin()) return adminOnly();
  const origin = new URL(request.url).origin;
  try {
    switch (body.action) {
      case "outlook_start": {
        if (browserSignIn()) return Response.json({ kind: "redirect", url: await startBrowserSignIn(origin) });
        const code = await startSignIn();
        return Response.json({ kind: "device", device_code: code.device_code, user_code: code.user_code,
          verification_uri: code.verification_uri, interval: code.interval, expires_in: code.expires_in });
      }
      case "outlook_poll": {
        if (typeof body.device_code !== "string" || body.device_code.length > 2000) {
          return Response.json({ error: "Invalid request" }, { status: 400 });
        }
        return Response.json({ result: await pollSignIn(body.device_code), ...status(origin) });
      }
      case "outlook_disconnect":
        await disconnect();
        return Response.json(status(origin));
      case "outlook_test": {
        // A check that sending works: one email to the connected mailbox itself, never to anyone else.
        const account = readToken()?.account || "";
        if (!account) return Response.json({ error: "Connect Outlook first." }, { status: 400 });
        await sendMail(account, "Lead Hunter: Outlook is connected",
          "This test email was sent by Lead Hunter to your own mailbox, because you clicked \"Send me a test email\" on the Connections page.\n\nOutreach emails are only ever sent when you approve and send each one.");
        return Response.json({ tested: account, ...status(origin) });
      }
      case "sheets_sync":
        return Response.json({ synced: await syncTables((await sheetTables())), ...status(origin) });
      default:
        return Response.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Connection failed";
    return Response.json({ error: message }, { status: 502 });
  }
}
