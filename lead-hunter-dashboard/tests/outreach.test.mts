import { test } from "node:test";
import assert from "node:assert/strict";
import {
  acceptablePolish, composeOutreach, currentEvidenceKeys, evidenceKey, defaultLanguage, draftingEvidence, lockedEvidence, polishOutreach, signatureLines, type Evidence,
} from "../app/lib/outreach.ts";

const lead = { lead_number: "1", company: "Praxis Sonne", website: "https://praxis-sonne.de/", review_count: "120",
  review_rating: "4.8", address: "Königsallee 1, 40212 Düsseldorf" } as never;
const QUOTE = "Termine vereinbaren Sie bitte telefonisch unter";
const research = { evidence_status: "read", pages: [{ url: "https://praxis-sonne.de/kontakt", excerpt: `Kontakt. ${QUOTE} 0211 123.` }] };
const opp = (service: string, evidence: object[]) => ({ service, fit: 60, evidence }) as never;

test("only evidence that still holds can open a message", async () => {
  const found = draftingEvidence(lead, research, [
    opp("ai_receptionist", [
      { signal: "opening_hours", label: "Hours", url: "https://praxis-sonne.de/kontakt", detail: "no fact sentence for this" },
      { signal: "phone_booking", label: "Phone", url: "https://praxis-sonne.de/kontakt", quote: QUOTE },
      { signal: "phone_booking", label: "Phone", url: "https://praxis-sonne.de/kontakt", quote: "a quote that is not on the page" },
    ]),
    opp("ai_video_marketing", [{ signal: "reviews", label: "Reviews", url: "https://maps.google.com/?cid=1", detail: "4.8 stars" }]),
  ]);
  // The star rating is never an opening any more (the user found it flattering and fake).
  assert.deepEqual(found.map(e => e.signal), ["phone_booking"]);
  // Researched, nothing specific: a general introduction from the listing (AI films first), marked as such.
  const general = draftingEvidence(lead, research, [], undefined);
  assert.equal(general[0].service, "ai_video_marketing");
  assert.ok(general.every(e => e.general && e.signal === "listing"));
  assert.deepEqual(draftingEvidence(lead, research, [], "web_development").map(e => [e.signal, e.service]), [["listing", "web_development"]]);
  const intro = composeOutreach(lead, general[0], "en", "").body;
  assert.match(intro, /I came across your profile on Google Maps while looking at practices in Düsseldorf\./);
  assert.doesNotMatch(intro, /stars|reviews|4\.8/);
  // Not researched yet: the general introduction is there straight away.
  assert.ok(draftingEvidence(lead, null, [opp("ai_receptionist", [])]).every(e => e.general));
  assert.ok(currentEvidenceKeys(lead, research, [opp("ai_video_marketing", [{ signal: "reviews", label: "R", url: "", detail: "" }])])
    .has(evidenceKey(draftingEvidence(lead, null, [])[0])), "a general draft stays valid after research");
});

test("German and English drafts", async () => {
  const e: Evidence = { service: "ai_receptionist", signal: "phone_booking", label: "", url: "https://praxis-sonne.de/kontakt", quote: QUOTE, detail: "" };
  const de = composeOutreach(lead, e, "de", "Mara Klein");
  assert.match(de.title, /Praxis Sonne/);
  assert.ok(de.body.startsWith("Hallo Praxis Sonne-Team,"));
  assert.ok(de.body.includes(`„${QUOTE}“`));
  assert.ok(de.body.includes("Mara Klein\nINTRIGUE Studios"));
  assert.ok(de.body.trim().endsWith("antworten Sie einfach mit „Abmelden“."));
  assert.ok(de.body.split(/\s+/).length < 140);
  const signed = composeOutreach(lead, e, "de", "Mara Klein");
  assert.ok(signed.body.includes("INTRIGUE Studios"));
  assert.deepEqual(signatureLines("Mara", "INTRIGUE Studios GmbH\\nKönigsallee 1, 40212 Düsseldorf"),
    ["Mara", "INTRIGUE Studios GmbH", "Königsallee 1, 40212 Düsseldorf"]);
  const en = composeOutreach(lead, { ...e, url: "https://x.com/praxis/status/1" }, "en", "");
  assert.match(en.body, /In your post on X you wrote/);
  // An old "reviews" evidence row can no longer produce a star-rating line.
  const fact = composeOutreach(lead, { ...e, service: "ai_video_marketing", signal: "reviews", quote: "", detail: "4.8" }, "de", "");
  assert.doesNotMatch(fact.body, /Sterne|Bewertungen|4,8/);
  assert.match(fact.body, /Ich bin bei Google Maps auf Ihr Profil gestoßen/);
  assert.notEqual(de.evidence_hash, en.evidence_hash);
});

