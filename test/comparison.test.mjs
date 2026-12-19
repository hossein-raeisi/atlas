import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const build = fileURLToPath(new URL("../skills/atlas/build.mjs", import.meta.url));

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-comparison-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  const write = (file, text) => fs.writeFileSync(path.join(repo, file), text);
  const commit = (subject) => {
    git("add", "-A");
    git("commit", "-qm", subject);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  git("config", "user.name", "Atlas");
  git("config", "user.email", "test@example.org");
  write("index.js", "export const value = 1;\n");
  write("lib.js", "export const n = 7;\n");
  write(".ci.yml", "build: true\n");
  write("obsolete.md", "retire this\n");
  write("private.txt", "old\n");
  const base = commit("baseline");
  write("index.js", "export const interim = 2;\n");
  write("Dockerfile", "FROM scratch\n");
  write("notes.txt", "temporary\n");
  commit("try a change");
  write("index.js", "import { n } from './lib.js';\nexport const value = n;\n");
  write("private.txt", "excluded patch\n");
  git("rm", "-q", "obsolete.md", "notes.txt");
  git("mv", ".ci.yml", "build config.yml");
  const head = commit("finish");
  git("checkout", "-q", "--detach", base);
  write("index.js", "local edit\n");
  write("untracked.py", "local only\n");
  const model = path.join(dir, "model.json"), output = path.join(dir, "atlas.html");
  fs.writeFileSync(model, JSON.stringify({ name: "Demo", exclude: ["private.txt"], root: {
    id: "root", name: "World", children: [{ id: "files", name: "App", paths: ["**"] }]
  } }));
  function render(...args) {
    execFileSync(process.execPath, [build, model, "--repo", repo, "--out", output, "--head", head, ...args], { stdio: "pipe" });
    const html = fs.readFileSync(output, "utf8");
    return JSON.parse(html.match(/const DATA=(.*?)<\/script>/s)[1]);
  }
  return { dir, repo, git, base, head, render };
}

test("the full head and the exact net diff are independent of the working tree and timeline length", (t) => {
  const { repo, git, base, head, render } = project(t);
  const before = git("status", "--porcelain");
  const title = "Change totals <draft> & notes";
  const data = render("--base", base, "--label", "PR #7", "--title", title, "--description", "A small update.",
    "--url", "https://example.org/project/pull/7", "--commits", "1");
  assert.deepEqual(data.nodes.filter((n) => n.kind === "file").map((n) => n.path).sort(),
    ["Dockerfile", "build config.yml", "index.js", "lib.js"]);
  assert.ok(data.edges.some((e) => e.s === "f:index.js" && e.t === "f:lib.js"));
  const { comparison, commits, turns, patches } = data.history;
  assert.deepEqual(commits.map((c) => c.h), [head]);
  assert.equal(comparison.base, base);
  assert.equal(comparison.head, head);
  assert.equal(comparison.title, title);
  assert.equal(comparison.description, "A small update.");
  assert.equal(comparison.url, "https://example.org/project/pull/7");
  assert.equal(comparison.s, "PR #7");
  assert.equal(comparison.out, 1);
  assert.equal(comparison.files.length, 4);
  assert.deepEqual(comparison.files.find((f) => f.p === "index.js"),
    { p: "index.js", n: "f:index.js", add: 2, del: 1, st: "M", line: 1 });
  assert.equal(comparison.files.find((f) => f.p === "obsolete.md").st, "D");
  assert.equal(comparison.files.find((f) => f.p === "build config.yml").from, ".ci.yml");
  assert.deepEqual(comparison.edges.add, [["f:index.js", "f:lib.js"]]);
  assert.match(patches.comparison["index.js"], /-export const value = 1;/);
  assert.doesNotMatch(patches.comparison["index.js"], /interim/);
  assert.match(patches[head]["index.js"], /interim/);
  assert.doesNotMatch(JSON.stringify(data), /excluded patch|local edit|untracked.py/);
  assert.deepEqual(turns, []);
  assert.equal(data.source, null);
  assert.equal(data.history.repoPath, undefined);
  assert.equal(fs.existsSync(path.join(repo, ".git", "atlas", "enabled")), false);
  assert.equal(git("rev-parse", "HEAD"), base);
  assert.equal(git("status", "--porcelain"), before);
});

test("no-diffs preserves the selection and writes no patch or source sidecars", (t) => {
  const { dir, base, render } = project(t);
  const data = render("--base", base, "--no-diffs");
  assert.equal(data.history.commits.length, 2);
  assert.equal(data.history.comparison.files.length, 4);
  assert.equal(data.history.patches, undefined);
  assert.equal(data.history.diffs, null);
  assert.equal(fs.existsSync(path.join(dir, "diffs.json")), false);
  assert.equal(fs.existsSync(path.join(dir, "source.json")), false);
});

