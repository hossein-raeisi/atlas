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

function project(t, extraFiles = {}) {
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
  for (const [file, body] of Object.entries(extraFiles)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    write(file, body);
  }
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
  return { render, model, pair, head };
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

test("data review keeps production changes and leaves supporting files in the full diff", (t) => {
  const support = {
    "README.md": "Run migrations at startup.",
    "local/verify-db.sh": "psql -c 'select count(*) from events'",
    "report_test.py": "assert total == 1",
    "tests/schema.sql": "CREATE TABLE fixture (id INT);",
    "tools/audit.py": "print(total)"
  };
  const { render, model, pair, head } = project(t, {
    ...support, "docs/deployed.sql": "CREATE TABLE deployed (id INT);"
  });
  model.dataRoles = { "docs/deployed.sql": "production", "tools/audit.py": "support" };
  for (const key of [pair, head]) {
    for (const file of Object.keys(support)) {
      model.dataChanges[key][file] = [{ kind: "flow", subject: "Check events", after: "Read events" }];
    }
  }
  for (const history of [render(), render("--no-diffs")]) {
    for (const revision of [history.comparison, history.commits.at(-1)]) {
      const files = new Map(revision.files.map(f => [f.p, f]));
      for (const file of Object.keys(support)) {
        assert.ok(files.has(file), file);
        assert.equal(files.get(file).review, undefined, file);
      }
      assert.equal(files.get("report.py").review[0].subject, "Events <unique>");
      assert.equal(files.get("docs/deployed.sql").review?.[0].subject,
        history.reviewMode === "notes" ? undefined : "deployed");
    }
  }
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

test("a removed SQL definition retains its former columns in one finding without defaults", () => {
  const before = `CREATE TABLE public.archive (
    id UUID PRIMARY KEY, owner INT REFERENCES users(id), label TEXT DEFAULT 'private'
  ); CREATE TABLE current_items (id INT);`;
  const [row, ...rest] = compareContracts("SQL", before, "CREATE TABLE current_items (id INT);");
  assert.equal(rest.length, 0);
  assert.equal(row.schema.table, "archive");
  assert.equal(row.schema.status, "D");
  assert.deepEqual(row.schema.removedColumns, [
    { n: "id", t: "uuid", k: "pk" }, { n: "owner", t: "int", k: "fk" }, { n: "label", t: "text", k: "" }
  ]);
  assert.doesNotMatch(JSON.stringify(row), /private/);
});

test("deleted SQL file shows a removed table only in the matching comparison and commit", (t) => {
  const { model, render } = project(t);
  Object.assign(model.root.children[0], { kind: "datastore", tables: true });
  const history = render();
  assert.equal(history.tableStore, "g");
  const viewer = fs.readFileSync(new URL("../skills/atlas/viewer.html", import.meta.url), "utf8");
  const check = new Function("H", `
    ${viewer.match(/^const esc = .*$/m)[0]}
    const D = { root: "w" }, live = false, sel = null, bandOf = new Map();
    const N = new Map([["g", { id:"g" }], ["t:current", { kind:"table" }]]);
    const kids = new Map([["g", ["t:current"]]]), chains = new Map([["g", ["w", "g"]]]);
    for (const c of [H.comparison, ...H.commits]) for (const f of c.files) {
      if (N.has(f.n)) continue;
      N.set(f.n, { id:f.n });
      chains.set(f.n, ["w", "g", f.n]);
    }
    let cur, view, chg, span, chgMax;
    const picked = () => cur ? [cur] : [], selectedChanges = c => c.files;
    ${viewer.slice(viewer.indexOf("const removedTables ="), viewer.indexOf("const fmtDay ="))}
    ${viewer.slice(viewer.indexOf("const wide ="), viewer.indexOf("function graph()"))}
    ${viewer.slice(viewer.indexOf("function tableHTML("), viewer.indexOf("function chgHTML("))}
    return (c, filter = "data") => {
      cur = c; view = filter;
      syncRemovedTables(); computeChanges();
      const id = "t:obsolete";
      return { children: kids.get("g"), html: mappedTable(id) ? tableHTML(N.get(id)) : "" };
    };
  `)(history);
  const head = { children: ["t:current"], html: "" };
  for (const revision of [history.comparison, history.commits.at(-1)]) {
    const removed = check(revision);
    assert.deepEqual(removed.children, ["t:current", "t:obsolete"]);
    assert.match(removed.html, /obsolete.*Removed.*marked D.*id.*int/);
    assert.deepEqual(check(revision, "api"), head);
    assert.deepEqual(check(revision, "all"), removed);
    assert.deepEqual(check(history.commits[0]), head);
    assert.deepEqual(check(null), head);
  }
});

test("maps forward ALTERs and highlights added, changed and dropped columns inside the existing table", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-columns-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const write = (p, text) => fs.writeFileSync(path.join(dir, p), text);
  git("init", "-q");
  git("config", "user.name", "Atlas");
  git("config", "user.email", "test@example.org");
  write("01.sql", "CREATE TABLE orders (id INT, buyer INT, state TEXT, owner TEXT, total INT, old_code TEXT);");
  write("02.down.sql", "ALTER TABLE orders DROP COLUMN buyer;");
  git("add", ".");
  git("commit", "-qm", "Initial columns");
  write("03.sql", `ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS tracking_id UUID,
    ALTER COLUMN total TYPE BIGINT, DROP COLUMN old_code;
    -- +goose Down
    ALTER TABLE orders DROP COLUMN tracking_id;`);
  git("add", ".");
  git("commit", "-qm", "Track deliveries");
  const head = git("rev-parse", "HEAD");
  write("03.sql", "ALTER TABLE orders ADD COLUMN local_edit TEXT;");
  write("model.json", JSON.stringify({ name: "Orders", root: { id: "w", name: "World", children: [
    { id: "db", name: "Database", kind: "datastore", tables: true, paths: ["**"] }
  ] }, dataChanges: { [head]: { "03.sql": [{ kind: "schema", subject: "orders.tracking_id", after: "UUID" }] } } }));
  const build = fileURLToPath(new URL("../skills/atlas/build.mjs", import.meta.url));
  execFileSync(process.execPath, [build, "model.json", "--repo", dir, "--base", "HEAD^", "--head", head], { cwd: dir });
  const html = fs.readFileSync(path.join(dir, "atlas.html"), "utf8");
  const data = JSON.parse(html.match(/const DATA=(.*?)<\/script>/s)[1]);
  const table = data.nodes.find((n) => n.id === "t:orders");
  assert.deepEqual(table.columns.map((c) => c.n), ["id", "buyer", "state", "owner", "total", "tracking_id"]);
  assert.equal(table.columns[4].t, "bigint");
  assert.equal(table.columns[5].t, "uuid");
  assert.ok(data.edges.some((e) => e.s === "f:03.sql" && e.t === table.id));
  const changes = rows(data.history.comparison).map((r) => r.schema);
  assert.deepEqual(changes, rows(data.history.commits[0]).map((r) => r.schema));
  assert.deepEqual(changes.map((c) => [c.column, c.status]), [["tracking_id", "A"], ["total", "M"], ["old_code", "D"]]);

  const viewer = fs.readFileSync(new URL("../skills/atlas/viewer.html", import.meta.url), "utf8");
  const render = new Function("table", "changes", `
    ${viewer.match(/^const esc = .*$/m)[0]}
    const tableChanges = new Map([[table.id, { columns: new Map(changes.map(c => [c.column, c])) }]]);
    ${viewer.slice(viewer.indexOf("const wide ="), viewer.indexOf("function graph()"))}
    ${viewer.slice(viewer.indexOf("function tableHTML("), viewer.indexOf("function chgHTML("))}
    const preview = tableHTML(table);
    wide.add(table.id);
    return [preview, tableHTML(table)];
  `);
  const [compact, full] = render(table, changes);
  assert.match(compact, /Modified.*marked M.*total.*marked A.*tracking_id.*marked D.*old_code.*3 more/);
  assert.doesNotMatch(compact, /buyer/);
  assert.match(full, /buyer.*tracking_id/);
  assert.doesNotMatch(full, /more/);
});

test("changing review filters replaces automatic expansion, leaving unrelated and manually opened groups alone", () => {
  const viewer = fs.readFileSync(new URL("../skills/atlas/viewer.html", import.meta.url), "utf8");
  const run = new Function(`
    const chains = new Map([
      ["api", ["root", "app", "handlers", "routes", "api"]], ["sql", ["root", "app", "db", "migrations", "sql"]],
      ["t:orders", ["root", "app", "db", "schema", "t:orders"]], ["client", ["root", "consumers", "client"]]
    ]);
    const initial = new Set(["root", "app"]);
    const N = chains, open = new Set([...initial, "manual"]), autoOpened = new Set();
    const related = new Set(["client"]), cur = {}, chg = new Map(), comparison = {}, pos = new Map();
    const busy = false, sel = null, tableChanges = new Map(), removedTables = new Set();
    let pendingExpansion, selected;
    const picked = () => [{ files: [{n:selected}] }], selectedChanges = c => c.files;
    const refresh = () => ({ then() {} }), fitAll = () => {};
    ${viewer.slice(viewer.indexOf("function changeParents("), viewer.indexOf('document.getElementById("openChg").onclick'))}
    return (file) => {
      selected = file;
      chg.clear();
      if (file) chg.set(file, {});
      tableChanges.clear();
      if (file === "sql") { tableChanges.set("t:orders", {}); chg.set("t:orders", {}); }
      openChanges(!!file);
      return [...open].sort();
    };
  `)();
  assert.deepEqual(run("api"), ["app", "handlers", "manual", "root"]);
  // Repeated expansion stops at the same level. Only the table path goes deeper.
  for (let i = 0; i < 2; i++) assert.deepEqual(run("sql"), ["app", "db", "manual", "root", "schema"]);
  assert.deepEqual(run("api"), ["app", "handlers", "manual", "root"]);
  assert.deepEqual(run(null), ["app", "manual", "root"]);
});

test("automatic expansion keeps sibling files, tables and edges visible in a changed group", () => {
  const viewer = fs.readFileSync(new URL("../skills/atlas/viewer.html", import.meta.url), "utf8");
  const layout = new Function("matches", "manual", `
    const D = { root: "root", edges: [
      { s: "migration", t: "orders", w: 3 },
      { s: "migration", t: "users", w: 3 },
      { s: "helper", t: "users", w: 3 }
    ] };
    const kids = new Map([["root", ["db", "web"]], ["db", ["migration", "helper", "users", "orders"]]]);
    const chains = new Map([["root", ["root"]], ["db", ["root", "db"]], ["web", ["root", "web"]]]);
    for (const id of kids.get("db")) chains.set(id, ["root", "db", id]);
    const N = new Map([...chains.keys()].map(id => [id, { id }]));
    const open = new Set(["root", "db"]), autoOpened = new Set(manual ? [] : ["db"]);
    const chg = new Set(["db", ...matches]), size = () => [100, 100];
    ${viewer.slice(viewer.indexOf("const canOpen ="), viewer.indexOf("const rep ="))}
    ${viewer.slice(viewer.indexOf("function graph()"), viewer.indexOf("const world = document"))}
    const g = graph();
    const db = g.children.find(c => c.id === "db");
    return { overview: g.children.map(c => c.id), children: db.children.map(c => c.id),
      edges: db.edges.map(e => e.id), helperVisible: visible("helper") };
  `);
  assert.deepEqual(layout(["migration", "orders"], false), {
    overview: ["db", "web"], children: ["migration", "helper", "users", "orders"],
    edges: ["migration>orders", "migration>users", "helper>users"], helperVisible: true
  });
  assert.deepEqual(layout(["helper"], false), layout(["helper"], true));
  assert.deepEqual(layout(["migration", "orders"], true).children, ["migration", "helper", "users", "orders"]);
});
