import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const viewer = fs.readFileSync(new URL("../skills/atlas/viewer.html", import.meta.url), "utf8");
const layout = new Function(viewer.slice(viewer.indexOf("const panelGap ="), viewer.indexOf("const panelKey =")) +
  "return panelLayout;")();

test("moving the divider gives one panel the space taken from the other", () => {
  const before = layout("side", 1202, 900);
  const after = layout("side", 1202, 900, { diffRight: (before.diff.right - 140) / 1202 });
  assert.equal(after.diff.left, before.diff.left);
  assert.equal(after.chat.right, before.chat.right);
  assert.equal(after.diff.right, before.diff.right - 140);
  assert.equal(after.chat.left, before.chat.left - 140);
  const stacked = layout("stack", 410, 830, { diffBottom: .6 });
  assert.equal(stacked.diff.bottom, 498);
  assert.ok(stacked.chat.top > stacked.diff.bottom);
});

test("a single panel can expand in both dimensions and restore on a resized screen", () => {
  const saved = { diffLeft: .1, diffRight: .9, diffTop: .1, diffBottom: .9 };
  assert.deepEqual(layout("diff", 1200, 800, saved).diff, { left: 120, right: 1080, top: 80, bottom: 720 });
  assert.deepEqual(layout("diff", 1000, 700, saved).diff, { left: 100, right: 900, top: 70, bottom: 630 });
});

test("dragging past the window keeps both panels visible and separated", () => {
  for (const [mode, w, h] of [["side", 940, 560], ["stack", 375, 660], ["stack", 820, 390]]) {
    for (const n of [-2, .01, .5, .99, 2]) {
      const { diff, chat } = layout(mode, w, h, {
        diffLeft: 1 - n, diffRight: n, diffTop: n, diffBottom: n,
        chatLeft: n, chatRight: 1 - n, chatTop: 1 - n, chatBottom: n,
      });
      for (const box of [diff, chat]) {
        assert.ok(box.left >= 0 && box.top >= 0 && box.right <= w && box.bottom <= h);
        assert.ok(box.right - box.left >= 300 && box.bottom - box.top >= 165);
      }
      assert.ok(mode === "side" ? diff.right < chat.left : diff.bottom < chat.top);
    }
  }
});
