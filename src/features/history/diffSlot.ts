/** The diff viewer the File history dialog draws. `registerHistoryDialogs` sets it (this feature may not import `features/diff`). */
import type { Component } from "solid-js";
import type { DiffSpec } from "../../api/types";

/** The part of the `DiffViewer` props that this feature uses. */
export interface HistoryDiffProps {
  repoId: string;
  spec: DiffSpec;
  path: string;
  oldPath?: string;
}
export type HistoryDiff = Component<HistoryDiffProps>;

let viewer: HistoryDiff | null = null;

export function setHistoryDiff(v: HistoryDiff): void {
  viewer = v;
}

export function historyDiff(): HistoryDiff | null {
  return viewer;
}
