/** The table of picture settings that the catalog leaves out: what the shared cases cannot show. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fitOptions, optionCost, rowOptions, suitsStep } from "../src/image-options.mjs";
import { MORE } from "../src/more-image-settings.mjs";

const table = JSON.parse(readFileSync(new URL("../src/page-assets/image-settings.json", import.meta.url), "utf8"));
const ids = Object.values(table.settings).flatMap((models) => models.split(" "));

test("the copy for a browser is the shared table", () => assert.ok(JSON.stringify(MORE) === JSON.stringify(table)));

test("every row can be read", () => {
  assert.equal(new Set(ids).size, ids.length, "a model is in one row only");
  for (const id of ids) for (const [name, d] of Object.entries(rowOptions({ id }))) {
    const what = `${id}: ${name}`, values = d.options?.map((o) => o.value);
    assert.match(d.label, /^[A-Z][^_]*$/, what);
    if (values) assert.ok(new Set(values).size > 1 && (d.default === undefined ? values[0] === "" : values.includes(d.default)), what);
    else if (d.type === "boolean") assert.equal(typeof d.default, "boolean", what);
    else if (d.type !== "text") assert.ok(d.min < d.max && (d.default === undefined || (d.default >= d.min && d.default <= d.max)), what);
    for (const [on, wanted] of Object.entries(d.showWhen ?? {})) assert.ok(on === "size" || (wanted.length && rowOptions({ id })[on]), what);
    for (const value of Object.keys(d.cost ?? {})) assert.ok(values ? values.includes(value) : value === "true", what);
  }
});

test("a step uses the settings for its kind", () => {
  const { edit_precision: edits, quality } = rowOptions({ id: "ideogram/v4.6" }), { enable_web_search: draws } = rowOptions({ id: "luma/agent/uni-1/v1" });
  assert.deepEqual(["image", "edit", "inpaint"].map((type) => [edits, quality, draws].map((d) => suitsStep(d, type))), [[false, true, true], [true, true, false], [true, true, false]]);
});

test("a saved value goes to another model in its own type", () => {
  const whole = { type: "integer", min: 1, max: 4 }, fit = (value, d) => fitOptions({ f: value }, { f: d }).f;
  assert.deepEqual([fit(2.5, whole), fit("3", whole), fit(5, whole), fit("", whole), fit(2.5, { ...whole, type: "number" }), fit(2, { options: [{ value: "2" }] }), fit("2", { options: [{ value: "2" }], numeric: true }), fit(true, { type: "boolean" })],
    [undefined, 3, undefined, undefined, 2.5, "2", 2, true]);
});

test("what a setting costs", () => {
  const cost = (id, opts) => { const { times, plus, more } = optionCost(id, opts); return [times, plus, more]; };
  assert.deepEqual(cost("flux-kontext", {}), [1, 0, false]);
  assert.deepEqual(cost("ideogram/vector", { quality: "high", vector_operation: "generate" }), [1.25, 0, true]);
  assert.deepEqual(["low", "medium", "high"].map((quality) => cost("ideogram/v4.6", { quality })[2]), [false, false, true]);
  assert.deepEqual(cost("midjourney/text-to-image", { constructor: 1, hd: "on" }), [1, 0, false], "only true is on");
});
