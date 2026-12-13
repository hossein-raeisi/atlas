import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { withChatMarkdown } from "../skills/atlas/offline.mjs";

const viewer = fs.readFileSync(new URL("../skills/atlas/viewer.html", import.meta.url), "utf8");
const renderer = new Function("window", "live", `
  ${viewer.match(/^const esc = .*$/m)[0]}
  ${viewer.slice(viewer.indexOf("function chatMarkdown()"), viewer.indexOf("const markdown = chatMarkdown()"))}
  return chatMarkdown();
`);

test("offline pages and a missing renderer leave chat in plain text mode", () => {
  assert.equal(renderer({}, true), null);
  assert.equal(renderer({ markdownit: class {} }, false), null);
});

test("live Markdown handles tables and partial code fences while keeping HTML literal", async (t) => {
  // Exercise the verified browser bundle after a live build. Never download anything in the test suite.
  const uncached = new Error("No cached renderer. Run a live Atlas build to populate the cache.");
  t.mock.method(globalThis, "fetch", async () => { throw uncached; });
  let html;
  try { html = await withChatMarkdown("<head></head>"); }
  catch (error) { if (error === uncached) return t.skip(error.message); throw error; }
  const browser = {};
  vm.runInNewContext(html.match(/<script>(.*?)<\/script>/s)[1], browser);
  const md = renderer(browser, true);
  const first = 'Field | Type | Purpose\n---|---|---\nid | Integer | Key\n\n```json\n{"id": 3}';
  assert.match(md.render(first), /<th>Field<\/th>.*<td>Key<\/td>.*<pre><code class="language-json">/s);
  const done = md.render(first + '\n```\n\n**Details** for `id`\n\n<span>literal</span>\n\n[Guide](https://example.org/)');
  assert.match(done, /<\/pre>.*<strong>Details<\/strong> for <code>id<\/code>/s);
  assert.match(done, /&lt;span&gt;literal&lt;\/span&gt;/);
  assert.match(done, /<a href="https:\/\/example.org\/" .*rel="noopener noreferrer"/);
  assert.doesNotMatch(md.render("![example](https://example.org/photo.jpg)"), /<img/);
});