test("language follows the address", async () => {
  assert.equal(defaultLanguage(lead), "de");
  assert.equal(defaultLanguage({ address: "106 Rue Herriot, 69002 Lyon, France", website: "https://x.fr" } as never), "en");
  assert.equal(defaultLanguage({ address: "Hauptstraße 5, Essen", website: "" } as never), "de");
});

test("AI wording must keep the quote and add no numbers, links or emails", async () => {
  const e: Evidence = { service: "ai_receptionist", signal: "phone_booking", label: "", url: "u", quote: QUOTE, detail: "" };
  const draft = composeOutreach(lead, e, "de", "");
  const ok = { title: "Frage zu Ihren Anrufen", body: draft.body.replace("Viele Grüße", "Beste Grüße") };
  assert.equal(acceptablePolish(draft, ok), true);
  assert.equal(acceptablePolish(draft, { ...ok, body: ok.body.replace(QUOTE, "Termine nur per Telefon") }), false);
  assert.equal(acceptablePolish(draft, { ...ok, body: ok.body + " Nur 99 Euro!" }), false);
  assert.equal(acceptablePolish(draft, { ...ok, body: ok.body + " https://intrigue.example" }), false);
  assert.equal(acceptablePolish(draft, { title: 1, body: ok.body }), false);
  // The greeting stays, and no hype or exclamation marks are added.
  assert.equal(acceptablePolish(draft, { ...ok, body: ok.body.replace(/^.*\n/, "Hallo,\n") }), false);
  assert.equal(acceptablePolish(draft, { ...ok, body: ok.body.replace("Beste Grüße", "Beste Grüße!") }), false);
});

test("polish falls back to the rules draft when the AI misbehaves", async () => {
  const e: Evidence = { service: "ai_receptionist", signal: "phone_booking", label: "", url: "u", quote: QUOTE, detail: "" };
  const draft = composeOutreach(lead, e, "de", "");
  const reply = (content: string) => (async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }))) as never;
  const good = await polishOutreach(draft, "de", "k", "m", reply(JSON.stringify({ title: "Kurze Frage", body: draft.body.replace("Viele Grüße", "Beste Grüße") })));
  assert.equal(good.polished, true);
  const bad = await polishOutreach(draft, "de", "k", "m", reply(JSON.stringify({ title: "Kurze Frage", body: "Kaufen Sie jetzt für 500 Euro!" + draft.body })));
  assert.equal(bad.polished, false);
  assert.equal(bad.draft, draft);
  const broken = await polishOutreach(draft, "de", "k", "m", (async () => { throw new Error("offline"); }) as never);
  assert.equal(broken.polished, false);
});

test("greeting: a first name when we know it, otherwise the team; never a bare Hello", async () => {
  const { greeting, shortName, cityOf, generalOpening } = await import("../app/lib/greeting.ts");
  assert.equal(greeting({ company: "Jonathan Quintana, P.A" }, "", "en"), "Hi Jonathan,");
  assert.equal(greeting({ company: "Sunshine Homes" }, "jenna@sunshinehomes.com", "en"), "Hi Jenna,");
  assert.equal(greeting({ company: "Sunshine Homes" }, "jenna.smith@sunshinehomes.com", "en"), "Hi Jenna,");
  assert.equal(greeting({ company: "Berlin Agency GmbH" }, "info@berlin-agency.de", "en"), "Hi Berlin Agency team,");
  assert.equal(greeting({ company: "LG Realty Group Inc. Miami Luxury Real Estate" }, "info@lg.com", "en"), "Hi LG Realty Group team,");
  assert.equal(greeting({ company: "brandung GmbH" }, "info@brandung.de", "de"), "Hallo brandung-Team,");
  assert.equal(shortName("3L World - Organizziamo solo Viaggi di nozze"), "3L World");
  assert.equal(cityOf("1200 Brickell Ave, Miami, FL 33131, United States"), "Miami");
  assert.equal(cityOf("Königsallee 1, 40212 Düsseldorf"), "Düsseldorf");
  assert.equal(generalOpening({ company: "Jonathan Quintana, P.A", category: "Real estate agent", address: "1 Ocean Dr, Miami, FL 33139" }, "en"),
    "I came across your profile on Google Maps while looking at real estate agents in Miami.");
});

