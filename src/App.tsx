/**
 * Application root: starts the stores (settings, events, keymap, workspace), mounts the global hosts
 * (menus, dialogs, toasts, tooltips, search everywhere) once, and shows the `Welcome` screen or the `Shell`.
 */
import { type JSX, Show, createEffect, onCleanup, onMount, untrack } from "solid-js";
import { windowReady as showWindow } from "./api/tauri";
import { Gallery } from "./components/ui/Gallery";
import { DialogHost, MenuHost, ToastHost, TooltipHost } from "./components/ui";
import { installContextMenuGuard } from "./components/ui/contextGuard";
import { registerAllDialogs } from "./features/dialogs";
import { DiffViewer } from "./features/diff/DiffViewer";
import { registerHistoryDialogs } from "./features/history";
import { registerMergeDialogs } from "./features/merge";
import { registerRemoteDialogs } from "./features/remote";
import { SearchEverywhere } from "./features/palette/SearchEverywhere";
import { SettingsHost, registerSettings } from "./features/settings";
import { Shell } from "./features/shell/Shell";
import { Welcome } from "./features/welcome/Welcome";
import { startAutoFetch } from "./state/autoFetch";
import { startEvents } from "./state/events";
import { startFocusRefresh } from "./state/focusRefresh";
import { installKeymap } from "./state/keymap";
import { startNavigation } from "./state/navigation";
import { initSettings, resolvedTheme } from "./state/settings";
import { registerGlobalShortcuts } from "./state/shortcuts";
import { activeProject, loadWorkspace, workspace } from "./state/workspace";

/** Ends the start banner. */
const windowReady = (): Promise<void> => showWindow(resolvedTheme() === "light");

export default function App(): JSX.Element {
  onMount(() => {
    initSettings();
    startEvents();
    startAutoFetch();
    startFocusRefresh();
    registerAllDialogs();
    registerSettings();
    registerMergeDialogs();
    registerHistoryDialogs(DiffViewer);
    registerRemoteDialogs();
    registerGlobalShortcuts();
    onCleanup(installKeymap());
    onCleanup(startNavigation());
    onCleanup(installContextMenuGuard());
    // Also after a failure: the window must not stay behind the start banner.
    void loadWorkspace().finally(windowReady);
  });
  // The shell (or the Welcome screen) is there: the summaries and the log load in view, with their own indicators.
  createEffect(() => {
    if (workspace.loaded) void untrack(windowReady);
  });
  return (
    <>
      <div class="dg-app">
        <Show when={location.hash !== "#gallery"} fallback={<Gallery />}>
          <Show when={workspace.loaded}>
            <Show when={activeProject()} fallback={<Welcome />}>
              <Shell />
            </Show>
          </Show>
        </Show>
      </div>
      <SearchEverywhere />
      <MenuHost />
      <DialogHost />
      <ToastHost />
      <SettingsHost />
      <TooltipHost />
    </>
  );
}
