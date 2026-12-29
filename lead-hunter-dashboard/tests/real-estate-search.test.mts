// Real estate searches: agents on one brokerage are different businesses, a page on a brokerage
// counts as "no website of their own", and a US state typed as a city searches its biggest cities.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

const identity = await import("../app/lib/identity.ts");
const kind = await import("../app/lib/site-kind.ts");
const web = await import("../app/lib/website-need.ts");
const mail = await import("../app/lib/website-email.ts");

describe("real estate searches", () => {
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
