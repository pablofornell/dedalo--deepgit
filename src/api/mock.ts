/**
 * Fake backend for `npm run dev` in a plain browser (see PLAN.md section 8).
 * `mockInvoke(cmd, args)` implements every command of PLAN.md section 5 on top of deterministic
 * in-memory repositories (`mockData.ts`); write commands mutate that state and emit `repo-changed`.
 * Every git-backed call also emits a `git-console` entry after a small random delay.
 */
import ignore from "ignore";
import { checkCloneInput, joinPath, notFoundReason } from "./cloneRules";
import { layoutGraph } from "./graphLayout";
import { checkMergeOpts, defaultMergeMessage, effectiveMessage, mergeArgs } from "./mergeRules";
import { authReply, beginAuth, credentialsClear, setAuthPrefs, type AuthSession } from "./mockAuth";
import { identityGet, identitySet, requireIdentity } from "./mockIdentity";
import {
  DEEPGIT_ROOT, PAYMENTS_ROOT, PEOPLE, SCENARIOS, genericScenario, generateRepo, hashStr, hex40, repoId,
  type MockCommit, type MockRepo, type MockStash, type Scenario,
} from "./mockData";
import { buildFileDiff, fileText, toFileChange } from "./mockDiff";
import { isImagePath } from "./imageFiles";
import { grepFiles } from "./mockGrep";
import { mockFileImages } from "./mockImages";
import { mockSpell } from "./mockSpell";
import { appendIgnoreBlocks, blockError } from "./ignoreBlocks";
import { CHANGED_ON_DISK, appendIgnoreLines, fileKey, filePathError, ignorePatternError, isBinary, isFolder, listFiles, readText, versionOf } from "./mockFiles";
import { uniqueProjectName, validateProjectName } from "./projectName";
import { validateRefName } from "../features/dialogs/refname";
import { acceptedTextOf, entryOf, genericConflicts, currentOids, hasStage, isTextConflict, markerLabels, sideStages, versionsOf, worktreeTextOf, type MockConflict } from "./mockConflicts";
import type {
  CloneOpts, CloneProgress, CloneResult, CloneTarget, CommitDetails, CommitRow, ConflictEntry, ConflictLabels, ConflictVersions, ConsoleEntry, DiffSpec,
  FileChange, FileDiff, FileHistory, FileImages, GraphRow, IgnoreBlock, IgnoreFile, IgnoreTarget, LocalBranch, LogQuery, LogSessionInfo, MergeMode, MergeOpts, OpResult, Project, RefLabel, Refs, RepoChanged, RepoInfo,
  RepoSummary, ResetMode, Workspace, WorkingTree, RevTree, RevTreeFile, LocalOnlyFile, GrepQuery,
} from "./types";
import { ERR_BARE_REPOSITORY, ERR_DEEP_REPOSITORY, ERR_INSIDE_GIT_DIR, ERR_NO_REPOSITORY, type InitInfo } from "./types";

type Args = Record<string, unknown>;

// ---------------------------------------------------------------- args helpers

const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const optStr = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown, d = 0): number => (typeof v === "number" ? v : d);
const bool = (v: unknown): boolean => v === true;
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The rejection shape of a failed command (same as the Rust `ApiError`). */
function fail(message: string, detail?: string): never {
  throw detail ? { message, detail } : { message };
}

/** `fail` for the errors the UI tells by `code` (`ERR_NO_REPOSITORY`). */
function failCode(code: string, message: string): never {
  throw { message, code };
}

// ---------------------------------------------------------------- event bus

type Listener = (payload: unknown) => void;
const listeners = new Map<string, Set<Listener>>();

/** Subscribes to a backend event (`git-console`, `repo-changed`). Returns the unsubscribe function. */
export function mockListen(event: string, cb: Listener): () => void {
  let set = listeners.get(event);
  if (!set) listeners.set(event, (set = new Set()));
  set.add(cb);
  return () => set.delete(cb);
}

function emit(event: string, payload: unknown): void {
  listeners.get(event)?.forEach((cb) => cb(payload));
}

let consoleId = 0;

interface ConsoleOut {
  stdout?: string;
  stderr?: string;
  exit?: number;
  /** Set by a network command run with the silent auth mode (`fetch` with `background`), like the Rust runner does. */
  background?: boolean;
}

function emitConsole(repo: MockRepo | null, args: string[], durationMs: number, out: ConsoleOut = {}): void {
  const entry: ConsoleEntry = {
    id: ++consoleId,
    repoId: repo?.info.id ?? null,
    args,
    startedAt: Date.now() - durationMs,
    durationMs,
    exitCode: out.exit ?? 0,
    stdout: out.stdout ?? "",
    stderr: out.stderr ?? "",
    background: out.background ?? false,
  };
  emit("git-console", entry);
}

