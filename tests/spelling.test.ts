import { describe, expect, it } from "vitest";
import { damerau, findSpellingMistakes } from "@/lib/audit/categories/spelling";

describe("spelling checker", () => {
  it("computes Damerau-Levenshtein distance", () => {
    expect(damerau("recieve", "receive")).toBe(1);
    expect(damerau("teh", "the")).toBe(1);
    expect(damerau("kitten", "sitting")).toBe(3);
  });
  it("reports genuine mistakes with corrections and locations", async () => {
    const rows = await findSpellingMistakes([
      { text: "We will recieve your message and reply soon.", location: "Contact section" },
      { text: "Our experiance spans ten years.", location: "About section" },
    ]);
    const pairs = rows.map((r) => [r.incorrect, r.correct, r.location]);
    expect(pairs).toContainEqual(["recieve", "receive", "Contact section"]);
    expect(pairs).toContainEqual(["experiance", "experience", "About section"]);
  });
  it("does not flag British spellings, brands, names, acronyms, URLs or capitalisation", async () => {
    const rows = await findSpellingMistakes([
      { text: "Our organisation will analyse the colour of the centre. Partnered with Zomato and Swiggy in Bengaluru.", location: "A" },
      { text: "Visit https://exmple.com or write to hello@exmple.com. We use NASA-grade KPIs and WooCommerce.", location: "B" },
      { text: "Welcome To Our Website. Onboarding, webinars and analytics dashboards.", location: "C" },
    ], { hostTokens: ["magicworkshost"] });
    expect(rows).toEqual([]);
  });
  it("does not treat grammar or punctuation as spelling", async () => {
    const rows = await findSpellingMistakes([{ text: "Their going to the store , and they was happy!!", location: "X" }]);
    expect(rows).toEqual([]);
  });
});

describe("spelling checker — strict validation (only genuine mistakes)", () => {
  const VALID = ["roadmap", "trainings", "development", "professional", "website", "businesses"];
  const MISSPELT: [string, string][] = [["recieve", "receive"], ["benifit", "benefit"], ["accomodation", "accommodation"]];

  it.each(VALID)("does not flag the valid word %s", async (word) => {
    const rows = await findSpellingMistakes([{ text: `We share our ${word} with every client.`, location: "Body" }]);
    expect(rows).toEqual([]);
  });

  it.each(MISSPELT)("reports %s as a genuine mistake with correction %s", async (word, fix) => {
    const rows = await findSpellingMistakes([{ text: `We share our ${word} with every client.`, location: "Body" }]);
    expect(rows.map((r) => [r.incorrect, r.correct])).toEqual([[word, fix]]);
  });

  it("recognises plurals, prefixed forms and compounds even when they are not in the allowlist", async () => {
    const { isValidDerivedForm } = await import("@/lib/audit/categories/spelling");
    const known = (w: string) => ["road", "map", "training", "learning", "skilled", "branding", "skill", "set", "work", "flow"].includes(w);
    for (const w of ["roadmap", "roadmaps", "trainings", "learnings", "upskilled", "rebranding", "skillset", "workflow"]) expect(isValidDerivedForm(w, known)).toBe(true);
    for (const w of ["recieve", "benifit", "accomodation"]) expect(isValidDerivedForm(w, known)).toBe(false);
  });

  it("does not flag a realistic paragraph full of valid business words", async () => {
    const rows = await findSpellingMistakes([
      { text: "Our product roadmap includes corporate trainings, leadership learnings and rebranding workshops for growing businesses.", location: "About" },
      { text: "Professional development roadmaps, upskilled teams and a modern website help organisations and organizations grow.", location: "Services" },
    ]);
    expect(rows).toEqual([]);
  });

  it("does not report a word when two corrections are equally plausible (uncertain)", async () => {
    const rows = await findSpellingMistakes([{ text: "Tell us wich plan you like.", location: "Body" }]);
    expect(rows).toEqual([]);
  });

  it("never reports a name as a definite mistake: 'Manish' (start of a testimonial) is a SUGGESTION without a guessed correction", async () => {
    const rows = await findSpellingMistakes([{ text: "Manish Menon", location: 'Section "WHAT OUR CLIENTS SAY ABOUT US" (H6)' }]);
    expect(rows.filter((r) => r.kind !== "suggestion")).toEqual([]);
    for (const r of rows) expect(r).toMatchObject({ kind: "suggestion", correct: "—" });
  });

  it("marks definite lower-case slips as errors (FAIL) and less certain words as suggestions", async () => {
    const rows = await findSpellingMistakes([{ text: "We will recieve it.", location: "Body" }, { text: "Recieve", location: "Heading" }]);
    expect(rows.find((r) => r.incorrect === "recieve")).toMatchObject({ kind: "error", correct: "receive" });
    expect(rows.find((r) => r.incorrect === "Recieve")).toMatchObject({ kind: "suggestion", correct: "—" }); // could be a name: not guessed
  });

  it("still finds genuine mistakes mixed with valid words, without suggestion wording", async () => {
    const rows = await findSpellingMistakes([{ text: "Our roadmap shows how you will recieve the benifit of trainings.", location: "Body" }]);
    expect(rows.map((r) => [r.incorrect, r.correct])).toEqual([["recieve", "receive"], ["benifit", "benefit"]]);
  });
});
