/** About DeepGit: logo, name, version, build date, runtime, licence, links, and a button that copies the version info for a bug report. */
import { type JSX, For, createSignal, onMount } from "solid-js";
import { AppLogo } from "../../components/ui/AppLogo";
import { Button, Dialog, Icon, type DialogComponentProps, type IconName, toast, copyText } from "../../components/ui";
import type { AboutProps } from "../../state/dialogs";
import {
  APP_NAME, APP_VERSION, BUILD_DATE, ISSUES_URL, LICENSE_NAME, RELEASES_URL, REPO_URL,
  formatBuildDate, formatVersionInfo, inDesktopApp, openExternal, platformName, readTauriVersion,
} from "./aboutInfo";
import "./dialogs.css";

const AUTHOR = "Pablo Fornell";

const LINKS: { label: string; url: string; icon: IconName }[] = [
  { label: "Repository", url: REPO_URL, icon: "repo" },
  { label: "Releases", url: RELEASES_URL, icon: "tag" },
  { label: "Report an issue", url: ISSUES_URL, icon: "warning" },
];

export function AboutDialog(props: AboutProps & DialogComponentProps<void>): JSX.Element {
  const [tauri, setTauri] = createSignal<string | null>(null);
  onMount(() => void readTauriVersion().then(setTauri));

  const platform = typeof navigator !== "undefined" ? platformName(navigator.userAgent) : "Unknown";
  // Always four facts, so the 2 x 2 grid keeps its shape in the desktop app and in the browser.
  const facts = (): [string, string][] => [
    ["Built", formatBuildDate(BUILD_DATE)],
    ["Platform", platform],
    ["Runtime", tauri() ? `Tauri ${tauri()}` : inDesktopApp ? "Tauri" : "Browser"],
    ["Licence", LICENSE_NAME],
  ];

  const copy = async (): Promise<void> => {
    const ok = await copyText(formatVersionInfo({ version: APP_VERSION, buildDate: BUILD_DATE, tauri: tauri(), platform }));
    toast(ok ? { kind: "success", title: "Version info copied" } : { kind: "error", title: "Could not copy the version info" });
  };

  return (
    <Dialog
      title={`About ${APP_NAME}`}
      onClose={() => props.close()}
      cancelLabel="Close"
      footerLeft={<Button onClick={() => void copy()}>Copy version info</Button>}
    >
      <div class="dg-dialogs-about-hero">
        <AppLogo size={72} />
        <div class="dg-dialogs-about-title">
          {APP_NAME}
          <span class="dg-dialogs-about-version" title="Version">v{APP_VERSION}</span>
        </div>
        <span class="dg-dialogs-about-tagline">A Git client for projects with many repositories.</span>
        <span class="dg-dialogs-hint">Created by {AUTHOR}</span>
      </div>
      <dl class="dg-dialogs-about-facts">
        <For each={facts()}>
          {([k, v]) => (
            <div class="dg-dialogs-about-fact">
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          )}
        </For>
      </dl>
      <div class="dg-dialogs-about-links">
        <For each={LINKS}>
          {(l) => (
            <a
              class="dg-dialogs-about-link"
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
    </Dialog>
  );
}