test("a realtor's AI films email: personal, low-key, about their listings, with the examples link", async () => {
  const realtor = { lead_number: "2", company: "Jonathan Quintana, P.A", category: "Real estate agent", website: "https://jq.com/",
    address: "1 Ocean Dr, Miami, FL 33139", review_count: "117", review_rating: "5.0", email: "info@jq.com" } as never;
  const [e] = draftingEvidence(realtor, { pages: [] }, []);
  const draft = composeOutreach(realtor, e, "en", "Mara", "Imagine generating scroll-stopping AI video content!", "https://intriguestudios.de/ai", "https://intriguestudios.de/");
  const lines = draft.body.split("\n");
  assert.equal(lines[0], "Hi Jonathan,");
  assert.match(draft.body, /looking at real estate agents in Miami/);
  assert.match(draft.body, /show a property online/);
  assert.match(draft.body, /https:\/\/intriguestudios\.de\/ai/);
  assert.doesNotMatch(draft.body, /!|Imagine|impressive|strong base/);
  assert.equal(draft.title, "A video idea for your listings");
});

test("Only pitch: every draft offers AI films, tailored to the kind of business, never the receptionist", async () => {
  const { nicheOf } = await import("../app/lib/greeting.ts");
  const agency = { lead_number: "3", company: "Mediastorm GmbH", category: "Marketing agency", website: "https://mediastorm.de/",
    address: "Hauptstraße 1, 50667 Köln", review_count: "40", review_rating: "4.9", email: "info@mediastorm.de" } as never;
  const phones = [opp("ai_receptionist", [{ signal: "phone_booking", label: "Phone", url: "https://mediastorm.de/kontakt", quote: QUOTE }])];
  const agencyResearch = { evidence_status: "read", pages: [{ url: "https://mediastorm.de/kontakt", excerpt: QUOTE }] };
  // Unlocked, the phone evidence would pitch the receptionist; locked, it is AI films only.
  assert.equal(draftingEvidence(agency, agencyResearch, phones)[0].service, "ai_receptionist");
  const locked = lockedEvidence(agency, agencyResearch, phones, "ai_video_marketing");
  assert.ok(locked.length && locked.every(e => e.service === "ai_video_marketing" && e.general));
  const draft = composeOutreach(agency, locked[0], "en", "Mara", "", "https://intriguestudios.de/ai", "https://intriguestudios.de/");
  assert.equal(draft.body.split("\n")[0], "Hi Mediastorm team,");
  assert.match(draft.title, /AI video for your clients' ads/);
  assert.match(draft.body, /ad films/);
  assert.doesNotMatch(draft.body + draft.title, /calls|phone|receptionist|stars|!/i);
  assert.match(draft.body, /https:\/\/intriguestudios\.de\/ai/);
  // A missing website is not an opening for a video pitch.
  const bare = { ...(agency as object), website: "" } as never;
  const noSite = lockedEvidence(bare, { evidence_status: "no_website", pages: [] },
    [opp("ai_video_marketing", [{ signal: "no_website", label: "No site", url: "", detail: "" }])], "ai_video_marketing");
  assert.ok(noSite.every(e => e.signal !== "no_website"));
  // Niches.
  assert.equal(nicheOf({ category: "Real estate agent" }), "real_estate");
  assert.equal(nicheOf({ category: "Werbeagentur" }), "agency");
  assert.equal(nicheOf({ category: "Italian restaurant" }), "hospitality");
  assert.equal(nicheOf({ category: "Zahnarzt" }), "health");
  assert.equal(nicheOf({ category: "Automation consultant" }), "general");
  assert.equal(nicheOf({ category: "Roofing contractor" }), "trades");
});
