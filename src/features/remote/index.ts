/**
 * Registers the dialog of the remote feature (see `state/dialogs.ts`): "remoteFiles", the files of a remote branch as a
 * clean clone has them. Called once at startup from `App`; open it with `actions.remoteFiles(repoId, rev?)`.
 */
import { registerDialog } from "../../state/dialogs";
import { RemoteFilesDialog } from "./RemoteFilesDialog";

export function registerRemoteDialogs(): void {
  registerDialog("remoteFiles", RemoteFilesDialog);
}
