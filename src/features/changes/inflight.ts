/**
 * Guard against the same stage / unstage call twice. A second click, the Space key or the menu can arrive before the
 * list has reloaded and still shows the file in its old zone; while a call for a path runs, the same call is not sent
 * again. The key is operation + repo + path: a partly staged file can still be unstaged while its stage runs.
 * Free of Solid and the DOM, tested in `inflight.test.ts`.
 *
 *   const todo = guard.claim("stage", repoId, paths);   // the paths nobody is staging; they are now marked
 *   try { await stage(repoId, todo); } finally { guard.release("stage", repoId, todo); }
 */
export interface InflightGuard {
  /** Marks the paths that are not marked yet and returns them (in order, without duplicates). */
  claim: (op: string, repoId: string, paths: readonly string[]) => string[];
  /** Clears the marks of `claim`. */
  release: (op: string, repoId: string, paths: readonly string[]) => void;
}

export function createInflightGuard(): InflightGuard {
  const running = new Set<string>();
  const key = (op: string, repoId: string, path: string): string => `${op}\0${repoId}\0${path}`;
  return {
    claim(op, repoId, paths) {
      const out: string[] = [];
      for (const p of paths) {
        if (running.has(key(op, repoId, p))) continue;
        running.add(key(op, repoId, p));
        out.push(p);
      }
      return out;
    },
    release(op, repoId, paths) {
      for (const p of paths) running.delete(key(op, repoId, p));
    },
  };
}
