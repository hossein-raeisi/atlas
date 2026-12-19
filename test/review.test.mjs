import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compareContracts } from "../skills/atlas/contracts.mjs";

test("OpenAPI resolves local schemas and distinguishes required inputs, response fields and removed endpoints", () => {
  const spec = (required, extra) => JSON.stringify({
    openapi: "3.0.3",
    components: { schemas: { Order: { type: "object", required, properties: { id: { type: "integer" } } } } },
    paths: {
      "/orders": {
        post: {
          requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Order" } } } },
          responses: { 201: { content: { "application/json": { schema: { type: "object", properties: extra } } } } }
        }
      },
      ...(!required.length ? { "/old": { delete: { responses: { 204: {} } } } } : {})
    }
  });
  const rows = compareContracts("OpenAPI", spec([], {}), spec(["id"], { region: { type: "string", example: "not included" } }));
  assert.deepEqual(rows.map((r) => [r.subject, r.impact]), [
    ["POST /orders · Request application/json → id", "breaking"],
    ["DELETE /old", "breaking"],
    ["POST /orders · Response 201 application/json → region", "additive"],
  ]);
  assert.equal(rows[0].before, "integer · optional");
  assert.equal(rows[0].after, "integer · required");
  assert.doesNotMatch(JSON.stringify(rows), /not included/);
});

test("OpenAPI YAML supports query lists, inline types, comments and response codes", () => {
  const input = `openapi: 3.0.3
info:
  description: |
    Example POST /shops.
paths:
  /shops:
    post:
      parameters:
        - name: zone
          in: query
          required: false # optional
          schema: {type: string}
      responses:
        '200':
          description: ok`;
  const rows = compareContracts("OpenAPI", input, input.replace("false", "true").replace("200", "202"));
  assert.deepEqual(rows.map((r) => r.impact), ["breaking", "breaking", "additive"]);
  assert.equal(rows[0].subject, "POST /shops · query zone");
  assert.throws(() => compareContracts("OpenAPI", input, "openapi: 3.0.3\npaths: &alias"));
  assert.deepEqual(compareContracts("OpenAPI", '{"name":"example"}', '{"name":"example2"}'), []);
});

test("protobuf compares scoped field numbers and RPC signatures, ignoring comments", () => {
  const input = `message Order { int64 id = 1; message Detail { string text = 1; } }
  service Shop { rpc Place (Order) returns (Receipt) {} }`;
  const updated = input.replace("int64", "string").replace("Receipt", "stream Receipt") +
    "\n// message Skip { int32 x = 1; }\nmessage Receipt { optional string region = 1; }";
  const rows = compareContracts("Protobuf", input, updated);
  assert.deepEqual(rows.map((r) => [r.subject, r.impact]), [
    ["Order #1", "review"], ["Shop.Place", "breaking"], ["Receipt #1", "additive"]
  ]);
  assert.equal(rows[0].before, "int64 id");
  assert.throws(() => compareContracts("Protobuf", input, "message Order {"));
});