test("empty and missing comparisons never fall back to the checkout", (t) => {
  const { head, render } = project(t);
  const data = render("--base", head);
  assert.deepEqual(data.history.comparison.files, []);
  assert.deepEqual(data.history.commits, []);
  assert.throws(() => render("--base", "no-such-revision"), /Cannot resolve commit/);
  assert.throws(() => render("--base"), /Missing value/);
});

test("a stale model keeps new paths visible in the head and the comparison", (t) => {
  const { dir, base, render } = project(t);
  const name = path.join(dir, "model.json");
  const model = JSON.parse(fs.readFileSync(name));
  model.root.children[0].paths = ["*.js"];
  fs.writeFileSync(name, JSON.stringify(model));
  const data = render("--base", base);
  const file = data.nodes.find((n) => n.path === "Dockerfile");
  assert.equal(data.nodes.find((n) => n.id === file.parent).name, "Other files");
  assert.ok(data.history.comparison.files.some((f) => f.n === file.id));
});

test("change notes follow exact paths and revisions even when patches are omitted", (t) => {
  const { dir, base, head, render } = project(t);
  const file = path.join(dir, "model.json");
  const model = JSON.parse(fs.readFileSync(file));
  model.notes = { "index.js": "Exports the current value." };
  model.changeNotes = {
    [base + ".." + head]: {
      "index.js": "  Uses the shared value <n>.  ",
      "obsolete.md": "Removes obsolete instructions.",
      "build config.yml": "Renames the CI configuration.",
      "private.txt": "excluded note",
      "lib.js": "unchanged note",
      "Dockerfile": "  ",
    },
    [head]: { "index.js": "Replaces the temporary export.", "notes.txt": "Removes temporary notes." },
    [head + ".." + base]: { "index.js": "stale note" },
  };
  fs.writeFileSync(file, JSON.stringify(model));
  const data = render("--base", base, "--no-diffs");
  const { comparison, commits } = data.history;
  const note = (c, path) => c.files.find((f) => f.p === path).change;
  assert.equal(note(comparison, "index.js"), "Uses the shared value <n>.");
  assert.equal(note(comparison, "obsolete.md"), "Removes obsolete instructions.");
  assert.equal(note(comparison, "build config.yml"), "Renames the CI configuration.");
  assert.equal(note(comparison, "Dockerfile"), undefined);
  assert.equal(note(commits[0], "index.js"), undefined);
  assert.equal(note(commits[1], "index.js"), "Replaces the temporary export.");
  assert.equal(note(commits[1], "notes.txt"), "Removes temporary notes.");
  assert.equal(data.nodes.find((n) => n.path === "index.js").summary, model.notes["index.js"]);
  assert.doesNotMatch(JSON.stringify(data), /excluded note|unchanged note|stale note/);
  assert.equal(note(render("--base", commits[0].h).history.comparison, "index.js"), undefined);
});

test("the diff card shows each commit’s note before its patch and falls back without patches", async () => {
  const viewer = fs.readFileSync(new URL("../skills/atlas/viewer.html", import.meta.url), "utf8");
  const body = { scrollTo() {} };
  const changes = [
    { h: "one", sh: "one", s: "First", files: [{ p: "a", change: "Adds <search>." }] },
    { h: "two", sh: "two", s: "Second", files: [{ p: "a", change: "Limits the results." }] },
  ];
  const env = {
    document: { getElementById: (id) => id === "diffB" ? body : { style: {} } },
    diffBox: { dataset: {}, classList: { add() {} } }, diffPrompt: {}, question: {}, copyStatus: {},
    cur: {}, H: {}, live: false, matchesView: () => true, picked: () => changes,
  };
  const show = new Function(...Object.keys(env), "loadDiffs", `
    ${viewer.match(/^const esc = .*$/m)[0]}
    ${viewer.slice(viewer.indexOf("function selectedFile("), viewer.indexOf('document.getElementById("diffX").onclick'))}
    return showDiff("a");
  `);
  await show(...Object.values(env), () => ({ one: { a: "+firstPatch" }, two: { a: "+secondPatch" } }));
  assert.match(body.innerHTML, /Adds &lt;search&gt;\..*firstPatch.*Limits the results\..*secondPatch/s);
  changes[1].files[0] = { p: "a", st: "R", from: "old", add: 1, del: 2 };
  await show(...Object.values(env), () => null);
  assert.match(body.innerHTML, /Adds &lt;search&gt;\..*Renamed from old.*1 line added, 2 lines removed/s);
});
