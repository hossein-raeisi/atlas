// Consume JSON FileDescriptorSets (buf build --as-file-descriptor-set).
// Index by qualified name. Preserve references rather than unfolding recursive types.
function contract(name, descriptor) {
  const definitions = new Map(), types = Object.create(null);
  function index(scope, messages, enums) {
    for (const m of messages || []) {
      const name = scope + "." + m.name;
      definitions.set(name, m);
      index(name, m.nestedType, m.enumType);
    }
    for (const e of enums || []) definitions.set(scope + "." + e.name, e);
  }
  let service;
  for (const file of descriptor.file) {
    index(file.package ? "." + file.package : "", file.messageType, file.enumType);
    for (const s of file.service || []) {
      if ([file.package, s.name].filter(Boolean).join(".") === name) service = s;
    }
  }
  if (!service) throw new Error("Service missing from descriptor: " + name);
  function include(ref) {
    if (types[ref]) return;
    const d = definitions.get(ref);
    if (!d) throw new Error("Missing RPC type: " + ref);
    const rows = types[ref] = [];
    for (const v of d.value || []) rows.push({ name: v.name, type: String(v.number ?? 0) });
    for (const f of d.field || []) {
      const entry = definitions.get(f.typeName);
      const map = entry?.options?.mapEntry;
      const value = map ? entry.field[1] : f;
      const scalar = (field) => field.type.slice(5).toLowerCase();
      const type = value.typeName?.split(".").pop() || scalar(value);
      if (value.typeName) include(value.typeName);
      const label = map ? "map<" + scalar(entry.field[0]) + ", " + type + ">"
        : (f.proto3Optional ? "optional " : f.label === "LABEL_REQUIRED" ? "required " : "") +
          type + (f.label === "LABEL_REPEATED" ? "[]" : "");
      rows.push({ name: f.name, json: f.jsonName, type: label, ref: value.typeName, tag: f.number });
    }
  }
  const methods = new Map();
  for (const m of service.method || []) {
    include(m.inputType);
    include(m.outputType);
    methods.set(m.name, { request: m.inputType, response: m.outputType,
      clientStream: !!m.clientStreaming, serverStream: !!m.serverStreaming });
  }
  return { types, methods };
}

// Compare only the fields reachable from each RPC. Look up protobuf fields by
// tag and enum values by name, so reordering declarations produces no churn.
function changes(head, base) {
  const touched = new Set();
  for (const [ref, rows] of Object.entries(head.types)) {
    const key = f => f.tag ?? f.name;
    const old = new Map((base.types[ref] || []).map(f => [key(f), f]));
    for (const row of rows) {
      const prev = old.get(key(row));
      if (!prev || JSON.stringify(row) !== JSON.stringify(prev)) {
        row.change = prev ? "Changed" : "Added";
        touched.add(ref);
      }
      old.delete(key(row));
    }
    if (old.size) touched.add(ref);
  }
  function affected(ref, seen) {
    if (seen.has(ref)) return false;
    seen.add(ref);
    return touched.has(ref) || head.types[ref].some(f => f.ref && affected(f.ref, seen));
  }
  for (const [name, method] of head.methods) {
    const before = base.methods.get(name);
    if (!before) method.change = "Added";
    else if (JSON.stringify(method) !== JSON.stringify(before) ||
             affected(method.request, new Set()) || affected(method.response, new Set())) {
      method.change = "Changed";
      method.before = before;
    }
  }
  return [...base.methods.keys()].filter(name => !head.methods.has(name));
}

export function rpcGraph(services, nodes, files, addEdge) {
  const schemas = [];
  for (const spec of services) {
    const parent = nodes.get(spec.parent);
    if (!parent) throw new Error("Unknown RPC parent: " + spec.parent);
    const head = contract(spec.service, spec.descriptor);
    const base = spec.baseDescriptor && contract(spec.service, spec.baseDescriptor);
    const removed = base && changes(head, base);
    const schema = schemas.length;
    schemas.push({ name: spec.service, version: spec.version, types: head.types,
      base: base && { version: spec.baseVersion, types: base.types, removed } });
    const unknown = new Set(Object.keys(spec.methods || {}));
    for (const [name, method] of head.methods) {
      unknown.delete(name);
      const info = spec.methods?.[name] || {};
      const id = "rpc:" + spec.service + "/" + name;
      if (nodes.has(id)) throw new Error("Duplicate RPC: " + id);
      nodes.set(id, { id, kind: "rpc", parent: parent.id, depth: parent.depth + 1,
        name, summary: info.summary || "", access: info.access, schema, ...method,
        implementation: info.implementation });
      for (const [file, inbound] of [[info.handler || spec.handler, true], [info.implementation, false]]) {
        if (!file) continue;
        if (!files.has(file)) throw new Error("Unknown RPC file: " + file);
        if (inbound) addEdge("f:" + file, id, "routes");
        else if (file !== (info.handler || spec.handler)) addEdge(id, "f:" + file, "calls");
      }
    }
    if (unknown.size) throw new Error("Unknown RPC methods: " + [...unknown].join(", "));
  }
  return schemas;
}

// Require an explicit, code-verified request → write mapping. Field names
// alone cannot tell us which table a handler updates.
export function fieldFlows(flows, schemas, nodes, addEdge) {
  return flows.map(({ rpc, field, binding, table, column, query, migration, dependency, summary, before }) => {
    const method = nodes.get(rpc);
    if (method?.kind !== "rpc") throw new Error("Unknown flow RPC: " + rpc);
    const schema = schemas[method.schema];
    if (!schema.types[method.request].some(f => f.name === field))
      throw new Error("Unknown request field: " + rpc + "." + field);
    const target = nodes.get("t:" + table);
    if (!target?.columns?.some(c => c.n === column))
      throw new Error("Unknown flow column: " + table + "." + column);
    if (!method.implementation || !binding || !query)
      throw new Error("Field flow needs an implementation, binding and query: " + rpc);
    for (const path of [method.implementation, query, migration, dependency].filter(Boolean)) {
      if (nodes.get("f:" + path)?.kind !== "file") throw new Error("Unknown flow file: " + path);
    }
    if (before && (!schema.base || !before.summary ||
        !(before.columnType === null || typeof before.columnType === "string")))
      throw new Error("Before flow needs a base descriptor, summary and columnType: " + rpc);
    addEdge("f:" + query, target.id, "write", 10).flow = true;
    return { rpc, field, binding, table, column, query, migration, dependency, summary,
      before: before && { summary: before.summary, columnType: before.columnType } };
  });
}
