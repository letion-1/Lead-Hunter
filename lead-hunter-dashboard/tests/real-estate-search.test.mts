// Real estate searches: agents on one brokerage are different businesses, a page on a brokerage
// counts as "no website of their own", and a US state typed as a city searches its biggest cities.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

const identity = await import("../app/lib/identity.ts");
const kind = await import("../app/lib/site-kind.ts");
const web = await import("../app/lib/website-need.ts");
const mail = await import("../app/lib/website-email.ts");

describe("real estate searches", () => {
  test("franchise offices are left out, their agents stay", async () => {
    const office = (name: string, website = "", city = "") => kind.franchiseOffice(name, website, city);
    for (const [name, website, city] of [["Coldwell Banker Realty", "https://www.coldwellbankerhomes.com/tx/dallas/offices/", "Dallas"],
      ["Keller Williams Realty Dallas Preston", "", "Dallas"], ["RE/MAX Premier", "", ""], ["Compass", "compass.com", ""], ["RE/MAX of Dallas", "", ""],
      ["Century 21 Judge Fite", "", ""], ["Engel & Völkers Düsseldorf", "", "Düsseldorf"], ["Douglas Elliman Real Estate", "", ""]])
      assert.ok(office(name, website, city), `${name} is an office`);
    for (const [name, website] of [["Jane Doe - Keller Williams Realty", ""], ["Federico Fernández | Compass", ""], ["Sarah Lee, eXp Realty", ""],
      ["The Smith Team at Keller Williams", ""], ["Jane Doe Keller Williams", ""], ["KW Realty", "kw.com/agent/jane"], ["John Smith Realtor", ""], ["Sunrise Homes", ""]])
      assert.equal(office(name, website), "", `${name} stays`);
    const { isFranchiseOffice } = await import("../app/lib/hunt.ts");
    assert.equal(isFranchiseOffice({ company: "Compass", category: "Real estate agency" }), true);
    assert.equal(isFranchiseOffice({ company: "Compass Plumbing", category: "Plumber" }), false, "only real estate");
  });

  test("agents on one brokerage are not duplicates of each other", () => {
    assert.equal(identity.domainKey("https://www.kw.com/agent/jane-doe?ref=maps"), "kw.com/agent/jane-doe");
    assert.notEqual(identity.domainKey("https://www.compass.com/agents/jane-doe/"), identity.domainKey("https://www.compass.com/agents/john-roe/"));
    assert.equal(identity.domainKey("https://www.kw.com/"), "", "the bare brokerage home page says nothing about who it is");
    assert.equal(identity.domainKey("https://janedoe.com/about"), "janedoe.com", "own sites keep matching by domain");
  });

  test("a brokerage profile page means no website of their own", () => {
    assert.equal(kind.platformOf("https://www.kw.com/agent/jane"), "Keller Williams");
    assert.equal(kind.platformOf("https://janedoe.com"), "");
    const need = web.websiteNeed({ website: "https://www.compass.com/agents/jane-doe/", review_count: "40", review_rating: "4.9", category: "Real estate agent" } as never, null, null);
    assert.equal(need.problems[0].id, "platform_page");
    assert.ok((need.score ?? 0) >= 80);
    assert.match(mail.websiteFinding(need).en, /profile page on Compass's website, but not to a website of your own/);
  });

  test("a US state typed as a city searches its biggest cities", () => {
    assert.deepEqual(web.expandRegion("Texas", "United States").map(p => p.city), ["Houston", "Dallas", "Austin"]);
    assert.equal(web.expandRegion("florida", "Germany")[0].country, "United States");
    assert.deepEqual(web.expandRegion("Miami", "United States"), [{ city: "Miami", country: "United States" }]);
    assert.deepEqual(web.expandRegion("New York", "United States"), [{ city: "New York", country: "United States" }], "the city, not the state");
    const plan = web.websitesPlan({ trades: ["real estate agent"], city: "Miami, Texas", countries: ["United States"], perSearch: 20, emailOnly: true, ownSiteOnly: true });
    assert.deepEqual(plan.searches.map(s => s.city), ["Miami", "Houston", "Dallas", "Austin"]);
  });
});