test("DDL reviews migration operations separately from table snapshots and ignores rollback instructions", () => {
  const sql = "CREATE TABLE orders (id INTEGER PRIMARY KEY, amount decimal(8,2), buyer TEXT);";
  const after = sql.replace("8,2", "10,2").replace(", buyer TEXT", "") + `
    -- +goose Up
    ALTER TABLE orders ADD COLUMN district TEXT DEFAULT 'private', ALTER COLUMN region SET NOT NULL;
    CREATE UNIQUE INDEX order_id ON orders (id);
    -- +goose Down
    ALTER TABLE orders DROP COLUMN district;`;
  const rows = compareContracts("SQL", sql, after);
  assert.deepEqual(rows.map((r) => [r.subject, r.after, r.impact]), [
    ["orders.amount", "DECIMAL(10,2)", "review"], ["orders.buyer", undefined, "breaking"],
    ["orders.district", "ADD TEXT", "review"], ["orders.region", "ALTER SET NOT NULL", "breaking"],
    ["order_id", "CREATE UNIQUE INDEX ON orders (id)", "review"]
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /private/);
  assert.equal(compareContracts("SQL", null, "ALTER TABLE orders DROP COLUMN buyer;")[0].impact, "breaking");
});

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-review-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const write = (p, text) => fs.writeFileSync(path.join(dir, p), text);
  const commit = (title) => {
    git("add", "-A");
    git("commit", "-qm", title);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  git("config", "user.name", "Atlas");
  git("config", "user.email", "test@example.org");
  write("service.proto", "service Store { rpc Read (Key) returns (Value); }");
  write("obsolete.sql", "CREATE TABLE obsolete (id INT);");
  write("report.py", "total = count(events)");
  write("client.js", "export const version = 1;");
  const base = commit("start");
  write("service.proto", "service Store {}");
  write("internal.sql", "DROP TABLE private_table;");
  const interim = commit("remove RPC");
  write("service.proto", "service Store { rpc Read (Key) returns (Value); }");
  write("report.py", "total = count(set(events))");
  write("new.sql", "ALTER TABLE orders DROP COLUMN source;");
  git("rm", "-q", "obsolete.sql");
  const head = commit("restore RPC and count distinct events");
  write("new.sql", "DROP TABLE local_edit;");
  const pair = base + ".." + head;
  const note = { subject: "Events <unique>", kind: "semantics", before: "All events", after: "Distinct events",
    related: ["client.js", "internal.sql", "missing.js"], effect: 'token="abcdefgh1234"' };
  const model = {
    name: "Reports", exclude: ["internal.sql"],
    root: { id: "w", name: "World", children: [{ id: "g", name: "All", paths: ["**"] }] },
    apiChanges: { [interim]: { "service.proto": [{ kind: "rpc", subject: "Store.Read", before: "Method", effect: "Check the client." }] } },
    dataChanges: {
      [pair]: { "report.py": [note, { kind: "flow" }], "client.js": [{ ...note, subject: "unchanged note" }] },
      [head]: { "report.py": [{ ...note, kind: "flow" }] },
      [base]: { "report.py": [{ ...note, subject: "stale note" }] }
    }
  };
  const build = fileURLToPath(new URL("../skills/atlas/build.mjs", import.meta.url));
  function render(...args) {
    write("model.json", JSON.stringify(model));
    execFileSync(process.execPath, [build, "model.json", "--repo", dir, "--base", base, "--head", head, ...args], { cwd: dir });
    const html = fs.readFileSync(path.join(dir, "atlas.html"), "utf8");
    return JSON.parse(html.match(/const DATA=(.*?)<\/script>/s)[1]).history;
  }
  return { render };
}

const rows = (c) => c.files.flatMap((f) => f.review || []);
test("net review excludes reversions, reads both Git blobs, merges notes and filters the exact revision and path", (t) => {
  const { render } = project(t);
  const history = render();
  const net = rows(history.comparison);
  assert.deepEqual(net.map((r) => r.subject), ["orders.source", "obsolete", "Events <unique>"]);
  assert.deepEqual(net[2].related, ["client.js"]);
  assert.equal(net[2].source, "Analysis");
  assert.match(net[2].effect, /secret removed/);
  assert.doesNotMatch(JSON.stringify(history), /private_table|local_edit|stale note|unchanged note|abcdefgh1234/);
  const first = rows(history.commits[0]);
  assert.equal(first.length, 1);
  assert.equal(first[0].source, "Protobuf");
  assert.equal(first[0].effect, "Check the client.");
  assert.equal(first[0].impact, "breaking");
  assert.ok(rows(history.commits[1]).some((r) => r.kind === "flow"));
  assert.deepEqual(rows(render("--commits", "1").comparison), net);
});

test("no-diffs skips contract extraction and keeps only explicit review notes", (t) => {
  const { render } = project(t);
  const history = render("--no-diffs");
  assert.equal(history.patches, undefined);
  assert.equal(history.reviewMode, "notes");
  assert.deepEqual(rows(history.comparison).map((r) => r.subject), ["Events <unique>"]);
  assert.doesNotMatch(JSON.stringify(history), /orders.source|private_table/);
});

test("review filters count findings, aggregate only matching files and escape authored values", () => {
  const viewer = fs.readFileSync(new URL("../skills/atlas/viewer.html", import.meta.url), "utf8");
  const bindings = viewer.slice(viewer.indexOf("const review = document."), viewer.indexOf("const fmtDay ="));
  const tabs = ["all", "api", "data"].map((view) => ({
    dataset: { view }, span: {}, dot: {}, querySelector(s) { return s === "span" ? this.span : this.dot; }, setAttribute() {}
  }));
  const panel = {}, findings = {};
  const doc = { getElementById: (id) => ({ review: panel, findings, request: { hidden: true } })[id], querySelectorAll: () => tabs };
  panel.style = { setProperty() {} };
  const records = [
    { n: "f:api", p: "api", add: 8, del: 2, review: [
      { source: "OpenAPI", kind: "http", subject: "POST /<x>", impact: "breaking", after: "Required" },
      { source: "Protobuf", kind: "rpc", subject: "Shop.Read", impact: "additive", after: "Method" }
    ] },
    { n: "f:sql", p: "sql", add: 1, del: 0, review: [
      { source: "Analysis", kind: "semantics", subject: "Buyers", impact: "review", effect: "<script>", before: "All", after: "Unique" }
    ] },
    { n: "f:web", p: "web", add: 3, del: 1 }
  ];
  const check = new Function("document", "records", "ResizeObserver", "addEventListener", `
    ${viewer.match(/^const esc = .*$/m)[0]}
    const live = false, D = {root:"w", edges:[{s:"f:web", t:"f:api"}]}, H = {reviewMode:"contracts"};
    const comparison = {h:"comparison", files:records, edges:{add:[["f:api","f:web"]], del:[]}};
    const picked = () => [comparison], cur = {}, N = new Map(records.map(f => [f.n, {name:f.p}]));
    const chains = new Map(records.map(f => [f.n, ["w", "group", f.n]]));
    let chg, span, chgMax;
    ${bindings}
    return mode => {
      view = mode; renderReview(); computeChanges();
      return { total: chg.get("group").add, related: [...related], arrows: span.add.length };
    };
  `)(doc, records, class { observe() {} }, () => {});
  assert.equal(check("all").total, 12);
  assert.deepEqual(tabs.map((t) => t.span.textContent), [3, 2, 1]);
  assert.equal(tabs[1].dot.hidden, false);
  const api = check("api");
  assert.equal(api.total, 8);
  assert.equal(api.arrows, 1);
  assert.ok(api.related.includes("f:web"));
  assert.match(findings.innerHTML, /POST \/&lt;x&gt;/);
  const data = check("data");
  assert.equal(data.total, 1);
  assert.equal(data.arrows, 0);
  assert.match(findings.innerHTML, /Possible impact.*&lt;script&gt;/);
  assert.doesNotMatch(findings.innerHTML, /Shop.Read/);
});
