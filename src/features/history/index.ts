/**
 * Registers the dialog of the history feature (see `state/dialogs.ts`): "fileHistory", the commits that touched one file
 * and the diff of each. Called once at startup from `App`; open it with `actions.fileHistory(repoId, path?)`.
 *
 * The dialog shows the diff of a file, which the `diff` feature draws. A feature never imports another one, so `App`
 * hands the viewer over: `registerHistoryDialogs(DiffViewer)`.
 */
import { registerDialog } from "../../state/dialogs";
import { FileHistoryDialog } from "./FileHistoryDialog";
import { type HistoryDiff, setHistoryDiff } from "./diffSlot";

export type { HistoryDiff } from "./diffSlot";

export function registerHistoryDialogs(diff: HistoryDiff): void {
  setHistoryDiff(diff);
  registerDialog("fileHistory", FileHistoryDialog);
}
