/** Project switcher (DESIGN.md 5.1 #2): badge + name + chevron; the menu lists projects and the project actions. Ctrl+P (or Ctrl+Alt+P). */
import { type JSX, onCleanup } from "solid-js";
import { Icon, initials, openMenu, plural, toast, type MenuItem } from "../../components/ui";
import * as actions from "../../state/actions";
import { confirmAction } from "../../state/dialogs";
import { isOverlayOpen, register, shortcutLabel } from "../../state/keymap";
import { activeProject, addProject, removeProject, rescanProjectNotify, setActiveProject, sortedProjects } from "../../state/workspace";
import * as api from "../../api/tauri";

export function ProjectSwitcher(): JSX.Element {
  let button: HTMLButtonElement | undefined;

  const add = async () => {
    try {
      await addProject();
    } catch (e) {
      const err = api.toApiError(e);
      toast({ kind: "error", title: err.message || "Could not add the project", body: err.detail });
    }
  };

  const switchTo = async (id: string, name: string) => {
    try {
      await setActiveProject(id);
    } catch (e) {
      toast({ kind: "error", title: api.toApiError(e).message || `Could not open ${name}` });
    }
  };

  const remove = async (id: string, name: string) => {
    const r = await confirmAction({
      title: "Remove project from the list",
      message: [`Remove "${name}" from DeepGit?`, "DeepGit forgets this project. It does not delete files. The folder and its repositories stay on disk."],
      confirmLabel: "Remove from list",
    });
    if (!r) return;
    try {
      await removeProject(id);
      toast({ kind: "info", title: `Removed ${name} from the list` });
    } catch (e) {
      toast({ kind: "error", title: api.toApiError(e).message || `Could not remove ${name}` });
    }
  };

  const items = (): MenuItem[] => {
    const active = activeProject();
    const list: MenuItem[] = [{ label: "Projects", heading: true }];
    for (const p of sortedProjects()) {
      list.push({
        label: p.name,
        filterText: p.name,
        shortcut: plural(p.repos.length, "repo"),
        checked: p.id === active?.id,
        tooltip: `${p.name}\n${p.path}`,
        onSelect: () => void switchTo(p.id, p.name),
        onRename: () => void actions.renameProject(p.id),
        trailingAction: { icon: "delete", label: "Remove from list", onSelect: () => void remove(p.id, p.name) },
      });
    }
    list.push(
      { separator: true },
      { label: "Add project folder…", icon: "plus", onSelect: () => void add() },
      { label: "Clone repository…", icon: "repo", onSelect: () => void actions.cloneRepository() },
    );
    if (active) {
      list.push(
        { label: `Rename ${active.name}…`, icon: "rename", shortcut: "F2", tooltip: "F2 on a project above renames that project", onSelect: () => void actions.renameProject(active.id), onRename: () => void actions.renameProject(active.id) },
        { label: `Rescan ${active.name}`, icon: "refresh", onSelect: () => void rescanProjectNotify(active.id) },
        { label: `Remove ${active.name}…`, icon: "delete", danger: true, onSelect: () => void remove(active.id, active.name) },
      );
    }
    return list;
  };

  const open = () => {
    if (button) openMenu(button, items, { search: { placeholder: "Search projects", empty: "No projects match your search." } });
  };

  // Ctrl+P is the main key. Inside a dialog or popup, plain Ctrl+P belongs to it (the file history dialog uses it to change
  // the file), so the event goes on; Ctrl+Alt+P opens the switcher from anywhere, as before.
  const onKey = (e?: KeyboardEvent): void | boolean => {
    if (e && !e.altKey && isOverlayOpen()) return false;
    open();
  };
  const offs = [register("project.switch", ["Ctrl+P", "Ctrl+Alt+P"], onKey, { title: "Switch project", group: "Global", allowInOverlay: true, allowInInput: true })];
  onCleanup(() => offs.forEach((off) => off()));

  return (
    <button type="button" ref={button} class="dg-titlebar-dd dg-titlebar-project" aria-haspopup="menu" data-tip="Switch project" data-tip-shortcut={shortcutLabel("project.switch")} onClick={open}>
      <span class="dg-titlebar-badge">{initials(activeProject()?.name ?? "")}</span>
      <span class="dg-titlebar-dd-main">{activeProject()?.name}</span>
      <Icon name="chevronDown" size={14} class="dg-titlebar-chev" />
    </button>
  );
}
