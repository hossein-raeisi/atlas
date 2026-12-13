// Cache pinned public browser assets. No repository or chat data is sent.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function asset(pkg, version, name, digest) {
  const dir = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "atlas", pkg + "-" + version);
  const dest = path.join(dir, path.basename(name));
  const valid = (buf) => createHash("sha256").update(buf).digest("hex") === digest;
  try {
    const buf = await fs.readFile(dest);
    if (valid(buf)) return buf.toString();
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  const url = `https://cdn.jsdelivr.net/npm/${pkg}@${version}/${name}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Cannot cache ${url}: HTTP ${response.status}`);
  const buf = Buffer.from(await response.arrayBuffer());
  if (!valid(buf)) throw new Error("Unexpected checksum for " + name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(dest, buf);
  return buf.toString();
}

export async function offlineViewer(template) {
  const version = "0.9.3";
  const [elk, license] = await Promise.all([
    asset("elkjs", version, "lib/elk.bundled.js", "b0745abd7f23cd91690a1587e377edbe19fd7233c783300290936720546216d4"),
    asset("elkjs", version, "LICENSE.md", "89591d4578fb1ebd91501312a3d25f021bd865a2e436641c1cf7b1bc7e3c1617"),
  ]);
  const notice = `elkjs ${version} • https://github.com/kieler/elkjs • https://github.com/eclipse-elk/elk\n${license}`;
  return template.replace(/^<link [^>]*fonts\.googleapis\.com[^>]*>$/gm, "")
    .replace(/<script src="[^"]+elk\.bundled\.js"><\/script>/, () =>
      `<!-- ${notice.replaceAll("--", "- -")} -->\n<script>${elk}</script>`);
}

// Only the loopback page has Ask Codex. Keep the standalone export independent of this download.
export async function withChatMarkdown(template) {
  const version = "15.0.3";
  const [script, license] = await Promise.all([
    asset("markdown-it", version, "dist/browser/markdown-it.umd.min.js", "391f2aa638e75e6c7859d0a5c5650ef0956722a45998f17e05b83bc655778e1e"),
    asset("markdown-it", version, "LICENSE", "792c48c5a849a15fdf9e37e8bcf9e6d1dd13b32b46c642a748a0a46a9919d473"),
  ]);
  const js = script.replace(/^\/\/# sourceMappingURL=.*$/m, "");
  return template.replace("</head>", () =>
    `<!-- markdown-it ${version}\n${license.replaceAll("--", "- -")} -->\n<script>${js}</script>\n</head>`);
}
