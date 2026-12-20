import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const viewer = readFileSync(new URL("../skills/atlas/viewer.html", import.meta.url), "utf8");
const place = new Function("D", "raw", "placed", "open", "isOpen",
  viewer.slice(viewer.indexOf("const initial ="), viewer.indexOf("let open =")) +
  viewer.slice(viewer.indexOf("function place()"), viewer.indexOf("function tableHTML")) + "return place();");

test("top-level pins can cross the canvas origin and overlap an automatic box", () => {
  const data = { root: "world", open: ["world", "app"], overview: { actor: { x: 16, y: 60 }, app: { x: 280, y: 20 } } };
  const raw = { id: "world", children: [
    { id: "actor", width: 150, height: 40 },
    { id: "app", width: 480, height: 360, children: [{ id: "code", x: 22, y: 65, width: 300, height: 80 }] },
  ] };
  const open = new Set(data.open);
  const layout = (placed) => place(data, raw, placed, open, (id) => open.has(id));
  const auto = layout({});
  for (const pin of [{ x: -140, y: -50 }, { x: 300, y: 40 }]) {
    const pos = layout({ actor: pin });
    assert.deepEqual(pos.get("actor"), { ...pin, w: 150, h: 40 });
    assert.deepEqual(pos.get("app"), auto.get("app"));
  }
  assert.equal(layout({}).get("actor").x, 16);
  assert.equal(layout({ code: { x: -20, y: -20 } }).get("code").x, 280 + 12);
});
