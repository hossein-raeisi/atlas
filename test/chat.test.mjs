// Exercise the loopback viewer with an in-memory Codex process, without a login or model calls.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import test from "node:test";
import { serve } from "../skills/atlas/chat.mjs";

async function viewer(t, sandbox = "readOnly") {
  const launches = [], calls = [], events = new EventEmitter();
  function launch(...args) {
    launches.push(args);
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
    proc.kill = () => proc.stdout.end();
    const send = (msg) => proc.stdout.write(JSON.stringify(msg) + "\n");
    createInterface({ input: proc.stdin }).on("line", (line) => {
      const msg = JSON.parse(line), { method, id, params } = msg;
      calls.push(msg);
      const reply = (result) => send({ id, result });
      const emit = (method, data) => send({ method, params: { threadId: "local", ...data } });
      if (method === "initialize") reply({});
      if (method === "thread/start") reply({ thread: { id: "local" }, sandbox: { type: sandbox }, approvalPolicy: "never" });
      if (method === "turn/start") {
        reply({ turn: { id } });
        const text = params.input[0].text;
        if (text.endsWith("fail")) {
          emit("turn/completed", { turn: { id, status: "failed", error: { message: "Try later" } } });
          return;
        }
        emit("item/agentMessage/delta", { threadId: "other", turnId: id, itemId: "x", delta: "unrelated" });
        emit("item/agentMessage/delta", { turnId: id, itemId: "x", delta: "Hello" });
        if (text.endsWith("wait")) return;
        emit("item/agentMessage/delta", { turnId: id, itemId: "x", delta: " map" });
        emit("item/completed", { turnId: id, item: { type: "agentMessage", id: "x", text: "Hello map" } });
        emit("turn/completed", { turn: { id, status: "completed" } });
      }
      if (method === "turn/interrupt") {
        reply({});
        emit("turn/completed", { turn: { id: params.turnId, status: "interrupted" } });
        events.emit("stopped");
      }
    });
    return proc;
  }
  const { url, stop } = await serve("<html>map</html>", process.cwd(), launch);
  t.after(stop);
  const chat = randomUUID(), origin = new URL(url).origin;
  const post = (question, extra = {}, options = {}) => fetch(url + "ask", {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ chat, question, context: "Path: lib.js", ...extra }), ...options,
  });
  return { url, launches, calls, post, events };
}

const messages = async (response) => (await response.text()).trim().split("\n").map(JSON.parse);

test("only the private page and same-origin JSON questions are served", async (t) => {
  const { url, launches, post } = await viewer(t);
  assert.equal(new URL(url).hostname, "127.0.0.1");
  const page = await fetch(url);
  assert.equal(await page.text(), "<html>map</html>");
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.equal((await fetch(url + "index.json")).status, 404);
  assert.equal((await post("hi", {}, { headers: { origin: "https://example.org", "content-type": "application/json" } })).status, 403);
  assert.equal((await post("hi", {}, { body: "{" })).status, 400);
  assert.equal((await post(" ")).status, 400);
  assert.equal((await post("hi", { context: "a".repeat(90001) })).status, 400);
  assert.equal(launches.length, 0);
});

test("streams answers once, reuses a read-only thread and isolates tabs", async (t) => {
  const { launches, calls, post } = await viewer(t);
  const answer = [{ text: "Hello" }, { text: " map" }, { done: true }];
  assert.deepEqual(await messages(await post("why?", { cwd: "/", sandbox: "workspace-write" })), [{ fresh: true }, ...answer]);
  assert.deepEqual(await messages(await post("follow up")), answer);
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].slice(0, 2), ["codex", ["app-server", "--listen", "stdio://"]]);
  assert.deepEqual(calls.map((c) => c.method), ["initialize", "initialized", "thread/start", "turn/start", "turn/start"]);
  const options = calls[2].params;
  assert.equal(options.cwd, process.cwd());
  assert.equal(options.ephemeral, true);
  assert.equal(options.approvalPolicy, "never");
  assert.equal(options.sandbox, "read-only");
  assert.match(calls[3].params.input[0].text, /Path: lib.js.*why\?/s);
  assert.equal(calls[4].params.threadId, "local");
  assert.deepEqual(await messages(await post("fail")), [{ error: "Try later" }]);
  await messages(await post("another", { chat: randomUUID() }));
  assert.equal(launches.length, 2);
});

test("declines to start a turn if the CLI did not grant read-only mode", async (t) => {
  const { calls, post } = await viewer(t, "workspaceWrite");
  assert.match((await messages(await post("hi"))).at(-1).error, /read-only/);
  assert.equal(calls.length, 3);
});

test("stopping an answer interrupts the active turn and allows follow-ups", { timeout: 5000 }, async (t) => {
  const { post, events, launches } = await viewer(t);
  const ctrl = new AbortController();
  const response = await post("wait", {}, { signal: ctrl.signal });
  const reader = response.body.getReader();
  let text = "";
  while (!text.includes("Hello")) text += Buffer.from((await reader.read()).value);
  assert.equal((await post("overlap")).status, 409);
  const stopped = once(events, "stopped");
  ctrl.abort();
  await stopped;
  assert.deepEqual((await messages(await post("again"))).at(-1), { done: true });
  assert.equal(launches.length, 1);
});
