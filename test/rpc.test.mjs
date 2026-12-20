import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { rpcGraph } from "../skills/atlas/rpc.mjs";

function build(overrides = {}) {
  const nodes = new Map([["api", { id: "api", depth: 2 }]]);
  const edges = [];
  const descriptor = { file: [
    { package: "svc", service: [{ name: "Catalog", method: [
      { name: "Find", inputType: ".svc.Request", outputType: ".shared.Page" }
    ] }], messageType: [
      { name: "Request", field: [
        { name: "max_count", jsonName: "maxCount", type: "TYPE_INT32", proto3Optional: true },
        { name: "states", type: "TYPE_MESSAGE", typeName: ".svc.Request.Entry", label: "LABEL_REPEATED" }
      ], nestedType: [{ name: "Entry", options: { mapEntry: true }, field: [
        { type: "TYPE_STRING" }, { type: "TYPE_ENUM", typeName: ".shared.Status" }
      ] }] }
    ] },
    { package: "shared", messageType: [
      { name: "Page", field: [{ name: "next", type: "TYPE_MESSAGE", typeName: ".shared.Page", label: "LABEL_REPEATED" }] },
      { name: "Unused" }
    ], enumType: [{ name: "Status", value: [{ name: "DRAFT", number: 0 }] }] }
  ] };
  const schemas = rpcGraph([{ parent: "api", service: "svc.Catalog", descriptor, handler: "route.go",
    methods: { Find: { implementation: "read.go" } }, ...overrides }], nodes,
    new Set(["route.go", "read.go"]), (...args) => edges.push(args));
  return { nodes, edges, types: schemas[0].types };
}

test("RPC nodes retain nested types and links without expanding cycles or unrelated messages", () => {
  const { nodes, edges, types } = build();
  const id = "rpc:svc.Catalog/Find";
  assert.equal(nodes.get(id).parent, "api");
  assert.equal(nodes.get(id).response, ".shared.Page");
  assert.deepEqual(edges, [["f:route.go", id, "routes"], [id, "f:read.go", "calls"]]);
  assert.deepEqual(types[".svc.Request"].map(f => f.type), ["optional int32", "map<string, Status>"]);
  assert.equal(types[".svc.Request"][0].json, "maxCount");
  assert.equal(types[".shared.Page"][0].type, "Page[]");
  assert.equal(types[".shared.Status"][0].type, "0");
  assert.equal(types[".shared.Unused"], undefined);
});

test("RPC comparisons follow nested fields and distinguish additions from reordered fields", () => {
  const descriptor = (before) => ({ file: [{ package: "svc",
    service: [{ name: "Catalog", method: ["Find", "List", before ? "Gone" : "New"].map(name =>
      ({ name, inputType: ".svc.Input", outputType: name === "Find" ? ".svc.Result" : ".svc.Input" })) }],
    messageType: [
      { name: "Input", field: (before ? [1, 2] : [2, 1]).map(number =>
        ({ name: "f" + number, number, type: "TYPE_INT32" })) },
      { name: "Result", field: [{ name: "details", number: 1, type: "TYPE_MESSAGE", typeName: ".svc.Data" }] },
      { name: "Data", field: before ? [] : [{ name: "value", number: 1, type: "TYPE_STRING" }] }
    ] }] });
  const nodes = new Map([["api", { id: "api", depth: 1 }]]);
  const [s] = rpcGraph([{ service: "svc.Catalog", parent: "api",
    descriptor: descriptor(false), baseDescriptor: descriptor(true) }], nodes);
  assert.equal(nodes.get("rpc:svc.Catalog/Find").change, "Changed");
  assert.equal(nodes.get("rpc:svc.Catalog/List").change, undefined);
  assert.equal(nodes.get("rpc:svc.Catalog/New").change, "Added");
  assert.deepEqual(s.base.removed, ["Gone"]);
  assert.equal(s.types[".svc.Data"][0].change, "Added");
  assert.deepEqual(s.base.types[".svc.Data"], []);
});

test("bad references fail the RPC build explicitly", () => {
  assert.throws(() => build({ service: "svc.Absent" }), /Service missing/);
  assert.throws(() => build({ methods: { Missing: {} } }), /Unknown RPC methods/);
  assert.throws(() => build({ handler: "wrong.go" }), /Unknown RPC file/);
  assert.throws(() => build({ parent: "unknown" }), /Unknown RPC parent/);
});

test("collapsing an RPC into its service never promotes local calls to transport edges", () => {
  const viewer = fs.readFileSync(new URL("../skills/atlas/viewer.html", import.meta.url), "utf8");
  const visible = new Function("D", `
    const rep = id => id === "rpc:Catalog/Find" || id === "handler" ? "server" : id;
    const pos = new Set(["browser", "server", "records"]);
    const chains = new Map([...pos].map(id => [id, ["root", id]]));
    ${viewer.slice(viewer.indexOf("function visibleEdges()"), viewer.indexOf("function side("))}
    return visibleEdges();
  `);
  const id = "rpc:Catalog/Find";
  const edges = visible({ edges: [
    { s: "browser", t: "handler", w: 1, l: ["Connect"], contracts: [{ id, label: "Connect" }] },
    { s: "handler", t: id, w: 1, l: ["routes"] },
    { s: id, t: "records", w: 1, l: ["calls"] },
    { s: "handler", t: "records", w: 1, l: ["Go call"] }
  ] });
  assert.equal(edges.length, 2);
  assert.deepEqual(edges.find(e => e.a === "browser").methods, [{ id, label: "Connect", from: "browser" }]);
  assert.equal(edges.find(e => e.a === "records").methods, undefined);
});