function emitChanged(repo: MockRepo): void {
  repo.version++;
  const payload: RepoChanged = { repoId: repo.info.id };
  setTimeout(() => emit("repo-changed", payload), 40 + Math.random() * 80);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- workspace and repo registry

const nowSec = Math.floor(Date.now() / 1000);
const metas = new Map<string, { info: RepoInfo; url: string; scenario: Scenario }>();
const repos = new Map<string, MockRepo>();

function registerRepo(info: RepoInfo, scenario: Scenario): void {
  // docs-site has an https remote: its fetch, pull and push ask for credentials (mockAuth.ts)
  const url = scenario.name === "docs-site" ? `https://github.com/acme/${scenario.name}.git` : `git@github.com:acme/${scenario.name}.git`;
  metas.set(info.id, { info, url, scenario });
}

function buildInitialProjects(): Workspace["projects"] {
  const ws: Workspace = { projects: [], activeProjectId: null, ui: {} };
  const payments: Project = { id: "p-payments", name: "payments-platform", path: PAYMENTS_ROOT, repos: [] };
  const scenarios = new Map<string, Scenario>();
  for (const sc of SCENARIOS.filter((s) => s.name !== "deepgit")) {
    const path = `${PAYMENTS_ROOT}/${sc.name}`;
    payments.repos.push({ id: repoId(path), name: sc.name, path });
    scenarios.set(repoId(path), sc);
  }
  ws.projects.push(payments);
  const dg = SCENARIOS.find((s) => s.name === "deepgit") as Scenario;
  const dgInfo: RepoInfo = { id: repoId(DEEPGIT_ROOT), name: "deepgit", path: DEEPGIT_ROOT };
  scenarios.set(dgInfo.id, dg);
  ws.projects.push({ id: "p-deepgit", name: "deepgit", path: DEEPGIT_ROOT, repos: [dgInfo] });
  for (const r of ws.projects.flatMap((p) => p.repos)) registerRepo(r, scenarios.get(r.id) as Scenario);
  return ws.projects;
}

/** `git config --global init.defaultBranch` of the mock machine. */
const MOCK_DEFAULT_BRANCH = "main";
/** Folders that `project_init` made repositories. */
const initializedFolders = new Set<string>();
/**
 * The mock has no file system, so the name of a folder says what it holds:
 * - `empty`, `no-repo*` or `*-docs` (try "IRIS-docs"): no repository until `project_init` runs on it;
 * - `*.git`: a bare repository; a path with a `.git` segment: the data folder of a repository;
 * - `deep-*`: a repository 5 levels down, deeper than the scan looks;
 * - every other path has repositories.
 */
function folderKind(path: string): "plain" | "bare" | "gitDir" | "deep" | "repo" {
  if (initializedFolders.has(path)) return "repo";
  if (/(^|\/)\.git(\/|$)/.test(path)) return "gitDir";
  if (/\.git$/i.test(path)) return "bare";
  if (/(^|\/)deep-[^/]*$/i.test(path)) return "deep";
  if (/(^|\/)(empty|no-repo[^/]*|[^/]*-docs)$/i.test(path)) return "plain";
  // a folder inside a repository holds no repository of its own (`git init` there makes a nested one)
  if ([...metas.values()].some((m) => path.startsWith(m.info.path + "/"))) return "plain";
  return "repo";
}

const DEEP_MESSAGE = "This folder has Git repositories deeper than DeepGit looks (5 levels). Add the folder that holds them.";

/** The refusals of `check_can_init` in gitcore, in its order (a plain folder passes). */
function checkCanInit(path: string): void {
  switch (folderKind(path)) {
    case "repo":
      fail(`${path} holds a Git repository already.`);
    case "bare":
      failCode(ERR_BARE_REPOSITORY, "This folder is a bare Git repository. DeepGit needs a working folder.");
    case "gitDir":
      failCode(ERR_INSIDE_GIT_DIR, "This folder is inside the data folder of a Git repository. DeepGit needs a working folder.");
    case "deep":
      failCode(ERR_DEEP_REPOSITORY, DEEP_MESSAGE);
    case "plain":
      return;
  }
}

const workspace: Workspace = { projects: buildInitialProjects(), activeProjectId: "p-payments", ui: {} };

function repoOf(id: unknown): MockRepo {
  const key = str(id);
  let r = repos.get(key);
  if (!r) {
    const meta = metas.get(key);
    if (!meta) fail(`Repository not found: ${key}`, `fatal: not a git repository: ${key}`);
    r = generateRepo(meta.info, meta.url, meta.scenario, nowSec);
    repos.set(key, r);
  }
  return r;
}

/** The live working tree lists of a repo, for tests that need a state no command can make (a staged file deleted from disk). */
export function mockWorkingTree(repoId: string): MockRepo["wt"] {
  return repoOf(repoId).wt;
}

// ---------------------------------------------------------------- graph helpers

const ancCache = new WeakMap<MockRepo, { v: number; m: Map<string, Set<string>> }>();

/** All commits reachable from `oid` (including itself). Cached until the repo mutates. */
function ancestors(repo: MockRepo, oid: string): Set<string> {
  let c = ancCache.get(repo);
  if (!c || c.v !== repo.version) ancCache.set(repo, (c = { v: repo.version, m: new Map() }));
  const hit = c.m.get(oid);
  if (hit) return hit;
  const seen = new Set<string>();
  const stack = [oid];
  while (stack.length) {
    const cur = stack.pop() as string;
    if (seen.has(cur)) continue;
    const commit = repo.byOid.get(cur);
    if (!commit) continue;
    seen.add(cur);
    for (const p of commit.parents) stack.push(p);
  }
  c.m.set(oid, seen);
  return seen;
}

function aheadBehind(repo: MockRepo, a: string, b: string): { ahead: number; behind: number } {
  const sa = ancestors(repo, a);
  const sb = ancestors(repo, b);
  let ahead = 0;
  let behind = 0;
  for (const o of sa) if (!sb.has(o)) ahead++;
  for (const o of sb) if (!sa.has(o)) behind++;
  return { ahead, behind };
}

/** Resolves a branch, remote branch, tag, "HEAD" or (prefix of an) oid. */
function resolve(repo: MockRepo, name: string): string | null {
  if (name === "HEAD") return repo.head.oid;
  const b = repo.branches.get(name) ?? repo.remotes.get(name) ?? repo.tags.get(name)?.oid;
  if (b) return b;
  const stripped = name.replace(/^refs\/(heads|remotes|tags)\//, "");
  const s = repo.branches.get(stripped) ?? repo.remotes.get(stripped) ?? repo.tags.get(stripped)?.oid;
  if (s) return s;
  if (/^[0-9a-f]{4,40}$/i.test(name)) {
    const n = name.toLowerCase();
    for (let i = repo.commits.length - 1; i >= 0; i--) if (repo.commits[i].oid.startsWith(n)) return repo.commits[i].oid;
  }
  return null;
}

function needRef(repo: MockRepo, name: string): string {
  return resolve(repo, name) ?? fail(`Unknown revision: ${name}`, `fatal: ambiguous argument '${name}': unknown revision or path not in the working tree.`);
}

function labelsByOid(repo: MockRepo): Map<string, RefLabel[]> {
  const m = new Map<string, RefLabel[]>();
  const add = (oid: string, l: RefLabel) => {
    const a = m.get(oid);
    if (a) a.push(l);
    else m.set(oid, [l]);
  };
  if (repo.head.branch === null) add(repo.head.oid, { kind: "head", name: "HEAD", isCurrent: true });
  for (const [name, oid] of repo.branches) add(oid, { kind: "local", name, isCurrent: name === repo.head.branch });
  for (const [name, oid] of repo.remotes) if (!name.endsWith("/HEAD")) add(oid, { kind: "remote", name, isCurrent: false });
  for (const [name, t] of repo.tags) add(t.oid, { kind: "tag", name, isCurrent: false });
  return m;
}

const short = (oid: string) => oid.slice(0, 7);

/** Configured remote names; they may contain "/" (like git, which matches the longest configured remote). */
const remoteNamesOf = (repo: MockRepo): string[] => ["origin", ...(repo.extraRemotes ?? [])];
/** "team/fork/main" -> { remote: "team/fork", branch: "main" } by the longest configured remote; null when none matches. */
function splitRemoteRef(repo: MockRepo, full: string): { remote: string; branch: string } | null {
  const remote = remoteNamesOf(repo).filter((r) => full.startsWith(r + "/") && full.length > r.length + 1).sort((a, b) => b.length - a.length)[0];
  return remote === undefined ? null : { remote, branch: full.slice(remote.length + 1) };
}

// ---------------------------------------------------------------- refs, summaries, working tree

function buildRefs(repo: MockRepo): Refs {
  const local: LocalBranch[] = [];
  for (const [name, oid] of repo.branches) {
    const up = repo.upstreams.get(name) ?? null;
    const upOid = up ? repo.remotes.get(up) : undefined;
    const ab = upOid ? aheadBehind(repo, oid, upOid) : { ahead: 0, behind: 0 };
    local.push({
      name, oid, upstream: up && (upOid || repo.gone.has(name)) ? up : null,
      ahead: ab.ahead, behind: ab.behind, isHead: name === repo.head.branch, gone: repo.gone.has(name),
    });
  }
  local.sort((a, b) => (a.isHead === b.isHead ? a.name.localeCompare(b.name) : a.isHead ? -1 : 1));
  const remote = [...repo.remotes].map(([fullName, oid]) => {
    const sp = splitRemoteRef(repo, fullName) ?? { remote: fullName.slice(0, fullName.indexOf("/")), branch: fullName.slice(fullName.indexOf("/") + 1) };
    return { remote: sp.remote, name: sp.branch, fullName, oid };
  }).sort((a, b) => a.fullName.localeCompare(b.fullName));
  const tags = [...repo.tags].map(([name, t]) => ({ name, oid: t.oid, annotated: t.annotated }))
    .sort((a, b) => (repo.byOid.get(b.oid)?.seq ?? 0) - (repo.byOid.get(a.oid)?.seq ?? 0));
  return {
    local, remote, tags,
    stashes: repo.stashes.map((s) => ({ index: s.index, message: s.message, oid: s.oid, time: s.time })),
    remotes: remoteNamesOf(repo).map((name) => ({ name, url: repo.url })),
    submodules: repo.lang === "proto" ? [{ path: "vendor/googleapis", oid: hex40("sub" + repo.info.name), status: " " }] : [],
  };
}

function buildSummary(repo: MockRepo): RepoSummary {
  const branch = repo.head.branch;
  const upstream = branch ? repo.upstreams.get(branch) ?? null : null;
  const upOid = upstream ? repo.remotes.get(upstream) : undefined;
  const ab = upOid ? aheadBehind(repo, repo.head.oid, upOid) : { ahead: 0, behind: 0 };
  return {
    repoId: repo.info.id, branch, headOid: repo.head.oid, upstream: upOid ? upstream : null,
    ahead: ab.ahead, behind: ab.behind,
    staged: repo.wt.staged.length,
    unstaged: repo.wt.unstaged.filter((f) => f.status !== "untracked").length,
    untracked: repo.wt.unstaged.filter((f) => f.status === "untracked").length,
    conflicted: repo.wt.conflicted.length,
    state: repo.state, stashCount: repo.stashes.length,
  };
}

// ---------------------------------------------------------------- commits and files

const filesCache = new Map<string, FileChange[]>();

function commitFiles(repo: MockRepo, c: MockCommit): FileChange[] {
  const key = repo.info.id + c.oid;
  const hit = filesCache.get(key);
  if (hit) return hit;
  let out: FileChange[];
  if (c.files) {
    out = c.files.map((f) => toFileChange(f.path, f.oldPath ?? null, f.status, c.oid));
  } else {
    const r = hashRng(c.oid);
    const pool = repo.filePool;
    const n = c.parents.length > 1 ? 2 + Math.floor(r() * 4) : 1 + Math.floor(r() * r() * 6);
    const start = Math.floor(r() * pool.length);
    out = [];
    for (let i = 0; i < n && i < pool.length; i++) {
      const path = pool[(start + i * 3) % pool.length];
      if (out.some((f) => f.path === path)) continue;
      const x = r();
      if (x < 0.14) out.push(toFileChange(path, null, "added", c.oid));
      else if (x < 0.19) out.push(toFileChange(path, null, "deleted", c.oid));
      else if (x < 0.25 && path.includes("/")) out.push(toFileChange(path, path.replace(/\/([^/]+)$/, "/old_$1"), "renamed", c.oid));
      else out.push(toFileChange(path, null, "modified", c.oid));
    }
  }
  filesCache.set(key, out);
  return out;
}

function hashRng(seed: string): () => number {
  let a = hashStr(seed);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function personOf(i: number, time: number) {
  const p = PEOPLE[i % PEOPLE.length];
  return { name: p.name, email: p.email, time, tz: p.tz };
}

/** Creates a commit on top of `parents` (used by every write command that records history). */
function makeCommit(repo: MockRepo, parents: string[], subject: string, body = "", time = Math.floor(Date.now() / 1000)): MockCommit {
  const seq = repo.commits.length;
  const oid = hex40(`${repo.info.name}:${seq}:${subject}:${time}:${Math.random()}`);
  const c: MockCommit = { oid, parents, seq, person: 0, time, subject, body };
  repo.commits.push(c);
  repo.byOid.set(oid, c);
  repo.version++;
  return c;
}

function advanceHead(repo: MockRepo, oid: string): void {
  if (repo.head.branch) repo.branches.set(repo.head.branch, oid);
  repo.head.oid = oid;
  repo.version++;
}

// ---------------------------------------------------------------- log sessions

interface Session {
  id: number;
  order: { repo: MockRepo; commit: MockCommit }[];
  graph: GraphRow[];
  labels: Map<string, Map<string, RefLabel[]>>;
}
const sessions: Session[] = [];
let sessionSeq = 0;

function visibleCommits(repo: MockRepo, q: LogQuery): MockCommit[] {
  let tips: string[];
  if (q.refs.length > 0) {
    tips = q.refs.map((r) => resolve(repo, r)).filter((x): x is string => x !== null);
  } else {
    tips = [...repo.branches.values(), ...repo.remotes.values(), ...[...repo.tags.values()].map((t) => t.oid), repo.head.oid];
  }
  const seen = new Set<string>();
  for (const t of tips) for (const o of ancestors(repo, t)) seen.add(o);
  let list: MockCommit[] = [];
  for (const o of seen) {
    const c = repo.byOid.get(o);
    if (c) list.push(c);
  }
  list.sort((a, b) => b.seq - a.seq);
  const text = q.text?.trim().toLowerCase();
  if (text) {
    const hex = /^[0-9a-f]{4,40}$/.test(text);
    list = list.filter((c) => c.subject.toLowerCase().includes(text) || c.body.toLowerCase().includes(text) || (hex && c.oid.startsWith(text)));
  }
  const author = q.author?.trim().toLowerCase();
  if (author) list = list.filter((c) => PEOPLE[c.person % PEOPLE.length].name.toLowerCase().includes(author) || PEOPLE[c.person % PEOPLE.length].email.toLowerCase().includes(author));
  if (q.since != null) list = list.filter((c) => c.time >= (q.since as number));
  if (q.until != null) list = list.filter((c) => c.time <= (q.until as number));
  const path = q.path?.trim();
  if (path) list = list.filter((c) => commitFiles(repo, c).some((f) => f.path.includes(path)));
  return list;
}

function openLog(q: LogQuery): LogSessionInfo {
  const maxCount = q.maxCount && q.maxCount > 0 ? q.maxCount : 50_000;
  const per = q.repoIds.map((id) => repoOf(id));
  let truncated = false;
  const lists = per.map((repo) => {
    const l = visibleCommits(repo, q);
    if (l.length > maxCount) {
      truncated = true;
      l.length = maxCount;
    }
    return l;
  });
  const filtered = Boolean(q.text?.trim() || q.author?.trim() || q.path?.trim() || q.since != null || q.until != null);
  // k-way merge by committer time (only list fronts are popped, so each repo keeps its order)
  const idx = lists.map(() => 0);
  const order: Session["order"] = [];
  for (;;) {
    let best = -1;
    for (let i = 0; i < lists.length; i++) {
      if (idx[i] >= lists[i].length) continue;
      if (best < 0 || lists[i][idx[i]].time > lists[best][idx[best]].time) best = i;
    }
    if (best < 0) break;
    order.push({ repo: per[best], commit: lists[best][idx[best]++] });
  }
  const { rows, maxLanes } = layoutGraph(
    order.map(({ repo, commit }) => ({
      key: repo.info.id + commit.oid,
      parents: filtered ? [] : commit.parents.map((p) => repo.info.id + p),
    })),
    [],
    { stableFirstParent: true },
  );
  const labels = new Map<string, Map<string, RefLabel[]>>();
  for (const repo of per) labels.set(repo.info.id, labelsByOid(repo));
  const s: Session = { id: ++sessionSeq, order, graph: rows, labels };
  sessions.push(s);
  while (sessions.length > 4) sessions.shift();
  return { sessionId: s.id, total: order.length, maxLanes, truncated, skipped: [] };
}

function sessionRows(a: Args): CommitRow[] {
  const s = sessions.find((x) => x.id === num(a.sessionId));
  if (!s) fail("Log session expired", "The session was evicted; open a new one.");
  const start = Math.max(0, num(a.start));
  const end = Math.min(s.order.length, start + num(a.count, 200));
  const out: CommitRow[] = [];
  for (let i = start; i < end; i++) {
    const { repo, commit: c } = s.order[i];
    const p = PEOPLE[c.person % PEOPLE.length];
    out.push({
      repoId: repo.info.id, oid: c.oid, parents: c.parents,
      authorName: p.name, authorEmail: p.email,
      authorTime: c.time - (hashStr(c.oid) % 6 === 0 ? 1800 : 0), committerTime: c.time,
      subject: c.subject, refs: s.labels.get(repo.info.id)?.get(c.oid) ?? [], graph: s.graph[i],
    });
  }
  return out;
}

// ---------------------------------------------------------------- diffs and details

// ---------------------------------------------------------------- stash commits

/** Index commit (second parent) of a stash. Like the other mock oids, it is derived from the stash oid. */
const stashIndexOid = (s: MockStash) => hex40(s.oid + ":index");
/** Untracked commit (third parent, a root commit) of a stash. */
const stashUntrackedOid = (s: MockStash) => hex40(s.oid + ":untracked");
const untrackedOf = (s: MockStash) => s.unstaged.filter((f) => f.status === "untracked");
const stashUntrackedFiles = (s: MockStash): FileChange[] => untrackedOf(s).map((f) => toFileChange(f.path, null, "added", stashUntrackedOid(s)));

/** Tracked changes of a stash, versus its base. Untracked files are not here. */
function stashFiles(s: MockStash): FileChange[] {
  const staged = new Set(s.staged.map((f) => f.path));
  const rest = s.unstaged.filter((f) => f.status !== "untracked" && !staged.has(f.path));
  return [...s.staged, ...rest].map((f) => toFileChange(f.path, f.oldPath, f.status, s.oid));
}

/** The stash commit or the untracked commit of a stash, by full oid. */
function stashByOid(repo: MockRepo, oid: string): { stash: MockStash; untracked: boolean } | undefined {
  for (const stash of repo.stashes) {
    if (stash.oid === oid) return { stash, untracked: false };
    if (untrackedOf(stash).length > 0 && stashUntrackedOid(stash) === oid) return { stash, untracked: true };
  }
  return undefined;
}

/** Details of a stash commit (parents: base, index and, when there are untracked files, untracked) or of its untracked commit. */
function stashDetails(repo: MockRepo, oid: string): CommitDetails {
  const { stash: s, untracked } = stashByOid(repo, oid) ?? fail(`Unknown commit ${oid}`, `fatal: bad object ${oid}`);
  const person = hashStr(s.oid) % PEOPLE.length;
  const base = { repoId: repo.info.id, author: personOf(person, s.time), committer: personOf(person, s.time), body: "", refs: [] };
  if (untracked) return { ...base, oid: stashUntrackedOid(s), parents: [], subject: "untracked files", files: stashUntrackedFiles(s) };
  const parents = [s.base, stashIndexOid(s), ...(untrackedOf(s).length > 0 ? [stashUntrackedOid(s)] : [])];
  return { ...base, oid: s.oid, parents, subject: s.message, files: stashFiles(s) };
}

/** Oid and changed files of a commit, a stash commit or an untracked commit; undefined when unknown. */
function revisionFiles(repo: MockRepo, oid: string): { oid: string; files: FileChange[] } | undefined {
  const full = resolve(repo, oid);
  const c = full ? repo.byOid.get(full) : undefined;
  if (c) return { oid: c.oid, files: commitFiles(repo, c) };
  const hit = stashByOid(repo, oid);
  if (!hit) return undefined;
  return hit.untracked
    ? { oid: stashUntrackedOid(hit.stash), files: stashUntrackedFiles(hit.stash) }
    : { oid: hit.stash.oid, files: stashFiles(hit.stash) };
}

function commitDetails(repo: MockRepo, oid: string): CommitDetails {
  const full = resolve(repo, oid);
  const c = full ? repo.byOid.get(full) : undefined;
  if (!c) return stashDetails(repo, oid);
  const committerIdx = hashStr(c.oid) % 11 === 0 ? (c.person + 1) % PEOPLE.length : c.person;
  return {
    repoId: repo.info.id, oid: c.oid, parents: c.parents,
    author: personOf(c.person, c.time - (hashStr(c.oid) % 6 === 0 ? 1800 : 0)),
    committer: personOf(committerIdx, c.time),
    subject: c.subject, body: c.body,
    refs: labelsByOid(repo).get(c.oid) ?? [],
    files: commitFiles(repo, c),
  };
}

/** How the mock sees a file of a diff: added, modified or deleted, and the seed its fake contents come from. */
function diffSide(repo: MockRepo, spec: DiffSpec, path: string): { status: "added" | "modified" | "deleted"; seed: string } {
  let status: "added" | "modified" | "deleted" = "modified";
  let seed = path;
  if (spec.kind === "commit") {
    const rev = revisionFiles(repo, spec.oid) ?? fail(`Unknown commit ${spec.oid}`, `fatal: bad object ${spec.oid}`);
    const f = rev.files.find((x) => x.path === path);
    if (f) status = f.status === "added" ? "added" : f.status === "deleted" ? "deleted" : "modified";
    seed = rev.oid + (spec.parent ?? "");
  } else {
    const list = spec.kind === "staged" ? repo.wt.staged : repo.wt.unstaged;
    const f = list.find((x) => x.path === path);
    if (f) status = f.status === "added" || f.status === "untracked" ? "added" : f.status === "deleted" ? "deleted" : "modified";
    seed = (spec.kind === "staged" ? "wt-staged-" : f?.status === "untracked" ? "wt-untracked-" : "wt-unstaged-") + path;
  }
  return { status, seed };
}

function fileDiff(repo: MockRepo, spec: DiffSpec, path: string, oldPath: string | null, context: number): FileDiff {
  const { status, seed } = diffSide(repo, spec, path);
  // git calls every image but SVG binary
  if (isImagePath(path) && !path.toLowerCase().endsWith(".svg")) return { path, oldPath, binary: true, hunks: [], tooLarge: false };
  return buildFileDiff(path, oldPath, seed, status, context);
}

/** `git log --follow` of one path: the commits of HEAD (newest first) that touch it, the path moving back through renames. */
/**
 * What `rev_tree` returns in the mock: the tracked files (the worktree without the untracked, added and ignored
 * ones, plus the deleted ones), marked with the local changes, and what only the disk has.
 */
function revTree(repo: MockRepo, oid: string): RevTree {
  const changes = [...repo.wt.staged, ...repo.wt.unstaged, ...repo.wt.conflicted];
  const statusOf = new Map(changes.map((f) => [f.path, f.status] as const));
  const localOnly: LocalOnlyFile[] = [];
  const files: RevTreeFile[] = [];
  const add = (path: string, text: string | undefined, local: RevTreeFile["local"]): void => {
    files.push({ path, kind: "file", size: text === undefined ? 1024 + (hashStr(path) % 40_000) : new TextEncoder().encode(text).length, local });
  };
  for (const [path, text] of repo.worktree) {
    if (repo.ignored.has(path)) continue;
    const st = statusOf.get(path);
    if (st === "untracked") localOnly.push({ path, kind: "untracked" });
    else if (st === "added") localOnly.push({ path, kind: "added" });
    else add(path, text, st ? "modified" : "same");
  }
  for (const f of changes) if (f.status === "deleted" && !repo.worktree.has(f.path)) add(f.path, undefined, "missing");
  for (const path of listFiles(repo.worktree, repo.ignored).ignored) localOnly.push({ path, kind: "ignored" });
  const byBytes = (x: { path: string }, y: { path: string }) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0);
  return { oid, files: files.sort(byBytes), localOnly: localOnly.sort(byBytes), truncated: false };
}

function fileHistory(repo: MockRepo, path: string, skip: number, limit: number): FileHistory {
  const page = Math.min(limit > 0 ? limit : 200, 1000);
  const commits = [...ancestors(repo, repo.head.oid)]
    .map((oid) => repo.byOid.get(oid))
    .filter((c): c is MockCommit => c !== undefined)
    .sort((a, b) => b.time - a.time || b.seq - a.seq);
  const all: FileHistory["entries"] = [];
  let current = path;
  for (const c of commits) {
    const f = commitFiles(repo, c).find((x) => x.path === current);
    if (!f) continue;
    const author = personOf(c.person, c.time - (hashStr(c.oid) % 6 === 0 ? 1800 : 0));
    all.push({
      oid: c.oid, shortOid: c.oid.slice(0, 7), authorName: author.name, authorEmail: author.email, authorTime: author.time,
      subject: c.subject, status: f.status, path: f.path, oldPath: f.oldPath,
    });
    if (f.status === "renamed" && f.oldPath) current = f.oldPath;
  }
  const entries = all.slice(skip, skip + page);
  return { entries, hasMore: all.length > skip + page };
}

function fileImages(repo: MockRepo, spec: DiffSpec, path: string, oldPath: string | null): FileImages {
  const { status, seed } = diffSide(repo, spec, path);
  return mockFileImages(path, oldPath, seed, status);
}

// ---------------------------------------------------------------- write helpers

const ok = (message = ""): OpResult => ({ ok: true, message, conflicts: false });
const notOk = (message: string): OpResult => ({ ok: false, message, conflicts: false });
const conflict = (message: string): OpResult => ({ ok: false, message, conflicts: true });

const wtDirty = (repo: MockRepo) => repo.wt.staged.length + repo.wt.unstaged.filter((f) => f.status !== "untracked").length > 0;
const wouldConflict = (name: string) => /spike|conflict/i.test(name);

function enterConflictState(repo: MockRepo, kind: "merging" | "rebasing" | "cherryPicking" | "reverting", theirs: string): void {
  repo.state = kind;
  const pool = repo.filePool;
  const found = genericConflicts([pool[1 % pool.length], pool[4 % pool.length]]);
  repo.conflicts = new Map(found.map((c) => [c.path, c]));
  repo.wt.conflicted = found.map((c) => ({ path: c.path, oldPath: null, status: "conflicted", additions: null, deletions: null, binary: false }));
  const head = repo.byOid.get(repo.head.oid);
  repo.conflictCtx = { theirs, replayed: kind === "rebasing" ? `${short(repo.head.oid)} ${head?.subject ?? ""}`.trim() : undefined };
  // the files on disk hold the conflict markers, like git leaves them
  for (const c of found) {
    const text = worktreeTextOf(c, markerLabels(repo.conflictCtx, kind === "rebasing"));
    if (text !== null) repo.worktree.set(c.path, text);
  }
}

// ---------------------------------------------------------------- conflicts (mirror of gitcore::conflicts)

/** The same checks as `check_path` of the Rust backend (same messages). A leading `-` is fine: every call uses `--` and literal pathspecs. */
function checkConflictPath(path: string): void {
  if (path === "") fail("empty path");
  if (/[\0\n\r]/.test(path)) fail(`Invalid path ${JSON.stringify(path)}: it contains a control character.`);
  if (path.startsWith("/") || path.split("/").includes("..")) fail(`path outside the repo: ${path}`);
}

function conflictOf(repo: MockRepo, path: string): MockConflict {
  return repo.conflicts.get(path) ?? fail(`${path} is no longer in conflict.`);
}

const isRebasing = (repo: MockRepo) => repo.state === "rebasing";

function conflictLabels(repo: MockRepo): ConflictLabels {
  const ctx = repo.conflictCtx;
  const branch = repo.head.branch ?? `HEAD ${short(repo.head.oid)}`;
  const ours = isRebasing(repo) && ctx?.replayed ? `${branch} (${ctx.replayed})` : branch;
  return { ours, theirs: ctx?.theirs ?? "Theirs", base: "Base" };
}

/** The file is resolved: it leaves the conflict list and (like `git add`) shows up as staged. */
function markConflictResolved(repo: MockRepo, path: string, status: "modified" | "deleted"): void {
  repo.conflicts.delete(path);
  repo.wt.conflicted = repo.wt.conflicted.filter((f) => f.path !== path);
  const next = toFileChange(path, null, status, "wt-staged-" + path);
  const prev = repo.wt.staged.findIndex((f) => f.path === path);
  if (prev >= 0) repo.wt.staged[prev] = next;
  else repo.wt.staged.push(next);
}

function rebaseOnto(repo: MockRepo, ontoOid: string): string {
  const ancOnto = ancestors(repo, ontoOid);
  const unique = [...ancestors(repo, repo.head.oid)].filter((o) => !ancOnto.has(o)).map((o) => repo.byOid.get(o) as MockCommit).sort((a, b) => a.seq - b.seq);
  if (unique.length === 0) return ontoOid;
  const inUnique = new Set(unique.map((c) => c.oid));
  const map = new Map<string, string>();
  const t = Math.floor(Date.now() / 1000);
  let tip = ontoOid;
  for (const c of unique) {
    if (c.parents.length > 1) {
      map.set(c.oid, map.get(c.parents[0]) ?? tip);
      continue;
    }
    const parent = c.parents[0] && inUnique.has(c.parents[0]) ? map.get(c.parents[0]) ?? tip : ontoOid;
    const copy = makeCommit(repo, [parent], c.subject, c.body, t);
    copy.person = c.person;
    map.set(c.oid, copy.oid);
    tip = copy.oid;
  }
  return tip;
}

function wtStatusCounts(repo: MockRepo): string {
  return `${repo.wt.staged.length} file${repo.wt.staged.length === 1 ? "" : "s"} changed`;
}

// ---------------------------------------------------------------- commit and merge helpers

/** The identity of the fake user: what `Signed-off-by` carries. */
const SIGNOFF = `Signed-off-by: ${PEOPLE[0].name} <${PEOPLE[0].email}>`;
/** A `merge --no-commit` waiting for its commit. */
const pendingMerges = new WeakMap<MockRepo, { oid: string; source: string }>();

const hasLine = (text: string, line: string): boolean => text.split("\n").some((l) => l.trimEnd() === line);

/** Adds a trailer like git: right under an existing trailer block, else after a blank line. */
function withTrailer(message: string, line: string): string {
  const paragraphs = message.split(/\n\n/);
  const last = paragraphs[paragraphs.length - 1].split("\n");
  const inBlock = paragraphs.length > 1 && last.every((l) => /^[A-Za-z][A-Za-z0-9-]*: /.test(l));
  return message + (inBlock ? "\n" : "\n\n") + line;
}

const MERGE_MODES: readonly string[] = ["ff", "noFf", "ffOnly", "squash"];

/** Reads the `opts` argument of `merge` as strictly as serde does: a wrong type or mode is an error. */
function mergeOptsOf(v: unknown): MergeOpts {
  const o = (v ?? {}) as Record<string, unknown>;
  const mode = o.mode ?? "ff";
  if (typeof mode !== "string" || !MERGE_MODES.includes(mode)) fail(`invalid args \`opts\` for command \`merge\`: unknown variant \`${String(mode)}\``);
  if (o.message != null && typeof o.message !== "string") fail("invalid args `opts` for command `merge`: invalid type for `message`");
  return { mode: mode as MergeMode, message: typeof o.message === "string" ? o.message : null, noCommit: o.noCommit === true, allowUnrelatedHistories: o.allowUnrelatedHistories === true };
}

// ---------------------------------------------------------------- command handlers

interface Ctx {
  delay: number;
  git(repo: MockRepo | null, args: string[], out?: ConsoleOut): void;
}

type Handler = (a: Args, c: Ctx) => unknown;

const READ_FAST = new Set(["log_rows", "log_find", "log_close", "workspace_load", "workspace_save_ui", "project_set_active", "project_remove", "auth_reply", "set_auth_prefs", "credentials_clear", "spell_suggest"]);

const handlers: Record<string, Handler> = {
  // ---- workspace
  workspace_load: () => structuredClone(workspace),
  workspace_save_ui: (a) => {
    workspace.ui = a.ui ?? {};
  },
  project_add: (a) => {
    const path = str(a.path).replace(/\/+$/, "");
    const name = path.split("/").pop() || "project";
    const existing = workspace.projects.find((p) => p.path === path);
    if (existing) return structuredClone(existing);
    const kind = folderKind(path);
    if (kind === "deep") failCode(ERR_DEEP_REPOSITORY, DEEP_MESSAGE);
    if (kind !== "repo") failCode(ERR_NO_REPOSITORY, `No Git repository found in ${str(a.path)}`);
    const defs: [string, string][] = [[path, name], [`${path}/api`, "api"], [`${path}/web`, "web"]];
    const project: Project = { id: "p-" + hex40(path).slice(0, 8), name: uniqueProjectName(name, workspace.projects), path, repos: [] };
    for (const [p, n] of defs) project.repos.push({ id: repoId(p), name: n, path: p });
    workspace.projects.push(project);
    for (const info of project.repos) registerRepo(info, genericScenario(info.name));
    workspace.activeProjectId = project.id;
    return structuredClone(project);
  },
  project_init_info: (a) => {
    const path = str(a.path).replace(/\/+$/, "");
    if (!path) fail("Cannot open : No such file or directory (os error 2)");
    checkCanInit(path);
    // like `git rev-parse --show-toplevel`: the repository that contains the folder, when there is one
    const parent = [...metas.values()].map((m) => m.info.path).filter((p) => path.startsWith(p + "/")).sort((x, y) => y.length - x.length)[0];
    return { path, name: path.split("/").pop() || path, defaultBranch: MOCK_DEFAULT_BRANCH, parentRepo: parent ?? null } satisfies InitInfo;
  },
  project_init: (a, c) => {
    const path = str(a.path).replace(/\/+$/, "");
    const branch = stringArg(a, "branch", "project_init").trim();
    // the same order of checks as `init_repository` in gitcore: the folder, then the branch
    checkCanInit(path);
    if (!branch) fail("Enter a branch name.");
    if (branch.startsWith("-")) fail(`Invalid branch name ${JSON.stringify(branch)}: it cannot start with '-'.`);
    // eslint-disable-next-line no-control-regex
    if (/[\u0000\n\r]/.test(branch)) fail(`Invalid branch name ${JSON.stringify(branch)}: it contains a control character.`);
    if (branch.includes("@{") || branch === "@" || branch === "HEAD" || validateRefName(branch) !== null) fail("This is not a valid branch name.");
    initializedFolders.add(path);
    const info: RepoInfo = { id: repoId(path), name: path.split("/").pop() || "project", path };
    registerRepo(info, { name: info.name, commits: 0, head: branch });
    c.git(null, ["init", `--initial-branch=${branch}`], { stdout: `Initialized empty Git repository in ${path}/.git/\n` });
    const project: Project = { id: "p-" + hex40(path).slice(0, 8), name: uniqueProjectName(info.name, workspace.projects), path, repos: [info] };
    workspace.projects.push(project);
    workspace.activeProjectId = project.id;
    return structuredClone(project);
  },
  project_remove: (a) => {
    // like `workspace::remove_project`: the next project (the previous one when it was the last) becomes active
    const id = str(a.projectId);
    const pos = workspace.projects.findIndex((p) => p.id === id);
    if (pos < 0) fail("unknown project");
    workspace.projects.splice(pos, 1);
    if (workspace.activeProjectId === id) workspace.activeProjectId = workspace.projects[Math.min(pos, workspace.projects.length - 1)]?.id ?? null;
  },
  project_rescan: (a) => {
    const p = workspace.projects.find((x) => x.id === str(a.projectId)) ?? fail("Project not found");
    // the mock finds the same repos again, so nothing changes
    return structuredClone(p);
  },
  project_set_active: (a) => {
    const p = workspace.projects.find((x) => x.id === str(a.projectId)) ?? fail("unknown project");
    workspace.activeProjectId = p.id;
    // the mock folders never lose their repositories, so the project is returned as it is
    return structuredClone(p);
  },
  repo_summaries: (a, c) => {
    return strs(a.repoIds).map((id) => {
      const repo = repoOf(id);
      c.git(repo, ["status", "--porcelain=v2", "--branch", "--show-stash"], { stdout: `# branch.oid ${repo.head.oid}\n# branch.head ${repo.head.branch ?? "(detached)"}\n` });
      return buildSummary(repo);
    });
  },
  project_rename: (a) => {
    const id = stringArg(a, "projectId", "project_rename");
    const name = stringArg(a, "name", "project_rename");
    const p = workspace.projects.find((x) => x.id === id) ?? fail("unknown project");
    const check = validateProjectName(name, workspace.projects, id);
    if (check.error !== undefined) fail(check.error);
    p.name = check.name;
    return structuredClone(p);
  },

  // the browser has no file manager: the call only checks that the folder belongs to a project, like the backend
  open_folder: (a) => {
    const path = stringArg(a, "path", "open_folder");
    const roots = workspace.projects.flatMap((p) => [p.path, ...p.repos.map((r) => r.path)]);
    if (!roots.some((r) => path === r || path.startsWith(r + "/"))) fail(`${path} is not a folder of an open project`);
    return null;
  },

  // ---- log
  log_open: (a, c) => {
    const q = a.query as LogQuery;
    const info = openLog(q);
    for (const id of q.repoIds) {
      const repo = repoOf(id);
      const args = ["log", "--topo-order", "--date-order", "--no-color", `--max-count=${q.maxCount || 50000}`, "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%s%x1e"];
      if (q.text) args.push(`--grep=${q.text}`, "-i");
      if (q.author) args.push(`--author=${q.author}`, "-i");
      args.push(...(q.refs.length ? q.refs : ["--branches", "--remotes", "--tags", "HEAD"]));
      if (q.path) args.push("--", q.path);
      c.git(repo, args);
    }
    return info;
  },
  log_rows: (a) => sessionRows(a),
  log_find: (a) => {
    const s = sessions.find((x) => x.id === num(a.sessionId));
    if (!s) return null;
    const oid = str(a.oid).toLowerCase();
    const repoId = optStr(a.repoId);
    const i = s.order.findIndex((o) => o.commit.oid.startsWith(oid) && (!repoId || o.repo.info.id === repoId));
    return i < 0 ? null : i;
  },
  log_close: (a) => {
    const i = sessions.findIndex((x) => x.id === num(a.sessionId));
    if (i >= 0) sessions.splice(i, 1);
  },

  // ---- read
  refs: (a, c) => {
    const repo = repoOf(a.repoId);
    c.git(repo, ["for-each-ref", "--format=%(objectname)%00%(*objectname)%00%(refname)%00%(HEAD)", "refs/heads", "refs/remotes", "refs/tags"]);
    return buildRefs(repo);
  },
  commit_details: (a, c) => {
    const repo = repoOf(a.repoId);
    const d = commitDetails(repo, str(a.oid));
    c.git(repo, ["show", "--no-patch", "--format=%H%n%P%n%an%n%ae%n%at%n%s%n%b", d.oid]);
    c.git(repo, ["diff-tree", "--no-commit-id", "--numstat", "-r", "-M", "--root", d.oid]);
    return d;
  },
  stash_untracked: (a, c) => {
    const repo = repoOf(a.repoId);
    const oid = str(a.oid);
    c.git(repo, ["rev-parse", "-q", "--verify", `${oid}^3^{commit}`]);
    const s = repo.stashes.find((x) => x.oid === oid);
    if (!s || untrackedOf(s).length === 0) return null;
    return { oid: stashUntrackedOid(s), files: stashUntrackedFiles(s) };
  },
  branches_containing: (a, c) => {
    const repo = repoOf(a.repoId);
    const oid = needRef(repo, str(a.oid));
    c.git(repo, ["branch", "-a", "--contains", oid, "--format=%(refname:short)"]);
    const out: string[] = [];
    for (const [n, o] of repo.branches) if (ancestors(repo, o).has(oid)) out.push(n);
    for (const [n, o] of repo.remotes) if (ancestors(repo, o).has(oid)) out.push(n);
    return out;
  },
  unpushed_count: (a, c) => {
    const repo = repoOf(a.repoId);
    const branch = str(a.branch);
    // like gitcore: the name is checked like a push branch, and `refs/heads/<branch>` is used, never a tag
    if (branch.startsWith("-") || /[\0\n\r]/.test(branch)) fail(`Invalid branch name "${branch}": it cannot start with '-' or contain a control character.`);
    if (branch.startsWith("+") || /[:^~]/.test(branch)) fail(`Invalid branch name "${branch}": it cannot start with '+' or contain ':', '^' or '~'.`);
    if (branch.includes("..")) fail(`Invalid branch name "${branch}": it cannot contain '..'.`);
    c.git(repo, ["rev-list", "--count", `refs/heads/${branch}`, "--not", "--remotes"]);
    const tip = repo.branches.get(branch) ?? fail(`fatal: bad revision 'refs/heads/${branch}'`);
    const onRemote = new Set<string>();
    for (const o of repo.remotes.values()) for (const x of ancestors(repo, o)) onRemote.add(x);
    let n = 0;
    for (const x of ancestors(repo, tip)) if (!onRemote.has(x)) n++;
    return n;
  },
  working_tree: (a, c): WorkingTree => {
    const repo = repoOf(a.repoId);
    c.git(repo, ["status", "--porcelain=v2", "-z", "--untracked-files=all"]);
    return {
      repoId: repo.info.id,
      staged: structuredClone(repo.wt.staged),
      unstaged: structuredClone(repo.wt.unstaged),
      conflicted: structuredClone(repo.wt.conflicted),
    };
  },
  file_diff: (a, c) => {
    const repo = repoOf(a.repoId);
    const spec = a.spec as DiffSpec;
    const context = num(a.context, 3);
    const path = str(a.path);
    const args = ["diff", "--no-color", `-U${context}`];
    if (spec.kind === "staged") args.push("--cached");
    if (spec.kind === "commit") args.push(`${spec.parent ?? spec.oid + "^"}`, spec.oid);
    c.git(repo, [...args, "--", path]);
    return fileDiff(repo, spec, path, optStr(a.oldPath), context);
  },
  file_images: (a, c) => {
    const repo = repoOf(a.repoId);
    const spec = a.spec as DiffSpec;
    const path = str(a.path);
    if (!isImagePath(path)) fail(`Not an image file: ${path}`);
    c.git(repo, spec.kind === "commit" ? ["cat-file", "blob", `${spec.oid}:${path}`] : ["cat-file", "blob", `:0:${path}`]);
    return fileImages(repo, spec, path, optStr(a.oldPath));
  },
  file_content: (a, c) => {
    const repo = repoOf(a.repoId);
    const rev = optStr(a.rev);
    c.git(repo, rev ? ["show", `${rev}:${str(a.path)}`] : ["cat-file", "--filters", str(a.path)]);
    return fileText(str(a.path), rev ?? "worktree");
  },
  list_files: (a, c) => {
    const repo = repoOf(a.repoId);
    c.git(repo, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
    return listFiles(repo.worktree, repo.ignored);
  },
  rev_tree: (a, c) => {
    const repo = repoOf(a.repoId);
    const rev = stringArg(a, "rev", "rev_tree").trim();
    const oid = repo.remotes.get(rev) ?? repo.branches.get(rev) ?? repo.tags.get(rev)?.oid ?? (rev === "HEAD" ? repo.head.oid : repo.byOid.get(rev)?.oid);
    c.git(repo, ["rev-parse", "-q", "--verify", `${rev}^{commit}`]);
    if (!oid) fail(`${rev} does not exist in this repository. Fetch, or choose another branch.`);
    c.git(repo, ["ls-tree", "-r", "-z", "--long", "--full-tree", oid]);
    c.git(repo, ["diff", "--no-color", "--no-ext-diff", "--no-renames", "--ignore-submodules=dirty", "--name-status", "-z", oid, "--"]);
    return revTree(repo, oid);
  },
  rev_grep: (a, c) => {
    const repo = repoOf(a.repoId);
    const rev = stringArg(a, "rev", "rev_grep").trim();
    const oid = repo.remotes.get(rev) ?? repo.branches.get(rev) ?? repo.tags.get(rev)?.oid ?? (rev === "HEAD" ? repo.head.oid : repo.byOid.get(rev)?.oid);
    c.git(repo, ["rev-parse", "-q", "--verify", `${rev}^{commit}`]);
    if (!oid) fail(`${rev} does not exist in this repository. Fetch, or choose another branch.`);
    const q = a.query as GrepQuery;
    if (q.pattern !== "") c.git(repo, ["grep", "-n", "-I", "--null", "--no-color", ...(q.caseSensitive ? [] : ["-i"]), ...(q.wholeWord ? ["-w"] : []), q.regex ? "-P" : "-F", "-e", q.pattern, oid, "--"]);
    // the files of the revision with the text `file_content` gives them; a picture is binary
    const files = revTree(repo, oid).files
      .filter((f) => f.kind === "file" && !(isImagePath(f.path) && !f.path.toLowerCase().endsWith(".svg")))
      .map((f) => [f.path, fileText(f.path, oid)] as const)
      .filter(([, text]) => !isBinary(text));
    return grepFiles(files, q);
  },
  file_history: (a, c) => {
    const repo = repoOf(a.repoId);
    const path = stringArg(a, "path", "file_history").replace(/\/+$/, "");
    const bad = filePathError(path);
    if (bad) fail(bad);
    c.git(repo, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
    c.git(repo, ["--literal-pathspecs", "log", "--follow", "-z", "-M", "--name-status", "--no-color", "--max-count=201", `--skip=${num(a.skip)}`, "HEAD", "--", path]);
    return fileHistory(repo, path, num(a.skip), num(a.limit));
  },
  read_text_file: (a) => {
    const repo = repoOf(a.repoId);
    const path = stringArg(a, "path", "read_text_file");
    const key = readableFile(repo, path);
    const text = repo.worktree.get(key) ?? "";
    // A real picture holds NUL bytes, so the backend reads it as binary. An SVG is text.
    const picture = isImagePath(path) && !path.toLowerCase().endsWith(".svg");
    return picture ? { content: "", version: versionOf(text), binary: true, tooLarge: false } : readText(text);
  },
  read_ignore_file: (a, c) => {
    const repo = repoOf(a.repoId);
    const target = ignoreTargetArg(a, "read_ignore_file");
    if (target === "exclude") c.git(repo, ["rev-parse", "--git-path", "info/exclude"]);
    if (target === "global") c.git(repo, ["config", "--global", "--path", "--get", "core.excludesFile"]);
    return { content: ignoreText(repo, target), path: ignorePath(repo, target), ignoreCase: false, localExcludesFile: null, canInsert: true } satisfies IgnoreFile;
  },
  last_commit_message: (a, c) => {
    const repo = repoOf(a.repoId);
    c.git(repo, ["log", "-1", "--format=%B"]);
    const h = repo.byOid.get(repo.head.oid);
    return h ? (h.body ? `${h.subject}\n\n${h.body}` : h.subject) : "";
  },

  // ---- index and working tree
  stage: (a, c) => {
    const repo = repoOf(a.repoId);
    const paths = strs(a.paths);
    for (const p of paths) {
      for (const list of [repo.wt.unstaged, repo.wt.conflicted]) {
        const i = list.findIndex((f) => f.path === p);
        if (i < 0) continue;
        const [f] = list.splice(i, 1);
        repo.conflicts.delete(p);
        // Staging the deletion of a file that is staged as added leaves nothing: no index entry, no file.
        const was = repo.wt.staged.findIndex((s) => s.path === p);
        if (f.status === "deleted" && was >= 0 && repo.wt.staged[was].status === "added") {
          repo.wt.staged.splice(was, 1);
          continue;
        }
        const status = f.status === "untracked" ? "added" : f.status === "conflicted" ? "modified" : f.status;
        const prev = repo.wt.staged.findIndex((s) => s.path === p);
        const next = f.status === "conflicted" ? toFileChange(p, null, "modified", "wt-staged-" + p) : { ...f, status };
        if (prev >= 0) repo.wt.staged[prev] = next;
        else repo.wt.staged.push(next);
      }
    }
    c.git(repo, ["add", "--", ...paths]);
    emitChanged(repo);
  },
  unstage: (a, c) => {
    const repo = repoOf(a.repoId);
    const paths = strs(a.paths);
    // Like the backend (`git reset -q -- paths`): the index only, and a path that is not staged (a stale row) is skipped, never an error.
    for (const p of paths) {
      const i = repo.wt.staged.findIndex((f) => f.path === p);
      if (i < 0) continue;
      const [f] = repo.wt.staged.splice(i, 1);
      const un = repo.wt.unstaged;
      const same = un.findIndex((u) => u.path === p);
      if (f.status === "added" || f.status === "renamed") {
        // An added file that was deleted from disk leaves no index entry and no file: the path goes. Otherwise it is untracked.
        if (same >= 0 && un[same].status === "deleted") un.splice(same, 1);
        else if (same >= 0) un[same] = { ...un[same], status: "untracked" };
        else un.push({ ...f, status: "untracked", oldPath: null });
        // The old side of a rename is a deletion in the worktree.
        if (f.status === "renamed" && f.oldPath && !un.some((u) => u.path === f.oldPath)) un.push(toFileChange(f.oldPath, null, "deleted", "wt-unstaged-" + f.oldPath));
      } else if (same < 0) un.push(f);
    }
    c.git(repo, ["reset", "-q", "--", ...paths]);
    emitChanged(repo);
  },
  discard: (a, c) => {
    const repo = repoOf(a.repoId);
    const paths = strs(a.paths);
    repo.wt.unstaged = repo.wt.unstaged.filter((f) => !paths.includes(f.path));
    repo.wt.conflicted = repo.wt.conflicted.filter((f) => !paths.includes(f.path));
    for (const p of paths) repo.conflicts.delete(p);
    c.git(repo, ["restore", "--worktree", "--", ...paths]);
    emitChanged(repo);
  },
  write_text_file: (a) => {
    const repo = repoOf(a.repoId);
    const path = stringArg(a, "path", "write_text_file");
    const content = stringArg(a, "content", "write_text_file");
    const expected = optStr(a.expectedVersion);
    const refused = filePathError(path);
    if (refused !== null) fail(refused);
    const key = fileKey(path);
    const current = repo.worktree.get(key);
    if (current === undefined && isFolder(repo.worktree, key)) fail(`not a regular file: ${path}`);
    if (expected !== null && (current === undefined || versionOf(current) !== expected)) fail(CHANGED_ON_DISK);
    repo.worktree.set(key, content);
    emitChanged(repo);
    return versionOf(content);
  },
  append_ignore_rules: (a, c) => {
    const repo = repoOf(a.repoId);
    const target = ignoreTargetArg(a, "append_ignore_rules");
    const patterns = stringList(a, "patterns", "append_ignore_rules");
    for (const p of patterns) {
      const refused = ignorePatternError(p);
      if (refused !== null) fail(refused);
    }
    if (target === "exclude") c.git(repo, ["rev-parse", "--git-path", "info/exclude"]);
    if (target === "global") c.git(repo, ["config", "--global", "--path", "--get", "core.excludesFile"]);
    const { text, added } = appendIgnoreLines(ignoreText(repo, target), patterns);
    if (added.length === 0) return added;
    storeIgnoreText(repo, target, text);
    return added;
  },
  append_ignore_blocks: (a, c) => {
    const repo = repoOf(a.repoId);
    const target = ignoreTargetArg(a, "append_ignore_blocks");
    const raw = a.blocks;
    if (raw === undefined) fail("invalid args `blocks` for command `append_ignore_blocks`: command append_ignore_blocks missing required key blocks");
    const blocks = raw as IgnoreBlock[];
    const order = stringList(a, "order", "append_ignore_blocks");
    for (const b of blocks) {
      const refused = blockError(b);
      if (refused !== null) fail(refused);
    }
    if (target === "exclude") c.git(repo, ["rev-parse", "--git-path", "info/exclude"]);
    if (target === "global") c.git(repo, ["config", "--global", "--path", "--get", "core.excludesFile"]);
    const { text, added } = appendIgnoreBlocks(ignoreText(repo, target), blocks, order);
    if (added.length === 0) return added;
    storeIgnoreText(repo, target, text);
    return added;
  },
  stage_hunk: (a, c) => {
    const repo = repoOf(a.repoId);
    const path = str(a.path);
    const reverse = bool(a.reverse);
    const staged = repo.wt.staged.findIndex((f) => f.path === path);
    if (!reverse && staged < 0) repo.wt.staged.push(toFileChange(path, null, "modified", "wt-staged-" + path));
    if (reverse && staged >= 0) repo.wt.staged.splice(staged, 1);
    c.git(repo, ["apply", "--cached", ...(reverse ? ["-R"] : []), "--unidiff-zero=false", "-"]);
    emitChanged(repo);
  },
  discard_hunk: (a, c) => {
    const repo = repoOf(a.repoId);
    c.git(repo, ["apply", "-R", "--unidiff-zero=false", "-"]);
    emitChanged(repo);
  },
  commit: (a, c) => {
    const repo = repoOf(a.repoId);
    const amend = bool(a.amend);
    const head = repo.byOid.get(repo.head.oid);
    let message = str(a.message).trim();
    // like the backend: an empty message with amend keeps the previous one
    if (!message && amend && head) message = head.body ? `${head.subject}\n\n${head.body}` : head.subject;
    if (!message) fail("Aborting commit due to empty commit message.", "Aborting commit due to empty commit message.");
    if (repo.wt.staged.length === 0 && !amend && !pendingMerges.has(repo)) return notOk("nothing to commit");
    requireIdentity(repo.info.id);
    const signOff = bool(a.signOff) && !hasLine(message, SIGNOFF);
    if (signOff) message = withTrailer(message, SIGNOFF);
    const [subject, ...rest] = message.split("\n");
    const pending = pendingMerges.get(repo);
    const parents = pending ? [repo.head.oid, pending.oid] : amend && head ? head.parents : repo.head.oid ? [repo.head.oid] : [];
    const n = wtStatusCounts(repo);
    const commit = makeCommit(repo, parents, subject, rest.join("\n").trim());
    advanceHead(repo, commit.oid);
    repo.wt.staged = [];
    if (pending) {
      pendingMerges.delete(repo);
      repo.state = "clean";
    }
    c.git(repo, ["commit", ...(amend ? ["--amend"] : []), ...(signOff ? ["--signoff"] : []), "-m", subject], { stdout: `[${repo.head.branch ?? "HEAD detached"} ${short(commit.oid)}] ${subject}\n ${n}\n` });
    emitChanged(repo);
    return ok(`[${repo.head.branch ?? "HEAD"} ${short(commit.oid)}] ${subject}\n ${n}`);
  },
  commit_paths: (a, c) => {
    const repo = repoOf(a.repoId);
    const paths = strs(a.paths);
    if (paths.length === 0) fail("no files to commit");
    let message = str(a.message).trim();
    if (!message) fail("Aborting commit due to empty commit message.", "Aborting commit due to empty commit message.");
    if (repo.state !== "clean" || pendingMerges.has(repo)) fail("fatal: cannot do a partial commit during a merge.", "fatal: cannot do a partial commit during a merge.");
    const inPaths = (f: FileChange) => paths.includes(f.path);
    // like the backend: the worktree content of tracked paths, and untracked files are added first
    if (!repo.wt.staged.some(inPaths) && !repo.wt.unstaged.some(inPaths)) fail("nothing to commit", "error: pathspec did not match any file(s) known to git");
    requireIdentity(repo.info.id);
    const signOff = bool(a.signOff) && !hasLine(message, SIGNOFF);
    if (signOff) message = withTrailer(message, SIGNOFF);
    const [subject, ...rest] = message.split("\n");
    const commit = makeCommit(repo, repo.head.oid ? [repo.head.oid] : [], subject, rest.join("\n").trim());
    advanceHead(repo, commit.oid);
    repo.wt.staged = repo.wt.staged.filter((f) => !inPaths(f));
    repo.wt.unstaged = repo.wt.unstaged.filter((f) => !inPaths(f));
    c.git(repo, ["commit", "--only", ...(signOff ? ["--signoff"] : []), "-m", subject, "--", ...paths], { stdout: `[${repo.head.branch ?? "HEAD detached"} ${short(commit.oid)}] ${subject}\n` });
    emitChanged(repo);
    return ok(`[${repo.head.branch ?? "HEAD"} ${short(commit.oid)}] ${subject}`);
  },

  // ---- branches
  checkout: (a, c) => {
    const repo = repoOf(a.repoId);
    const target = str(a.target);
    const newBranch = optStr(a.newBranch);
    if (repo.state !== "clean") return notOk(`error: you need to resolve your current index first (${repo.state} in progress)`);
    if (newBranch) {
      if (repo.branches.has(newBranch)) fail(`A branch named '${newBranch}' already exists`, `fatal: a branch named '${newBranch}' already exists`);
      const oid = needRef(repo, target);
      repo.branches.set(newBranch, oid);
      if (repo.remotes.has(target)) {
        repo.upstreams.set(newBranch, target);
        c.git(repo, ["checkout", "-b", newBranch, "--track", target], { stderr: `branch '${newBranch}' set up to track '${target}'.\nSwitched to a new branch '${newBranch}'\n` });
      } else {
        c.git(repo, ["checkout", "-b", newBranch, target], { stderr: `Switched to a new branch '${newBranch}'\n` });
      }
      repo.head = { branch: newBranch, oid };
    } else if (repo.branches.has(target)) {
      repo.head = { branch: target, oid: repo.branches.get(target) as string };
      c.git(repo, ["checkout", target], { stderr: `Switched to branch '${target}'\n` });
    } else if (repo.remotes.has(target)) {
      const local = splitRemoteRef(repo, target)?.branch ?? target.slice(target.indexOf("/") + 1);
      if (repo.branches.has(local)) {
        repo.head = { branch: local, oid: repo.branches.get(local) as string };
      } else {
        repo.branches.set(local, repo.remotes.get(target) as string);
        repo.upstreams.set(local, target);
        repo.head = { branch: local, oid: repo.remotes.get(target) as string };
      }
      c.git(repo, ["checkout", local], { stderr: `Switched to branch '${local}'\n` });
    } else {
      const oid = needRef(repo, target);
      repo.head = { branch: null, oid };
      c.git(repo, ["checkout", "--detach", target], { stderr: `HEAD is now at ${short(oid)}\n` });
    }
    emitChanged(repo);
    return ok(`Switched to ${repo.head.branch ? `branch '${repo.head.branch}'` : "detached HEAD " + short(repo.head.oid)}`);
  },
  branch_create: (a, c) => {
    const repo = repoOf(a.repoId);
    const name = str(a.name);
    if (!/^[A-Za-z0-9._/-]+$/.test(name) || name.endsWith("/") || name.includes("..")) fail(`'${name}' is not a valid branch name`, `fatal: '${name}' is not a valid branch name`);
    if (repo.branches.has(name)) fail(`A branch named '${name}' already exists`, `fatal: a branch named '${name}' already exists`);
    const oid = needRef(repo, str(a.startPoint, "HEAD"));
    repo.branches.set(name, oid);
    if (bool(a.checkout)) repo.head = { branch: name, oid };
    c.git(repo, bool(a.checkout) ? ["checkout", "-b", name, str(a.startPoint, "HEAD")] : ["branch", name, str(a.startPoint, "HEAD")]);
    emitChanged(repo);
    return ok(`Created branch '${name}' at ${short(oid)}`);
  },
  branch_delete: async (a, c) => {
    const repo = repoOf(a.repoId);
    const name = str(a.name);
    if (bool(a.remote)) {
      // like Rust: the name must be "<remote>/<branch>" with a configured remote
      const split = splitRemoteRef(repo, name);
      if (!split) fail(`${name} does not belong to a configured remote`, `error: '${name}' does not belong to a configured remote`);
      const { remote, branch } = split;
      const auth = await beginAuth(emit, repo.info.id, repo.url, "git push");
      if (!repo.remotes.has(name)) fail(`remote ref does not exist: ${name}`, `error: unable to delete '${branch}': remote ref does not exist`);
      repo.remotes.delete(name);
      c.git(repo, ["push", remote, "--delete", branch], { stderr: `To ${repo.url}\n - [deleted]         ${branch}\n` });
      emitChanged(repo);
      auth.commit();
      return ok(`Deleted remote branch ${name}`);
    }
    const oid = repo.branches.get(name);
    if (!oid) fail(`Branch '${name}' not found`, `error: branch '${name}' not found.`);
    if (repo.head.branch === name) fail(`Cannot delete the branch '${name}' which is checked out`, `error: cannot delete branch '${name}' used by worktree`);
    const mainTip = repo.branches.get("main") ?? repo.head.oid;
    if (!bool(a.force) && !ancestors(repo, mainTip).has(oid) && !ancestors(repo, repo.head.oid).has(oid)) {
      fail(`The branch '${name}' is not fully merged`, `error: the branch '${name}' is not fully merged.\nIf you are sure you want to delete it, run 'git branch -D ${name}'.`);
    }
    repo.branches.delete(name);
    repo.upstreams.delete(name);
    repo.gone.delete(name);
    c.git(repo, ["branch", bool(a.force) ? "-D" : "-d", name], { stdout: `Deleted branch ${name} (was ${short(oid)}).\n` });
    emitChanged(repo);
    return ok(`Deleted branch ${name} (was ${short(oid)}).`);
  },
  branch_rename: (a, c) => {
    const repo = repoOf(a.repoId);
    const oldName = str(a.oldName);
    const newName = str(a.newName);
    const oid = repo.branches.get(oldName) ?? fail(`Branch '${oldName}' not found`, `error: refname refs/heads/${oldName} not found`);
    if (repo.branches.has(newName)) fail(`A branch named '${newName}' already exists`, `fatal: a branch named '${newName}' already exists.`);
    repo.branches.delete(oldName);
    repo.branches.set(newName, oid);
    const up = repo.upstreams.get(oldName);
    if (up) {
      repo.upstreams.delete(oldName);
      repo.upstreams.set(newName, up);
    }
    if (repo.head.branch === oldName) repo.head.branch = newName;
    c.git(repo, ["branch", "-m", oldName, newName]);
    emitChanged(repo);
    return ok(`Branch '${oldName}' renamed to '${newName}'`);
  },

  // ---- integration
  merge: (a, c) => {
    const repo = repoOf(a.repoId);
    const target = str(a.target);
    if (target.startsWith("-") || /[\0\n\r]/.test(target)) fail(`Invalid branch or revision "${target}": it cannot start with '-'.`);
    const opts = mergeOptsOf(a.opts);
    const invalid = checkMergeOpts(opts);
    if (invalid) fail(invalid);
    const oid = needRef(repo, target);
    // what the backend runs: the options, then `--end-of-options` and the target
    const margs = mergeArgs(opts, target);
    const gitArgs = ["merge", ...margs.slice(0, -1), "--end-of-options", target];
    const message = effectiveMessage(opts.message);
    if (ancestors(repo, repo.head.oid).has(oid)) {
      c.git(repo, gitArgs, { stdout: "Already up to date.\n" });
      return ok("Already up to date.");
    }
    const fastForward = ancestors(repo, oid).has(repo.head.oid);
    if (opts.mode === "ffOnly" && !fastForward) {
      c.git(repo, gitArgs, { stderr: "hint: Diverging branches can't be fast-forwarded, you need to either:\nhint: \nhint: \tgit merge --no-ff\nhint: \nhint: or:\nhint: \nhint: \tgit rebase\nhint: \nhint: Disable this message with \"git config advice.diverging false\"\nfatal: Not possible to fast-forward, aborting.\n", exit: 128 });
      fail("Cannot fast-forward: the branches have diverged. Choose another merge mode.", "fatal: Not possible to fast-forward, aborting.");
    }
    if (wouldConflict(target)) {
      enterConflictState(repo, "merging", target);
      c.git(repo, gitArgs, { stdout: `Auto-merging ${repo.wt.conflicted[0].path}\nCONFLICT (content): Merge conflict in ${repo.wt.conflicted[0].path}\nAutomatic merge failed; fix conflicts and then commit the result.\n`, exit: 1 });
      emitChanged(repo);
      return conflict(`CONFLICT (content): Merge conflict in ${repo.wt.conflicted[0].path}\nAutomatic merge failed; fix conflicts and then commit the result.`);
    }
    const mode: MergeMode = opts.mode;
    // `--no-commit` in "fast-forward when possible" goes out as `--no-ff` (git would fast-forward and ignore --no-commit)
    const fastForwards = fastForward && (mode === "ffOnly" || (mode === "ff" && !opts.noCommit));
    if (fastForwards) {
      advanceHead(repo, oid);
      c.git(repo, gitArgs, { stdout: `Updating ${short(repo.head.oid)}..${short(oid)}\nFast-forward\n` });
    } else if (mode === "squash") {
      repo.wt.staged = commitFiles(repo, repo.byOid.get(oid) as MockCommit).slice(0, 3);
      c.git(repo, gitArgs, { stdout: "Automatic merge went well; stopped before committing as requested\nSquash commit -- not updating HEAD\n" });
    } else if (opts.noCommit) {
      // stops with the merge in progress: the changes are staged, the commit box finishes it
      repo.wt.staged = commitFiles(repo, repo.byOid.get(oid) as MockCommit).slice(0, 3);
      repo.state = "merging";
      pendingMerges.set(repo, { oid, source: target });
      c.git(repo, gitArgs, { stdout: "Automatic merge went well; stopped before committing as requested\n" });
    } else {
      const kind = repo.branches.has(target) ? "branch" : repo.remotes.has(target) ? "remote" : repo.tags.has(target) ? "tag" : "commit";
      const text = message ?? defaultMergeMessage(target, repo.head.branch ?? "HEAD", kind);
      const [subject, ...rest] = text.trim().split("\n");
      const m = makeCommit(repo, [repo.head.oid, oid], subject, rest.join("\n").trim());
      advanceHead(repo, m.oid);
      c.git(repo, gitArgs, { stdout: "Merge made by the 'ort' strategy.\n" });
    }
    emitChanged(repo);
    return ok(fastForwards ? "Fast-forward" : mode === "squash" ? "Squash commit -- not updating HEAD" : "Merge made by the 'ort' strategy.");
  },
  rebase: (a, c) => {
    const repo = repoOf(a.repoId);
    const onto = str(a.onto);
    const oid = needRef(repo, onto);
    if (!repo.head.branch) return notOk("fatal: cannot rebase: you are not on a branch");
    if (ancestors(repo, oid).has(repo.head.oid) && oid !== repo.head.oid) {
      advanceHead(repo, oid);
      c.git(repo, ["rebase", onto], { stderr: `Successfully rebased and updated refs/heads/${repo.head.branch}.\n` });
      emitChanged(repo);
      return ok("Fast-forwarded");
    }
    if (wouldConflict(onto)) {
      enterConflictState(repo, "rebasing", onto);
      c.git(repo, ["rebase", onto], { stdout: `CONFLICT (content): Merge conflict in ${repo.wt.conflicted[0].path}\nerror: could not apply ${short(repo.head.oid)}... \n`, exit: 1 });
      emitChanged(repo);
      return conflict(`CONFLICT (content): Merge conflict in ${repo.wt.conflicted[0].path}`);
    }
    const tip = rebaseOnto(repo, oid);
    advanceHead(repo, tip);
    c.git(repo, ["rebase", onto], { stderr: `Successfully rebased and updated refs/heads/${repo.head.branch}.\n` });
    emitChanged(repo);
    return ok(`Successfully rebased and updated refs/heads/${repo.head.branch}.`);
  },
  cherry_pick: (a, c) => {
    const repo = repoOf(a.repoId);
    const oids = strs(a.oids).map((o) => needRef(repo, o));
    for (const oid of oids) {
      const src = repo.byOid.get(oid) as MockCommit;
      const copy = makeCommit(repo, [repo.head.oid], src.subject, src.body);
      copy.person = src.person;
      advanceHead(repo, copy.oid);
    }
    c.git(repo, ["cherry-pick", ...oids.map(short)]);
    emitChanged(repo);
    return ok(`Cherry-picked ${oids.length} commit${oids.length === 1 ? "" : "s"}`);
  },
  revert: (a, c) => {
    const repo = repoOf(a.repoId);
    const oid = needRef(repo, str(a.oid));
    const src = repo.byOid.get(oid) as MockCommit;
    const rev = makeCommit(repo, [repo.head.oid], `Revert "${src.subject}"`, `This reverts commit ${oid}.`);
    advanceHead(repo, rev.oid);
    c.git(repo, ["revert", "--no-edit", oid]);
    emitChanged(repo);
    return ok(`Reverted ${short(oid)}`);
  },
  reset: (a, c) => {
    const repo = repoOf(a.repoId);
    const target = str(a.target);
    const mode = str(a.mode, "mixed") as ResetMode;
    const oid = needRef(repo, target);
    advanceHead(repo, oid);
    if (mode === "hard") {
      repo.wt.staged = [];
      repo.wt.unstaged = repo.wt.unstaged.filter((f) => f.status === "untracked");
    } else if (mode === "mixed") {
      for (const f of repo.wt.staged) repo.wt.unstaged.push({ ...f, status: f.status === "added" ? "untracked" : f.status });
      repo.wt.staged = [];
    }
    c.git(repo, ["reset", `--${mode}`, target], { stdout: mode === "hard" ? `HEAD is now at ${short(oid)} ${repo.byOid.get(oid)?.subject ?? ""}\n` : "" });
    emitChanged(repo);
    return ok(`HEAD is now at ${short(oid)}`);
  },
  op_continue: (a, c) => {
    const repo = repoOf(a.repoId);
    if (repo.state === "clean") return notOk("No operation in progress");
    const kind = repo.state;
    const sub = kind === "rebasing" ? "rebase" : kind === "merging" ? "merge" : kind === "cherryPicking" ? "cherry-pick" : "revert";
    if (repo.wt.conflicted.length > 0) {
      c.git(repo, [sub, "--continue"], { stderr: "error: Committing is not possible because you have unmerged files.\n", exit: 1 });
      return conflict(`${repo.wt.conflicted.length} files still have conflicts`);
    }
    repo.state = "clean";
    pendingMerges.delete(repo);
    repo.conflicts.clear();
    repo.conflictCtx = null;
    c.git(repo, [sub, "--continue"], { stdout: "Successfully rebased\n" });
    emitChanged(repo);
    return ok("Operation completed");
  },
  op_abort: (a, c) => {
    const repo = repoOf(a.repoId);
    if (repo.state === "clean") return notOk("No operation in progress");
    const sub = repo.state === "rebasing" ? "rebase" : repo.state === "merging" ? "merge" : repo.state === "cherryPicking" ? "cherry-pick" : "revert";
    repo.state = "clean";
    repo.wt.conflicted = [];
    if (pendingMerges.delete(repo)) repo.wt.staged = [];
    repo.conflicts.clear();
    repo.conflictCtx = null;
    c.git(repo, [sub, "--abort"]);
    emitChanged(repo);
    return ok("Operation aborted");
  },
  op_skip: (a, c) => {
    const repo = repoOf(a.repoId);
    if (repo.state === "clean") return notOk("No operation in progress");
    const sub = repo.state === "rebasing" ? "rebase" : "cherry-pick";
    repo.state = "clean";
    repo.wt.conflicted = [];
    repo.conflicts.clear();
    repo.conflictCtx = null;
    c.git(repo, [sub, "--skip"]);
    emitChanged(repo);
    return ok("Skipped");
  },

  // ---- remotes
  fetch: async (a, c) => {
    const repo = repoOf(a.repoId);
    const auth = await beginAuth(emit, repo.info.id, repo.url, "git fetch", { silent: bool(a.background) });
    repo.fetches++;
    const remote = optStr(a.remote);
    const args = ["fetch", ...(remote ? [remote] : ["--all"]), ...(bool(a.prune) ? ["--prune"] : [])];
    let message = "";
    // every third fetch of a repo brings one new commit on origin/main
    if (repo.fetches % 3 === 0) {
      const tip = repo.remotes.get("origin/main") ?? repo.head.oid;
      const commit = makeCommit(repo, [tip], "Bump dependencies", "", Math.floor(Date.now() / 1000) - 60);
      commit.person = 1 + (repo.fetches % 5);
      repo.remotes.set("origin/main", commit.oid);
      message = `From ${repo.url}\n   ${short(tip)}..${short(commit.oid)}  main       -> origin/main`;
    }
    c.git(repo, args, { stderr: message, background: bool(a.background) });
    emitChanged(repo);
    auth.commit();
    return ok(message || "Already up to date.");
  },
  pull: async (a, c) => {
    const repo = repoOf(a.repoId);
    const up = repo.head.branch ? repo.upstreams.get(repo.head.branch) : undefined;
    const upOid = up ? repo.remotes.get(up) : undefined;
    if (!repo.head.branch || !up || !upOid) return notOk("There is no tracking information for the current branch.");
    const auth = await beginAuth(emit, repo.info.id, repo.url, "git pull");
    const ab = aheadBehind(repo, repo.head.oid, upOid);
    const rebase = bool(a.rebase);
    if (ab.behind === 0) {
      c.git(repo, ["pull", ...(rebase ? ["--rebase"] : [])], { stdout: "Already up to date.\n" });
      auth.commit();
      return ok("Already up to date.");
    }
    if (ab.ahead === 0) advanceHead(repo, upOid);
    else if (rebase) advanceHead(repo, rebaseOnto(repo, upOid));
    else advanceHead(repo, makeCommit(repo, [repo.head.oid, upOid], `Merge branch '${repo.head.branch}' of ${repo.url}`).oid);
    c.git(repo, ["pull", ...(rebase ? ["--rebase"] : [])], { stdout: `Updating...\nFast-forward\n ${ab.behind} commits\n` });
    emitChanged(repo);
    auth.commit();
    return ok(`Pulled ${ab.behind} commit${ab.behind === 1 ? "" : "s"}`);
  },
  push: async (a, c) => {
    const repo = repoOf(a.repoId);
    const branch = optStr(a.branch) ?? repo.head.branch;
    if (!branch) fail("You are not on a branch", "fatal: You are not currently on a branch.");
    const upstream = repo.upstreams.get(branch);
    const upSplit = upstream ? splitRemoteRef(repo, upstream) : null;
    // `git push` without a refspec needs an upstream (push.default=simple) with the same branch name
    if (!optStr(a.branch)) {
      if (!upstream) {
        fail(`The current branch ${branch} has no upstream branch`, `fatal: The current branch ${branch} has no upstream branch.\nTo push the current branch and set the remote as upstream, use\n\n    git push --set-upstream origin ${branch}`);
      }
      if (upSplit && upSplit.branch !== branch) {
        fail(`The upstream branch of ${branch} (${upstream}) does not match its name`, `fatal: The upstream branch of your current branch does not match\nthe name of your current branch.  To push to the upstream branch\non the remote, use\n\n    git push ${upSplit.remote} HEAD:${upSplit.branch}\n\nTo push to the branch of the same name on the remote, use\n\n    git push ${upSplit.remote} HEAD`);
      }
    }
    const remote = optStr(a.remote) ?? upSplit?.remote ?? "origin";
    if (!remoteNamesOf(repo).includes(remote)) fail(`'${remote}' does not appear to be a git repository`, `fatal: '${remote}' does not appear to be a git repository`);
    const oid = repo.branches.get(branch) ?? fail(`Branch '${branch}' not found`, `error: src refspec ${branch} does not match any`);
    const auth = await beginAuth(emit, repo.info.id, repo.url, "git push");
    // like `git push <remote> <branch>`: the remote branch has the local name, whatever the upstream is
    const key = `${remote}/${branch}`;
    const remoteOid = repo.remotes.get(key);
    if (remoteOid && !bool(a.force) && !ancestors(repo, oid).has(remoteOid)) {
      const n = aheadBehind(repo, oid, remoteOid).behind;
      c.git(repo, ["push", "--porcelain", remote, `refs/heads/${branch}:refs/heads/${branch}`], {
        stderr: `To ${repo.url}\n!\trefs/heads/${branch}:refs/heads/${branch}\t[rejected] (fetch first)\n`, exit: 1,
      });
      fail(`Push rejected by ${remote}. The remote has ${n} new commit${n === 1 ? "" : "s"}. Pull, then push again.`, `! [rejected]        ${branch} -> ${branch} (fetch first)\nerror: failed to push some refs to '${repo.url}'`);
    }
    const n = remoteOid ? aheadBehind(repo, oid, remoteOid).ahead : ancestors(repo, oid).size;
    repo.remotes.set(key, oid);
    if (bool(a.setUpstream) || !repo.upstreams.has(branch)) repo.upstreams.set(branch, key);
    c.git(repo, ["push", "--porcelain", ...(bool(a.force) ? ["--force-with-lease"] : []), ...(bool(a.setUpstream) ? ["--set-upstream"] : []), remote, `refs/heads/${branch}:refs/heads/${branch}`], {
      stdout: `To ${repo.url}\n${remoteOid ? " " : "*"}\trefs/heads/${branch}:refs/heads/${branch}\t${remoteOid ? `${short(remoteOid)}..${short(oid)}` : "[new branch]"}\nDone\n`,
    });
    emitChanged(repo);
    auth.commit();
    return ok(`Pushed ${branch} (${n} commit${n === 1 ? "" : "s"})`);
  },

  // ---- authentication (mockAuth.ts)
  auth_reply: (a) => authReply(a),
  set_auth_prefs: (a) => setAuthPrefs(a),
  credentials_clear: () => credentialsClear(),

  // ---- git user name and email (mockIdentity.ts)
  identity_get: (a) => identityGet(typeof a.repoId === "string" ? repoOf(a.repoId).info.id : null),
  identity_set: (a, c) => {
    const scope = a.scope === "local" ? "local" : "global";
    const repo = typeof a.repoId === "string" ? repoOf(a.repoId) : null;
    return identitySet(scope, repo?.info.id ?? null, optStr(a.name), optStr(a.email), (args) => c.git(scope === "local" ? repo : null, args));
  },

  // ---- spell check (the real one is in the backend, `spell.rs`)
  spell_suggest: (a) => mockSpell(str(a.word)),

  // ---- stash and tags
  stash_save: (a, c) => {
    const repo = repoOf(a.repoId);
    const includeUntracked = bool(a.includeUntracked);
    // `paths` (a file selection) limits what is stashed; without it every change goes
    const only = Array.isArray(a.paths) && a.paths.length > 0 ? new Set((a.paths as unknown[]).map(String)) : null;
    const picked = (f: FileChange) => !only || only.has(f.path);
    const staged = bool(a.keepIndex) ? [] : repo.wt.staged.filter(picked);
    const unstaged = repo.wt.unstaged.filter((f) => picked(f) && (f.status !== "untracked" || includeUntracked));
    if (staged.length + unstaged.length === 0 && (only || !wtDirty(repo))) return notOk("No local changes to save");
    const head = repo.byOid.get(repo.head.oid);
    const message = optStr(a.message) || `WIP on ${repo.head.branch ?? "(no branch)"}: ${short(repo.head.oid)} ${head?.subject ?? ""}`;
    repo.stashes.forEach((s) => s.index++);
    repo.stashes.unshift({ index: 0, message, oid: hex40("stash" + Date.now() + Math.random()), base: repo.head.oid, time: Math.floor(Date.now() / 1000), staged, unstaged });
    if (!bool(a.keepIndex)) repo.wt.staged = repo.wt.staged.filter((f) => !staged.includes(f));
    repo.wt.unstaged = repo.wt.unstaged.filter((f) => !unstaged.includes(f));
    const pathspec = only ? ["--", ...only] : [];
    c.git(repo, ["stash", "push", ...(includeUntracked ? ["--include-untracked"] : []), ...(bool(a.keepIndex) ? ["--keep-index"] : []), ...(optStr(a.message) ? ["-m", optStr(a.message) as string] : []), ...pathspec], { stdout: `Saved working directory and index state ${message}\n` });
    emitChanged(repo);
    return ok(`Saved working directory and index state ${message}`);
  },
  stash_apply: (a, c) => stashRestore(a, c, false),
  stash_pop: (a, c) => stashRestore(a, c, true),
  stash_drop: (a, c) => {
    const repo = repoOf(a.repoId);
    const i = repo.stashes.findIndex((s) => s.index === num(a.index));
    if (i < 0) fail("No stash found", `error: stash@{${num(a.index)}} is not a valid reference`);
    const [s] = repo.stashes.splice(i, 1);
    repo.stashes.forEach((x, k) => (x.index = k));
    c.git(repo, ["stash", "drop", `stash@{${num(a.index)}}`], { stdout: `Dropped stash@{${num(a.index)}} (${short(s.oid)})\n` });
    emitChanged(repo);
    return ok(`Dropped stash@{${num(a.index)}}`);
  },
  tag_create: (a, c) => {
    const repo = repoOf(a.repoId);
    const name = str(a.name);
    if (repo.tags.has(name)) fail(`tag '${name}' already exists`, `fatal: tag '${name}' already exists`);
    const oid = needRef(repo, str(a.target, "HEAD"));
    const message = optStr(a.message);
    repo.tags.set(name, { oid, annotated: Boolean(message) });
    c.git(repo, ["tag", ...(message ? ["-a", "-m", message] : []), name, str(a.target, "HEAD")]);
    emitChanged(repo);
    return ok(`Created tag ${name}`);
  },
  tag_delete: (a, c) => {
    const repo = repoOf(a.repoId);
    const name = str(a.name);
    const t = repo.tags.get(name) ?? fail(`tag '${name}' not found`, `error: tag '${name}' not found.`);
    repo.tags.delete(name);
    c.git(repo, ["tag", "-d", name], { stdout: `Deleted tag '${name}' (was ${short(t.oid)})\n` });
    emitChanged(repo);
    return ok(`Deleted tag '${name}'`);
  },

  // ---- clone
  clone_repo: (a, c) => cloneRepo(a, c),
  clone_cancel: (a) => {
    const id = str(a.operationId);
    const running = runningClones.get(id);
    if (running) {
      running.cancelled = true;
      running.abort.abort(); // closes a login dialog that is open
    } else {
      rememberEarlyCancel(id);
    }
  },

  // ---- merge conflicts (PLAN.md 5.8)
  conflicts: (a, c): ConflictEntry[] => {
    const repo = repoOf(a.repoId);
    c.git(repo, ["ls-files", "--unmerged", "-z"]);
    const list = [...repo.conflicts.values()].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
    if (list.length > 0) c.git(repo, ["cat-file", "--batch"]);
    return list.map((x) => entryOf(x, isRebasing(repo)));
  },
  conflict_versions: (a, c): ConflictVersions => {
    const repo = repoOf(a.repoId);
    const path = str(a.path);
    checkConflictPath(path);
    const conflict = conflictOf(repo, path);
    c.git(repo, ["ls-files", "--unmerged", "-z", "--", path]);
    c.git(repo, ["cat-file", "--batch"]);
    return versionsOf(conflict, isRebasing(repo), conflictLabels(repo));
  },
  accept_side: (a, c) => {
    const repo = repoOf(a.repoId);
    const paths = strs(a.paths);
    const side = str(a.side);
    if (side !== "ours" && side !== "theirs") fail(`unknown variant \`${side}\`, expected \`ours\` or \`theirs\``);
    if (paths.length === 0) return;
    for (const p of paths) checkConflictPath(p);
    const found = paths.map((p) => conflictOf(repo, p));
    const st = sideStages(isRebasing(repo));
    const stageNo = side === "ours" ? st.yours : st.theirs;
    const keep = found.filter((x) => hasStage(x, stageNo));
    const remove = found.filter((x) => !hasStage(x, stageNo));
    if (keep.length > 0) {
      const names = keep.map((x) => x.path);
      c.git(repo, ["--literal-pathspecs", "checkout", stageNo === 2 ? "--ours" : "--theirs", "--", ...names]);
      c.git(repo, ["--literal-pathspecs", "add", "-A", "--", ...names]);
      for (const x of keep) {
        markConflictResolved(repo, x.path, "modified");
        const text = acceptedTextOf(x, stageNo);
        if (text !== null) repo.worktree.set(x.path, text);
      }
    }
    if (remove.length > 0) {
      const names = remove.map((x) => x.path);
      c.git(repo, ["--literal-pathspecs", "rm", "-q", "--", ...names]);
      for (const x of remove) {
        markConflictResolved(repo, x.path, "deleted");
        repo.worktree.delete(x.path);
      }
    }
    emitChanged(repo);
  },
  save_resolution: (a, c) => {
    const repo = repoOf(a.repoId);
    const path = str(a.path);
    const content = str(a.content);
    checkConflictPath(path);
    if (content.includes("\0")) fail("The result contains a NUL byte.");
    const conflict = conflictOf(repo, path);
    // all three versions must match; an omitted id means "absent" (like the backend)
    const now = currentOids(conflict, isRebasing(repo));
    if (now.ours !== optStr(a.expectedOursOid) || now.theirs !== optStr(a.expectedTheirsOid) || now.base !== optStr(a.expectedBaseOid)) {
      fail("The conflict changed. Reload the merge.");
    }
    if (!isTextConflict(conflict)) fail(`${path} is binary, not UTF-8 or too large: accept Yours or Theirs instead.`);
    // the worktree holds the merged text (the real command writes it with the line ending of the file)
    repo.worktree.set(path, conflict.eol === "crlf" ? content.replace(/\r?\n/g, "\r\n") : content);
    if (bool(a.resolved)) {
      c.git(repo, ["--literal-pathspecs", "add", "-A", "--", path]);
      markConflictResolved(repo, path, "modified");
    }
    emitChanged(repo);
  },
};

// ---------------------------------------------------------------- clone

const runningClones = new Map<string, { cancelled: boolean; abort: AbortController }>();
const CLONE_PHASES = ["Counting objects", "Compressing objects", "Receiving objects", "Resolving deltas", "Updating files"];

/** Cancels of clones that had not started yet, with their time (like `AppState::early_cancels` of the backend). */
const earlyCancels = new Map<string, number>();
const EARLY_CANCEL_TTL_MS = 60_000;
const EARLY_CANCEL_MAX = 64;

function rememberEarlyCancel(id: string, now = Date.now()): void {
  for (const [k, at] of earlyCancels) if (now - at >= EARLY_CANCEL_TTL_MS) earlyCancels.delete(k);
  while (earlyCancels.size >= EARLY_CANCEL_MAX) earlyCancels.delete(earlyCancels.keys().next().value as string);
  earlyCancels.set(id, now);
}

/** True (once) when this id was cancelled before its clone started. */
function takeEarlyCancel(id: string, now = Date.now()): boolean {
  const at = earlyCancels.get(id);
  earlyCancels.delete(id);
  return at !== undefined && now - at < EARLY_CANCEL_TTL_MS;
}

/** Target folders of the running clones: a second clone into one of them is refused. */
const runningTargets = new Set<string>();

/** The mock disk: every absolute folder exists, except one that has a segment named `missing`. */
const mockFolderExists = (p: string): boolean => !p.split(/[\\/]/).includes("missing");

/**
 * Clones into `parentDir/dirName` with the rules of the backend (`checkCloneInput`, the disk checks), emits
 * `clone-progress` events (about 3 s) and adds a fake repo to the project. A URL with "does-not-exist" fails like a
 * missing repository; `clone_cancel` stops it between two steps.
 */
async function cloneRepo(a: Args, c: Ctx): Promise<CloneResult> {
  const operationId = str(a.operationId);
  // like `begin_clone`: a cancel that came first ends the clone before anything else
  if (takeEarlyCancel(operationId)) fail("The operation was cancelled.");
  const url = str(a.url).trim();
  const parentDir = str(a.parentDir).trim().replace(/(.)[\\/]+$/, "$1");
  const dirName = str(a.dirName).trim();
  const opts = (a.opts ?? {}) as Partial<CloneOpts>;
  const target = (a.target ?? { kind: "newProject" }) as CloneTarget;
  const branch = opts.branch ?? null;
  const depth = opts.depth ?? null;
  const invalid = checkCloneInput({ url, parentDir, dirName, branch, depth });
  if (invalid) fail(invalid);
  if (!mockFolderExists(parentDir)) fail(`The parent folder ${parentDir} does not exist.`);
  const path = joinPath(parentDir, dirName);
  if (workspace.projects.some((p) => p.path === path || p.repos.some((r) => r.path === path))) fail(`The folder ${path} already exists and is not empty.`);
  let project: Project | undefined;
  if (target.kind === "project") {
    project = workspace.projects.find((p) => p.id === target.projectId) ?? fail("unknown project");
    if (parentDir !== project.path && !parentDir.startsWith(project.path + "/")) {
      fail(`The parent folder is outside the project folder ${project.path}. Choose a folder inside it, or add the clone to a new project.`);
    }
    // a rescan must find the clone: refuse a folder it skips (too deep, node_modules, a dot name...) before cloning
    const problem = notFoundReason(path, project.path);
    if (problem) fail(problem);
  }
  if (runningClones.has(operationId)) fail("This clone is already running.");
  if (runningTargets.has(path)) fail(`Another clone into ${path} is already running.`);
  const state = { cancelled: false, abort: new AbortController() };
  runningClones.set(operationId, state);
  runningTargets.add(path);
  const gitArgs = ["clone", "--progress", ...(branch ? ["--branch", branch] : []), ...(depth ? ["--depth", String(depth)] : []), ...(opts.recurseSubmodules ? ["--recurse-submodules"] : []), "--", url, path];
  try {
    // Like Rust: the clone runs as an interactive network command, so a private https URL asks for a login.
    let auth: AuthSession;
    try {
      auth = await beginAuth(emit, null, url, "git clone", { signal: state.abort.signal });
    } catch (e) {
      const err = e as { message?: string; detail?: string };
      c.git(null, gitArgs, { stderr: err.detail ?? err.message ?? "", exit: state.cancelled ? -1 : 128 });
      throw e;
    }
    if (/does-not-exist|nonexistent/i.test(url)) {
      await sleep(400);
      const detail = `Cloning into '${path}'...\nfatal: repository '${url}' does not exist\n`;
      c.git(null, gitArgs, { stderr: detail, exit: 128 });
      fail(`fatal: repository '${url}' does not exist`, detail);
    }
    const steps = depth ? 5 : 10;
    for (const phase of CLONE_PHASES) {
      for (let i = 0; i <= steps; i++) {
        if (state.cancelled) {
          c.git(null, gitArgs, { stderr: `Cloning into '${path}'...\n`, exit: -1 });
          fail("The operation was cancelled.");
        }
        const payload: CloneProgress = { operationId, phase, percent: Math.round((i / steps) * 100) };
        emit("clone-progress", payload);
        await sleep(60);
      }
    }
    const info: RepoInfo = { id: repoId(path), name: project ? path.slice(project.path.length + 1) : dirName, path };
    registerRepo(info, genericScenario(dirName));
    const meta = metas.get(info.id);
    if (meta) meta.url = url;
    let created = false;
    if (project) {
      project.repos.push(info);
    } else {
      created = true;
      project = { id: "p-" + hex40(path).slice(0, 8), name: uniqueProjectName(dirName, workspace.projects), path, repos: [info] };
      workspace.projects.push(project);
    }
    c.git(null, gitArgs, { stderr: `Cloning into '${path}'...\nReceiving objects: 100% (350/350), done.\n` });
    auth.commit();
    return { path, project: structuredClone(project), createdProject: created } satisfies CloneResult;
  } finally {
    runningClones.delete(operationId);
    runningTargets.delete(path);
  }
}

function stashRestore(a: Args, c: Ctx, drop: boolean): OpResult {
  const repo = repoOf(a.repoId);
  const idx = num(a.index);
  const s = repo.stashes.find((x) => x.index === idx) ?? fail("No stash found", `error: stash@{${idx}} is not a valid reference`);
  for (const f of s.unstaged) if (!repo.wt.unstaged.some((x) => x.path === f.path)) repo.wt.unstaged.push(f);
  for (const f of s.staged) if (!repo.wt.staged.some((x) => x.path === f.path)) repo.wt.staged.push(f);
  c.git(repo, ["stash", drop ? "pop" : "apply", `stash@{${idx}}`], { stdout: `On branch ${repo.head.branch ?? "(detached)"}\nChanges not staged for commit:\n` });
  if (drop) {
    repo.stashes = repo.stashes.filter((x) => x !== s);
    repo.stashes.forEach((x, k) => (x.index = k));
  }
  emitChanged(repo);
  return ok(drop ? `Dropped stash@{${idx}}` : "Applied");
}

/** The text of `.git/info/exclude` of each mock repo. A repo that is not here has an empty file. */
const excludeTexts = new WeakMap<MockRepo, string>();

/** The text of the global ignore file. It is one file for every mock repo, like on a real computer. */
let globalIgnoreText = "";

function ignoreText(repo: MockRepo, target: IgnoreTarget): string {
  if (target === "global") return globalIgnoreText;
  return target === "gitignore" ? (repo.worktree.get(".gitignore") ?? "") : (excludeTexts.get(repo) ?? "");
}

/** The path that `read_ignore_file` reports. */
function ignorePath(repo: MockRepo, target: IgnoreTarget): string {
  if (target === "global") return "/home/dev/.config/git/ignore";
  return target === "gitignore" ? `${repo.info.path}/.gitignore` : `${repo.info.path}/.git/info/exclude`;
}

/**
 * Keeps the new text of an ignore file, and hides the untracked files that the rules match (git does). A tracked file stays in the
 * list. The global file is read by every repo, so each one is updated and told.
 */
function storeIgnoreText(repo: MockRepo, target: IgnoreTarget, text: string): void {
  if (target === "gitignore") {
    const had = repo.worktree.has(".gitignore");
    repo.worktree.set(".gitignore", text);
    const listed = [...repo.wt.staged, ...repo.wt.unstaged, ...repo.wt.conflicted].some((f) => f.path === ".gitignore");
    if (!listed) repo.wt.unstaged.push(toFileChange(".gitignore", null, had ? "modified" : "untracked", "wt-ignore-" + repo.info.id));
  } else if (target === "exclude") {
    excludeTexts.set(repo, text);
  } else {
    globalIgnoreText = text;
  }
  for (const r of target === "global" ? [repo, ...[...repos.values()].filter((x) => x !== repo)] : [repo]) {
    hideIgnored(r);
    emitChanged(r);
  }
}

/** Moves the untracked files that the rules of `repo` match into its ignored set. */
function hideIgnored(repo: MockRepo): void {
  // Git reads the global file first, then `.git/info/exclude`, then `.gitignore`: a later line wins (`!name` in .gitignore keeps a file
  // that the global file ignores), so the lowest source is added first.
  const rules = ignore({ ignorecase: false }).add(globalIgnoreText).add(ignoreText(repo, "exclude")).add(ignoreText(repo, "gitignore"));
  repo.wt.unstaged = repo.wt.unstaged.filter((f) => {
    if (f.status !== "untracked" || !rules.ignores(f.path)) return true;
    repo.ignored.add(f.path);
    return false;
  });
}

/** The `target` argument of the ignore commands, refused like serde does when it is wrong. */
function ignoreTargetArg(a: Args, cmd: string): IgnoreTarget {
  const v = a.target;
  if (v === undefined) fail(`invalid args \`target\` for command \`${cmd}\`: command ${cmd} missing required key target`);
  if (v !== "gitignore" && v !== "exclude" && v !== "global") {
    fail(`invalid args \`target\` for command \`${cmd}\`: unknown variant \`${String(v)}\`, expected one of \`gitignore\`, \`exclude\`, \`global\``);
  }
  return v;
}

/** A required `Vec<String>` argument, refused like serde does when it is missing or not a list of strings. */
function stringList(a: Args, key: string, cmd: string): string[] {
  const v = a[key];
  if (v === undefined) fail(`invalid args \`${key}\` for command \`${cmd}\`: command ${cmd} missing required key ${key}`);
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) fail(`invalid args \`${key}\` for command \`${cmd}\`: invalid type`);
  return v as string[];
}

/** The map key of a worktree file that can be read; the refusal of `read_text_file` otherwise. */
function readableFile(repo: MockRepo, path: string): string {
  const refused = filePathError(path);
  if (refused !== null) fail(refused);
  const key = fileKey(path);
  if (repo.worktree.has(key)) return key;
  if (isFolder(repo.worktree, key)) fail(`not a regular file: ${path}`);
  fail(`file not found: ${path}`);
}

/** A required `String` argument, refused like serde does when it is missing or not a string. */
function stringArg(a: Args, key: string, cmd: string): string {
  const v = a[key];
  if (v === undefined) fail(`invalid args \`${key}\` for command \`${cmd}\`: command ${cmd} missing required key ${key}`);
  if (typeof v !== "string") fail(`invalid args \`${key}\` for command \`${cmd}\`: invalid type`);
  return v;
}

// ---------------------------------------------------------------- entry point

/** Runs a command of PLAN.md section 5 against the fake backend. Rejects with `{ message, detail? }`. */
export async function mockInvoke(cmd: string, args: Args = {}): Promise<unknown> {
  const handler = handlers[cmd];
  if (!handler) fail(`No browser mock for command "${cmd}"`);
  const delay = READ_FAST.has(cmd) ? 2 + Math.random() * 8 : 20 + Math.random() * 130;
  await sleep(delay);
  let emitted = false;
  const ctx: Ctx = {
    delay,
    git: (repo, gitArgs, out) => {
      emitted = true;
      emitConsole(repo, gitArgs, Math.round(delay), out);
    },
  };
  try {
    return await handler(args, ctx);
  } catch (e) {
    // a failed git command shows up in the console too
    const repo = typeof args.repoId === "string" ? repos.get(args.repoId) ?? null : null;
    if (!emitted && repo) {
      const detail = typeof e === "object" && e !== null && "detail" in e ? String((e as { detail: unknown }).detail) : "";
      emitConsole(repo, [cmd.split("_")[0]], Math.round(delay), { stderr: detail, exit: 1, background: cmd === "fetch" && args.background === true });
    }
    throw e;
  }
}
