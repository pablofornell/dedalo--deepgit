/**
 * Guard against the same stage / unstage call twice. A second click, the Space key or the menu can arrive before the
 * list has reloaded and still shows the file in its old zone; while a call for a path runs, the same path is not sent
 * again. Free of Solid and the DOM, tested in `inflight.test.ts`.
 *
 *   const todo = guard.claim(repoId, paths);   // the paths nobody is working on; they are now marked
 *   try { await stage(repoId, todo); } finally { guard.release(repoId, todo); }
 */
export interface InflightGuard {
  /** Marks the paths that are not marked yet and returns them (in order, without duplicates). */
  claim: (repoId: string, paths: readonly string[]) => string[];
  /** Clears the marks of `claim`. */
  release: (repoId: string, paths: readonly string[]) => void;
}

export function createInflightGuard(): InflightGuard {
  const running = new Set<string>();
  const key = (repoId: string, path: string): string => `${repoId}\0${path}`;
  return {
    claim(repoId, paths) {
      const out: string[] = [];
      for (const p of paths) {
        if (running.has(key(repoId, p))) continue;
        running.add(key(repoId, p));
        out.push(p);
      }
      return out;
    },
    release(repoId, paths) {
      for (const p of paths) running.delete(key(repoId, p));
    },
  };
}
