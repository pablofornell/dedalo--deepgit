/**
 * "Open in file manager": the name of the file manager of the system, for labels, and the folder the title bar button
 * opens. The backend opens the folder (`open_folder`), so the system default file manager shows it.
 */
import type { Project, RepoInfo } from "../api/types";

export type FileManagerName = "Explorer" | "Finder" | "file manager";

/** The file manager as the user knows it: Explorer on Windows, Finder on macOS, else the generic name (Linux desktops differ). */
export function fileManagerName(userAgent: string): FileManagerName {
  if (/windows/i.test(userAgent)) return "Explorer";
  if (/mac os x|macintosh/i.test(userAgent)) return "Finder";
  return "file manager";
}

const NAME: FileManagerName = fileManagerName(typeof navigator !== "undefined" ? navigator.userAgent : "");

/** Menu and tooltip label: "Open in Explorer", "Open in Finder", "Open in file manager". */
export const openInLabel = (name: FileManagerName = NAME): string => `Open in ${name}`;

/** The folder the global action opens: the focused repository, else the project folder (a project with no repository). */
export function folderToOpen(repo: RepoInfo | undefined, project: Project | undefined): { name: string; path: string } | null {
  if (repo) return { name: repo.name, path: repo.path };
  if (project) return { name: project.name, path: project.path };
  return null;
}