test("communication links retain the methods of each protocol when endpoints coincide", t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-rpc-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const rpc = name => "rpc:Catalog/" + name;
  const model = {
    name: "Bookshop", root: { id: "world", name: "Shop", children: [
      { id: "browser", name: "Browser" }, { id: "server", name: "Server" }
    ] },
    rpcServices: [{ parent: "server", service: "Catalog", descriptor: { file: [{
      messageType: [{ name: "Empty" }], service: [{ name: "Catalog",
        method: ["Find", "Login"].map(name => ({ name, inputType: ".Empty", outputType: ".Empty" })) }]
    }] } }],
    links: [
      { from: "browser", to: "server", label: "Connect", rpcs: [rpc("Find")] },
      { from: "browser", to: "server", label: "Private", rpcs: [rpc("Login")] }
    ]
  };
  const build = fileURLToPath(new URL("../skills/atlas/build.mjs", import.meta.url));
  const input = path.join(repo, "model.json"), out = path.join(repo, "atlas.html");
  function compile() {
    fs.writeFileSync(input, JSON.stringify(model));
    execFileSync(process.execPath, [build, input, "--repo", repo, "--no-history", "--out", out], { stdio: "pipe" });
    return JSON.parse(fs.readFileSync(out, "utf8").match(/const DATA=(.*?)<\/script>/s)[1]);
  }
  const data = compile();
  assert.deepEqual(data.edges[0].contracts, [
    { id: rpc("Find"), label: "Connect" }, { id: rpc("Login"), label: "Private" }
  ]);
  model.links[1].rpcs = [rpc("Unknown")];
  assert.throws(compile, /Unknown RPC on link/);
});

test("only explicit request-to-column mappings create a write edge", t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-flow-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const build = fileURLToPath(new URL("../skills/atlas/build.mjs", import.meta.url));
  const input = path.join(repo, "model.json"), out = path.join(repo, "atlas.html");
  fs.writeFileSync(path.join(repo, "orders.go"), "package shop\n");
  fs.writeFileSync(path.join(repo, "schema.sql"), "CREATE TABLE orders (id int PRIMARY KEY, note text);");
  fs.writeFileSync(path.join(repo, "insert.sql"), "INSERT INTO orders (note) VALUES ($1);");
  const descriptor = field => ({ file: [{ package: "shop", service: [{ name: "Orders",
    method: [{ name: "Create", inputType: ".shop.Input", outputType: ".shop.Empty" }] }],
    messageType: [{ name: "Input", field }, { name: "Empty" }] }] });
  const model = {
    name: "Shop", extensions: [".go", ".sql"], root: { id: "world", name: "Shop", children: [
      { id: "api", name: "Orders", paths: ["orders.go", "insert.sql"] },
      { id: "db", name: "Storage", kind: "datastore", tables: true, paths: ["schema.sql"] }
    ] },
    rpcServices: [{ parent: "api", service: "shop.Orders",
      descriptor: descriptor([{ name: "gift_note", number: 3, type: "TYPE_STRING" }]),
      baseDescriptor: descriptor([]), methods: { Create: { implementation: "orders.go" } } }]
  };
  function compile(flow) {
    fs.writeFileSync(input, JSON.stringify({ ...model, rpcFlows: flow && [flow] }));
    execFileSync(process.execPath, [build, input, "--repo", repo, "--no-history", "--out", out], { stdio: "pipe" });
    return JSON.parse(fs.readFileSync(out, "utf8").match(/const DATA=(.*?)<\/script>/s)[1]);
  }
  const flow = { rpc: "rpc:shop.Orders/Create", field: "gift_note", table: "orders", column: "note",
    binding: "GiftNote", query: "insert.sql", migration: "schema.sql",
    before: { summary: "No gift note", columnType: null } };
  assert.equal(compile().edges.some(e => e.flow), false);
  const data = compile(flow);
  assert.deepEqual(data.rpcFlows, [flow]);
  const write = data.edges.find(e => e.flow);
  assert.equal(write.s, "f:insert.sql");
  assert.equal(write.t, "t:orders");
  assert.equal(write.contracts, undefined);
  assert.throws(() => compile({ ...flow, rpc: "rpc:shop.Orders/Missing" }), /Unknown flow RPC/);
  assert.throws(() => compile({ ...flow, field: "note" }), /Unknown request field/);
  assert.throws(() => compile({ ...flow, column: "gift_note" }), /Unknown flow column/);
  assert.throws(() => compile({ ...flow, query: "absent.sql" }), /Unknown flow file/);
  assert.throws(() => compile({ ...flow, before: {} }), /Before flow needs/);
});
