/**
 * Registers the dialog of the remote feature (see `state/dialogs.ts`): "remoteFiles", the files of a remote branch as a
 * clean clone has them. Called once at startup from `App`; open it with `actions.remoteFiles(repoId, rev?)`.
 * The dialog is loaded the first time it opens: its code view pulls in CodeMirror, which stays out of the main bundle.
 */
import { lazy } from "solid-js";
import { registerDialog } from "../../state/dialogs";

const RemoteFilesDialog = lazy(() => import("./RemoteFilesDialog").then((m) => ({ default: m.RemoteFilesDialog })));

export function registerRemoteDialogs(): void {
  registerDialog("remoteFiles", RemoteFilesDialog);
}
