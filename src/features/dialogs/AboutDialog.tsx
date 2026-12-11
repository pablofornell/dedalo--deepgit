/**
 * About DeepGit, laid out like the About dialog of Datum (the sister app): the mark large in a washed panel at the left;
 * name, tagline, the facts as label/value rows and the project links at the right; "Copy version info" and OK in the footer.
 */
import { type JSX, For, createSignal, onMount } from "solid-js";
import { AppLogo } from "../../components/ui/AppLogo";
import { Button, Dialog, Icon, type DialogComponentProps, type IconName, toast, copyText } from "../../components/ui";
import type { AboutProps } from "../../state/dialogs";
import {
  APP_NAME, APP_VERSION, BUILD_DATE, ISSUES_URL, LICENSE_NAME, RELEASES_URL, REPO_URL,
  formatBuildDate, formatVersionInfo, inDesktopApp, openExternal, platformName, readTauriVersion,
} from "./aboutInfo";
import "./about.css";

const AUTHOR = "Pablo Fornell";

const LINKS: { label: string; url: string; icon: IconName }[] = [
  { label: "Repository", url: REPO_URL, icon: "repo" },
  { label: "Releases", url: RELEASES_URL, icon: "tag" },
  { label: "Report an issue", url: ISSUES_URL, icon: "warning" },
];

export function AboutDialog(props: AboutProps & DialogComponentProps<void>): JSX.Element {
  const [tauri, setTauri] = createSignal<string | null>(null);
  let root: HTMLDivElement | undefined;
  onMount(() => {
    void readTauriVersion().then(setTauri);
    // The frame focuses the first focusable element (the Repository link). Like Datum, start on OK: Enter or Space closes.
    queueMicrotask(() => root?.closest(".dg-dialog")?.querySelector<HTMLElement>(".dg-dialog-footer > .dg-btn-primary")?.focus());
  });

  const platform = typeof navigator !== "undefined" ? platformName(navigator.userAgent) : "Unknown";
  // Always the same six rows; only the Runtime value changes when the Tauri version arrives, so nothing moves.
  const rows = (): [string, string][] => [
    ["Version", APP_VERSION],
    ["Created by", AUTHOR],
    ["Build date", formatBuildDate(BUILD_DATE)],
    ["Runtime", tauri() ? `Tauri ${tauri()}` : inDesktopApp ? "Tauri" : "Browser"],
    ["Platform", platform],
    ["Licence", LICENSE_NAME],
  ];

  const copy = async (): Promise<void> => {
    const ok = await copyText(formatVersionInfo({ version: APP_VERSION, buildDate: BUILD_DATE, tauri: tauri(), platform }));
    toast(ok ? { kind: "success", title: "Version info copied" } : { kind: "error", title: "Could not copy the version info" });
  };

  return (
    <Dialog
      title={`About ${APP_NAME}`}
      width="wide"
      onClose={() => props.close()}
      cancel={false}
      primary={{ label: "OK", onClick: () => props.close() }}
      footerLeft={<Button onClick={() => void copy()}>Copy version info</Button>}
    >
      <div class="dg-about" ref={root}>
        <div class="dg-about-hero">
          <AppLogo size={136} />
        </div>
        <div class="dg-about-main">
          <div class="dg-about-name">{APP_NAME}</div>
          <div class="dg-about-tagline">A Git client for projects with many repositories.</div>
          <dl class="dg-about-rows">
            <For each={rows()}>
              {([label, value]) => (
                <>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </>
              )}
            </For>
          </dl>
          <div class="dg-about-links">
            <For each={LINKS}>
              {(l) => (
                <a
                  class="dg-about-link"
                  href={l.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={l.url}
                  onClick={(e) => { if (inDesktopApp) { e.preventDefault(); void openExternal(l.url); } }}
                >
                  <Icon name={l.icon} size={14} />
                  <span>{l.label}</span>
                </a>
              )}
            </For>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
