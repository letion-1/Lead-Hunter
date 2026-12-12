import { test } from "node:test";
import assert from "node:assert/strict";
import { mapsWeakIn, noResultsMessage, searchLanguage, TARGETS } from "../app/lib/maps-scraper.ts";

test("search language follows the country", async () => {
  assert.equal(searchLanguage("Germany"), "de");
  assert.equal(searchLanguage("Österreich"), "de");
  assert.equal(searchLanguage("France"), "fr");
  assert.equal(searchLanguage("Netherlands"), "nl");
  assert.equal(searchLanguage("United States"), "en");
  assert.equal(searchLanguage("Nigeria"), "en");
});

test("runs can target up to 100 businesses", async () => {
  assert.deepEqual([...TARGETS], [10, 20, 30, 50, 100]);
});

test("a search with no results says so plainly, and explains mainland China", async () => {
  assert.ok(mapsWeakIn("China"));
  assert.ok(!mapsWeakIn("Hong Kong"));
  assert.ok(!mapsWeakIn("Taiwan"));
  const china = noResultsMessage("e-commerce", "Shanghai", "China");
  assert.match(china, /no businesses for "e-commerce" in Shanghai/);
  assert.match(china, /blocked/);
  const tokyo = noResultsMessage("interior design", "Tokyo", "Japan");
  assert.doesNotMatch(tokyo, /OpenStreetMap|fallback\.log/);
});
