# Atlas

**See a codebase as boxes you open in place, and see what changed.**

Use [`$atlas` in Codex](#codex) or `/atlas` in Claude Code. The agent reads the repository and groups files by what they *do*,
then a builder adds the facts (real imports, database tables, outside services, git history). The result is a
single interactive page: the app as one box, which opens into frontend / backend / database, then meaningful
groups, then files.

![Opening the app, then the server, then one group](docs/drill.gif)

## What you can do

**Drill down.** Double-click a box to open it in place. Arrows attach to the deepest open box, and arrows
leaving an open box merge at a gateway dot on its border, labelled with how they talk (HTTPS, SQL, actions).
Hover for one line about any box. Drag a top-level box anywhere on the canvas, even past the original edges.
**Fit** includes moved boxes. **Tidy** clears manual positions. Positions persist in this browser for the same origin.

**See the database.** The datastore holds the real tables: columns, primary and foreign keys, and arrows from
the code that uses each table. Reads Drizzle, JPA `@Entity`, SQL `CREATE TABLE` and Prisma.
Rust code links to its tables through SeaORM `table_name` and SQL in strings.

![Database box with tables and foreign keys](docs/tables.png)

**See what changed.** A timeline of recent commits runs along the bottom. Pick a commit, or drag across several,
and the boxes that changed light up with `+added −removed` counts, brighter for bigger changes. New arrows show
in green, removed ones dashed. "Open changes" opens just the boxes needed to show the changed files.

![Picking a commit, opening the changes, reading a diff](docs/history.gif)

![A range of five commits, one level open](docs/range.png)

**See what Claude did.** With the plugin installed, every Claude turn that changes code becomes a mark on a
second, purple row above the commits, labelled with what you asked. Pick one (or drag across several) to see what
Claude touched, including work that isn't committed yet, edits made from the shell, and new arrows. The page
rebuilds itself after each turn. Your prompts stay inside `.git/atlas/`, so they're never committed or pushed.

**Read the diff when you want it.** Diffs stay hidden until you ask. Double-click a changed file to see its diff,
then open it in your editor at the changed line (VS Code by default; set `editorUrl` in the model), copy the
`git` command, or ask Claude about it. `"editorUrl": ""` hides that button and keeps your local path out of the page.

![Diff card for one file](docs/diff.png)

**Ask Claude.** Right-click any box: *Explain this*, *How does it connect?*, *What's risky here?*, or your own
question. On changed boxes: *Explain this change*. Claude reads the code under the box you ask about, within limits: about 60 KB per
question (whole files for the most connected, outlines for the rest), with secret-looking values masked. Anyone you
share the page with can read that code too. Build with `--no-source` to leave it out. Asking inside the page works when it's published as a
Claude artifact (`/atlas` does this for you); anywhere else, "Copy for Claude Code" gives you a prompt to paste.

**Keep it local.** `/atlas` publishes the page as a private Claude artifact. The published copy holds the code for Ask,
the diffs and your prompts on the Claude row, but never your local folder path. To keep everything on your machine, run
`/atlas local` or set `"publish": false` in `.atlas/model.json`: you get the path to `atlas.html` instead.

## Codex

Use Git, Node.js 20 or newer and a signed-in Codex CLI with [App Server](https://developers.openai.com/codex/app-server/) support. From the root of your Atlas clone, link the skill once on macOS or Linux.

```sh
mkdir -p "$HOME/.agents/skills"
ln -s "$PWD/skills/atlas" "$HOME/.agents/skills/atlas"
```

Start a new Codex session in any project and try one of these prompts:

```text
$atlas Map this repository.
$atlas Show https://github.com/owner/project/pull/42 on the full map.
$atlas Map https://gitlab.example.com/group/project/-/merge_requests/42.
$atlas Compare this branch with main.
```

Codex reads request metadata using your existing access and builds a local page. The title and a short description
appear in a collapsible card. **Full map** clears the highlights without closing your boxes. Select the PR or MR
button to restore the net comparison, or click one commit on the timeline. **Open changes** expands the affected
groups. **File diffs** opens a patch directly. Each patch opens with a short description of what changed in
that file for the selected comparison or commit. The descriptions work offline. For [models without change
notes](skills/atlas/codex.md#describe-each-changed-file), Atlas shows the change type and available line counts.

**All changes** counts changed files. **Data changes** counts findings about schemas, data flow and semantics. One file can have several findings. A red dot flags a potential breaking change. Expand a finding to compare before and after, then use **View diff** to check the evidence. Dashed outlines mark related components. Selecting one commit updates the findings. A range lists the individual commits, including changes later reverted. Select the PR or MR button to return to the net result.

**Inspect RPCs.** On maps with [protobuf contracts](skills/atlas/SKILL.md#rpc-boxes), double-click the protocol box on a communication arrow to see the caller’s methods. Each card shows request and response fields. Expand nested messages, switch to JSON names or compare a changed method with **Before MR**. **RPCs** opens the complete service contract. The contract comparison stays fixed when you select a commit.

**Follow a write.** With a verified [field flow](skills/atlas/SKILL.md#request-fields-written-to-storage), open **Field flow** to see a request field, its handler binding and the destination table side by side. Inspect the implementation, query or migration diff when available. Link directly to these views with `#rpcs` or `#flow`.

**Data changes** covers production schemas and behavior. Documentation, tests and verification-only changes remain available under **All changes**. The [review instructions](skills/atlas/codex.md#review-data-changes) describe how to set `dataRoles` for unusual paths.

In comparisons, filters and **Open changes** expand matching components one level from the initial overview. Double-click a nested group to see its contents. Atlas opens deeper groups automatically only when needed to show a changed table. Open groups show all their members, including unchanged tables and files. Switching filters closes boxes opened by the previous filter and preserves boxes you opened yourself. When a SQL table definition disappears, the comparison shows a dashed red **Removed** table with its former columns. **Full map** shows the head schema. **Show table** centers a mapped table. Its compact preview puts changed columns first, with `+` for added, `~` for modified and `−` for removed. Double-click the table to see all columns. You can also open a comparison at a changed table with a URL fragment such as `#table=orders`.

Atlas compares Git blobs for common SQL table, column, constraint and index declarations. It also shows [Codex analysis](skills/atlas/codex.md#review-data-changes) for changes such as a new event destination or a different counting rule. **Possible impact** describes an inference. A related caller may be unaffected.

Detection is best effort. Dynamic SQL and dialect-specific migrations can need manual review. The builder reads up to 2 MiB per SQL blob and 48 MiB in total, with at most 100 findings per file per revision and 2,500 in the page. The net comparison comes first. A partial scan is flagged. With `--no-diffs`, the review uses only explicit model notes. No model calls run during detection.

Try `node demo/make-review.mjs --codex` from the Atlas checkout to build a two-commit example in a temporary directory. Open the printed HTML file and select **Data changes** to see how the buyer metric changed.

**Ask Codex** opens chat beside the map or patch. Right-click any box to ask about it. Press Enter to send,
Shift+Enter for a new line, or **Stop** to interrupt a reply. Answers render Markdown as they stream, including tables, lists and fenced code blocks. The same tab keeps
the conversation as you move between boxes and commits. **New chat** resets it.

Drag an edge or corner of the diff or chat panel to resize it. Drag the divider to give one panel more space.
Double-click an edge to restore the default sizes. You can also focus an edge with Tab, resize with the arrow
keys and reset with Enter. Sizes are saved in this browser for the current map and origin.

Atlas serves one map on a private loopback URL. Keep the link private. Asking a question or choosing a preset
sends the question, map selection, request metadata and relevant patch excerpts through your Codex CLI.
Each tab starts a temporary thread with your local CLI. It uses your Codex login and may count towards your usage. A thread expires after 30 minutes
of inactivity. The server shuts down after two hours without a page load or question. Ctrl+C stops it sooner.

**Agent mode.** Ask `$atlas` for a map with Codex agent access in a trusted checkout. For example, try
`$atlas Map this branch with agent mode and network access`. Codex can use local tools, authenticated CLIs,
skills and configured MCP servers. Use **Ask Codex** to give it tasks. Command and file approvals appear
in chat when requested by the CLI. The footer shows the effective sandbox after the thread starts.
Each conversation is separate from the session that generated the map. It works in the **current checkout**,
which can differ from the displayed revision. Rebuild the map to see new changes.

To rebuild manually with an existing model, pass local Git revisions. For a branch comparison use the merge base.

```sh
node "$HOME/.agents/skills/atlas/build.mjs" .atlas/model.json --codex \
  --base "$(git merge-base main HEAD)" --head HEAD --label "Branch changes" \
  --title "Update checkout" --description "Move totals into the order service." \
  --out .atlas/branch/atlas.html --summary --serve
```

- `--serve` alone with `--codex` keeps chat read-only. Add `--agent` to use the local CLI's permissions and tools. Add `--network` with `--agent` to request network access for workspace-write threads. Trust settings and managed policy still apply.
- The skill reads an optional preference from `~/.config/atlas/chat-mode` for trusted local projects. Valid values are `read-only`, `agent`, and `agent-network`. An explicit request takes priority. Manual builds use the CLI flags.
- Open the printed loopback link for live chat. Omit `--serve` for an offline-only build. The saved HTML always works offline and offers **Prepare prompt** for manual use. It contains no chat session or server address.
- `--repo` selects the Git root when the model lives elsewhere. `--url` adds a link to the original request.
- `--head` maps all tracked paths at that commit, including dotfiles and extensionless files. Model exclusions still apply. Unsupported formats, symlinks and files above 2 MiB get path entries. The checkout stays untouched. Without either revision flag, Atlas scans the working tree as usual.
- `--base` compares exact endpoints, defaulting the head to HEAD. The timeline shows up to 100 first-parent commits in the range (`--commits N`). The comparison always uses the full Git diff.
- **Keep comparison HTML private.** It embeds patches for the net change and individual commits, including later reverted edits. Use `--no-diffs` to omit them. The default patch limits are 30,000 characters per file and three million overall. Binary files have no line counts.
- `--codex` skips source bundles, prompt history, hook activation and publishing. The first build caches checksum-verified ELK.js 0.9.3 and its license from jsDelivr under the user cache directory. The first live chat build also caches checksum-verified markdown-it 15.0.3 and its license. If the renderer is unavailable, chat falls back to plain text. The standalone map opens offline without the chat library.

## Install

```
/plugin marketplace add papapitufo/atlas
/plugin install atlas@atlas
```

Then run `/atlas` in any repo (JS/TS, Java/Kotlin/Groovy, Python, C/C++, Go, Rust, Salesforce Apex and LWC). Run it again later to refresh the map and history.

Installing the plugin also turns on the Claude row. Start a new session afterwards, because hooks load when a
session starts. From then on, each turn that changes code in a repo with an atlas (`.atlas/model.json`) is
recorded, and the local `atlas.html` rebuilds itself. Repos without an atlas are ignored, and so is a cloned repo
that ships its own `.atlas/model.json`, until you run `/atlas` in it yourself. To update the published copy, run
`/atlas` again.

To stop recording turns, set `"turns": false` in `.atlas/model.json` (for everyone who uses the repo), or run
`git config atlas.turns false` in one clone (add `--global` for every repo). Plugin updates keep the setting. The page
then shows no turns and still rebuilds when HEAD moves. Turns already recorded stay in `.git` until you delete them:
`rm .git/atlas/turns.jsonl` and
`git for-each-ref --format='delete %(refname)' refs/atlas/turns | git update-ref --stdin`.

**From a local clone.** Point Claude Code at the folder instead:

```
git clone https://github.com/papapitufo/atlas ~/atlas
/plugin marketplace add ~/atlas
/plugin install atlas@atlas
```

**Skill only, without the plugin.** You can link `skills/atlas` into `~/.claude/skills/atlas` instead. You get
`/atlas` but no hooks, so add them yourself with `/hooks`, or in `~/.claude/settings.json`:

```json
"hooks": {
  "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node ~/atlas/skills/atlas/turn-hook.mjs start" }] }],
  "Stop":             [{ "hooks": [{ "type": "command", "command": "node ~/atlas/skills/atlas/turn-hook.mjs stop" }] }]
}
```

Don't install both the plugin and the linked skill, or `/atlas` will show up twice.

**In Pi.** The repo is also a [Pi](https://pi.dev) package (`package.json` → `pi`): the skill, plus an extension
(`extensions/atlas.ts`) that does what the hooks do, so agent turns show up on the second row too.

```
pi install git:github.com/papapitufo/atlas     # or a local clone: pi install ~/src/atlas
```

Then run `/skill:atlas` in a repo. Start a new session (or `/reload`) after installing. Pi has no artifact
publishing, so you get the path to `.atlas/atlas.html`; "Ask Claude" in the page falls back to copying a prompt you
can paste into Pi. The extension runs the hook with Pi's own Node; set `ATLAS_NODE` to use another one. Don't also
link `skills/atlas` into `~/.agents/skills`, or the skill loads twice.

**In OpenCode** (2.x; the plugin uses OpenCode's V2 plugin API). Link the skill and the plugin into OpenCode's config folder:

```
git clone https://github.com/papapitufo/atlas ~/atlas
mkdir -p ~/.config/opencode/skills ~/.config/opencode/plugins
ln -s ~/atlas/skills/atlas ~/.config/opencode/skills/atlas
ln -s ~/atlas/extensions/opencode.ts ~/.config/opencode/plugins/atlas.ts
```

Then start OpenCode in a repo and ask it to map the codebase with the atlas skill. The plugin
(`extensions/opencode.ts`) does what the hooks do for Claude Code, so agent turns show up on the second row too,
labelled "OpenCode". OpenCode has no artifact publishing, so you get the path to `.atlas/atlas.html`; "Ask Claude"
in the page falls back to copying a prompt you can paste into OpenCode. The plugin runs the hook with Node from
PATH, so Node 20 or newer must be on PATH; set `ATLAS_NODE` to use another runtime.

**What gets stored.** Snapshots are git trees under `refs/atlas/turns/`, and the log is `.git/atlas/turns.jsonl`.
Neither is pushed, and your branch, staged files and stash are never touched. Running `/atlas` also leaves
`.git/atlas/enabled`, which turns recording on for that clone. To stop recording in one repo, delete that file. To clear
everything: `rm -r .git/atlas && git for-each-ref --format='%(refname)' refs/atlas | xargs -n1 git update-ref -d`.

## Privacy and safety

**What runs on your machine.** The plugin's hooks run on every prompt in every Claude Code session, because that's how
plugin hooks work. Outside a repo with an atlas, they check for `.atlas/model.json` and stop. They read nothing and
send nothing. In a repo where you ran `/atlas`, they snapshot the working tree with git and rebuild the local page.
A repo you cloned that ships its own `.atlas/model.json` is left alone until you run `/atlas` in it yourself, because
the opt-in marker lives in `.git`, which a clone never copies. Neither the hooks nor the builder run code from the repo;
they call `git` without a shell and read files as text.

**Codex.** The [local chat](#codex) sends questions and selected context through your configured Codex provider.
Agent mode can edit files, run commands and use connected services with your permissions. Anyone with the local
link and access to your loopback server can submit tasks. Keep the link private and use agent mode only in trusted
projects. `--no-diffs` omits embedded patches from the map. The CLI can still read local files.
For a standalone export without a chat connection, omit `--serve`.

**Claude Code.** By default `/atlas` publishes a private Claude artifact that only you can open until you share it.
It includes the map, the code *Ask Claude* reads (secret-looking values masked), diffs and prompts on the Claude row.
It omits your local folder path. Leave out the code with `--no-source` or `"source": false`, the diffs with `--no-diffs`, and the
history with `--no-history`. Set `"turns": false` to omit prompts. To publish nothing at all, use `/atlas local` or `"publish": false`.

**Reporting a security problem.** Please don't open a public issue. Use
[Report a vulnerability](https://github.com/papapitufo/atlas/security/advisories/new) on the Security tab instead.


## How it works

- Claude writes `<repo>/.atlas/model.json`: the **meaning**. Boxes, 1–3 word names, ≤10-word summaries,
  which files each group owns (globs), outside services, people, and links code can't show.
- `skills/atlas/build.mjs` adds the **facts**. It places every file, reads imports, finds tables and
  outside services, reads the last 100 commits, and writes `atlas.html` (the page), `index.json`
  (file → box), `diffs.json` (loaded only when you open a diff) and `source.json` (the code *Ask Claude* reads).
- `skills/atlas/viewer.html` is the page: ELK.js layout, hand-drawn bundled arrows, no framework.

```
node skills/atlas/build.mjs <repo>/.atlas/model.json --summary    # also: --commits N, --since DATE, --no-history, --no-source, --share
```

See `skills/atlas/SKILL.md` for the model schema, and `skills/atlas/examples/shelf.json` for a full example.

## Try it on the demo

The pictures above are of **Shelf**, a small made-up app (neighbours lending books) with a few weeks of history:

```
node demo/make-shelf.mjs /tmp/shelf
node skills/atlas/build.mjs /tmp/shelf/.atlas/model.json
npx serve /tmp/shelf/.atlas        # then open the atlas.html it lists
```

You can also open `atlas.html` straight from disk; everything works except diffs, which browsers won't load
from a local file.

## Updating

Inside Claude Code, open `/plugin` and update Atlas there. From a terminal:

```
claude plugin marketplace update atlas
claude plugin update atlas@atlas
```

Then start a new session. See [CHANGELOG.md](CHANGELOG.md) for what changed.

**Updating from before 0.5.0:** run `/atlas` once in each repo that has an atlas. Until you do, its Claude row stops
recording, because the hook now only acts where `/atlas` has run in that clone.

In Pi: `pi update --extensions` (a local path install picks up changes on `/reload`).

## Releasing

1. Raise `version` in `.claude-plugin/plugin.json` (and the same `version` in `package.json`, for Pi). Without this, people who already installed Atlas won't get the changes.
2. Add an entry to `CHANGELOG.md`.
3. Commit, then tag and push: `git tag vX.Y.Z && git push origin main vX.Y.Z`.
4. Create the GitHub release from the changelog entry: `gh release create vX.Y.Z --title "Atlas X.Y.Z" --notes-file <entry>`.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for how the code is laid out and what a
pull request needs. Report security problems privately, through
[Report a vulnerability](https://github.com/papapitufo/atlas/security/advisories/new).

## Contributors

<!-- contributors:start -->
Thank you to everyone whose pull request made it in:

<p>
<a href="https://github.com/vpatel85" title="vpatel85"><img src="https://github.com/vpatel85.png?size=96" width="48" height="48" alt="vpatel85"></a>
<a href="https://github.com/dh1011" title="dh1011"><img src="https://github.com/dh1011.png?size=96" width="48" height="48" alt="dh1011"></a>
<a href="https://github.com/moshethebeadle" title="moshethebeadle"><img src="https://github.com/moshethebeadle.png?size=96" width="48" height="48" alt="moshethebeadle"></a>
<a href="https://github.com/felipelube" title="felipelube"><img src="https://github.com/felipelube.png?size=96" width="48" height="48" alt="felipelube"></a>
<a href="https://github.com/brtmax" title="brtmax"><img src="https://github.com/brtmax.png?size=96" width="48" height="48" alt="brtmax"></a>
<a href="https://github.com/codeslinger" title="codeslinger"><img src="https://github.com/codeslinger.png?size=96" width="48" height="48" alt="codeslinger"></a>
<a href="https://github.com/icholy" title="icholy"><img src="https://github.com/icholy.png?size=96" width="48" height="48" alt="icholy"></a>
<a href="https://github.com/zdcthomas" title="zdcthomas"><img src="https://github.com/zdcthomas.png?size=96" width="48" height="48" alt="zdcthomas"></a>
<a href="https://github.com/kanalia7355" title="kanalia7355"><img src="https://github.com/kanalia7355.png?size=96" width="48" height="48" alt="kanalia7355"></a>
<a href="https://github.com/shiwng" title="shiwng"><img src="https://github.com/shiwng.png?size=96" width="48" height="48" alt="shiwng"></a>
<a href="https://github.com/marospekarik" title="marospekarik"><img src="https://github.com/marospekarik.png?size=96" width="48" height="48" alt="marospekarik"></a>
<a href="https://github.com/LoyVanBeek" title="LoyVanBeek"><img src="https://github.com/LoyVanBeek.png?size=96" width="48" height="48" alt="LoyVanBeek"></a>
<a href="https://github.com/stevenw1" title="stevenw1"><img src="https://github.com/stevenw1.png?size=96" width="48" height="48" alt="stevenw1"></a>
<a href="https://github.com/epeicher" title="epeicher"><img src="https://github.com/epeicher.png?size=96" width="48" height="48" alt="epeicher"></a>
</p>

- [@vpatel85](https://github.com/vpatel85): [#6](https://github.com/papapitufo/atlas/pull/6) Keep $ patterns in page data as plain text · [#39](https://github.com/papapitufo/atlas/pull/39) Read Groovy files like Java and Kotlin
- [@dh1011](https://github.com/dh1011): [#9](https://github.com/papapitufo/atlas/pull/9) Keep custom extensions without import scanners
- [@moshethebeadle](https://github.com/moshethebeadle): [#8](https://github.com/papapitufo/atlas/pull/8) Short file-box names: class name first, folders only on clashes
- [@felipelube](https://github.com/felipelube): [#14](https://github.com/papapitufo/atlas/pull/14) Python: read every from-import line, and src/ packages in project folders · [#15](https://github.com/papapitufo/atlas/pull/15) Resolve JS/TS imports in monorepos: per-app tsconfig, workspace packages, ./x.js
- [@brtmax](https://github.com/brtmax): [#10](https://github.com/papapitufo/atlas/pull/10) Derive C/C++ arrows from #include
- [@codeslinger](https://github.com/codeslinger): [#12](https://github.com/papapitufo/atlas/pull/12) Pi package: skill + extension that records agent turns
- [@icholy](https://github.com/icholy): [#13](https://github.com/papapitufo/atlas/pull/13) Derive Go arrows from imports
- [@zdcthomas](https://github.com/zdcthomas): [#17](https://github.com/papapitufo/atlas/pull/17) Rust: arrows from `use` paths, per Cargo package
- [@kanalia7355](https://github.com/kanalia7355): [#27](https://github.com/papapitufo/atlas/pull/27) feat: add OpenCode support (skill + turn-recording plugin)
- [@shiwng](https://github.com/shiwng): [#35](https://github.com/papapitufo/atlas/pull/35) fix: mark OpenCode sessions open before the lookup
- [@marospekarik](https://github.com/marospekarik): [#33](https://github.com/papapitufo/atlas/pull/33) Build: list files with git so a tracked build/ folder is mapped · [#34](https://github.com/papapitufo/atlas/pull/34) Build: read CREATE TABLE and raw SQL from JS and Python strings
- [@LoyVanBeek](https://github.com/LoyVanBeek): [#32](https://github.com/papapitufo/atlas/pull/32) Port the OpenCode plugin to the V2 plugin API
- [@stevenw1](https://github.com/stevenw1): [#36](https://github.com/papapitufo/atlas/pull/36) Record turns in repos that ignore the whole .atlas folder
- [@epeicher](https://github.com/epeicher): [#43](https://github.com/papapitufo/atlas/pull/43) Read path aliases from jsconfig.json
<!-- contributors:end -->

Every merged pull request gets its author a place here, kept up to date by a workflow after each merge. Changes also
credit their authors in the [changelog](CHANGELOG.md).

## License

MIT. See [LICENSE](LICENSE).
