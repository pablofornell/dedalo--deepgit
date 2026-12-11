/**
 * The "Identity" and "This repository" groups of Settings, Git: the user name and email git puts on commits.
 *
 * - Identity: `git config --global user.name` / `user.email`.
 * - This repository: the same keys in the config of the focused repository, which win over the global ones. An empty
 *   box has no override of its own: the placeholder shows the value git uses there.
 *
 * Like every setting here there is no Save button: a box saves when it loses the focus or on Enter, then shows "Saved".
 * An empty box removes the key. Esc puts back the saved text. A value that looks wrong gets a hint but is still saved.
 */
import { type JSX, Show, createEffect, createResource, createSignal, createUniqueId, onCleanup, untrack } from "solid-js";
import { type IdentityField, cleanIdentityValue, identityWarning } from "../../api/identityRules";
import * as api from "../../api/tauri";
import type { IdentityScope } from "../../api/types";
import { Button, Icon, IconButton, TextField } from "../../components/ui";
import { focusedRepo } from "../../state/workspace";
import { Row, Section } from "./widgets";
import "./identity.css";

/** How long "Saved" stays under a box. */
const SAVED_MS = 2000;

type Status = { kind: "saved" | "error"; text: string };

interface IdentityInputProps {
  /** Accessible name. */
  label: string;
  field: IdentityField;
  /** The saved value at this level; undefined while it loads. */
  value: string | null | undefined;
  placeholder?: string;
  /** Muted text under the box when there is nothing else to say. */
  caption?: string;
  /** Saves the text (already trimmed; "" removes the key). Rejects with what git said. */
  save: (value: string) => Promise<void>;
  /** Shows a button that removes the value (the override of a repository). */
  clearLabel?: string;
}

function IdentityInput(props: IdentityInputProps): JSX.Element {
  const statusId = createUniqueId();
  const [draft, setDraft] = createSignal("");
  const [focused, setFocused] = createSignal(false);
  const [status, setStatus] = createSignal<Status | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));

  const stored = () => props.value ?? "";
  // The box follows the saved value (it loads, or another change moves it) unless the person is typing.
  createEffect(() => {
    const v = stored();
    if (!untrack(focused)) setDraft(v);
  });

  const run = async (text: string): Promise<void> => {
    clearTimeout(timer);
    try {
      await props.save(text);
      setDraft(text);
      setStatus({ kind: "saved", text: text ? "Saved" : "Removed" });
      timer = setTimeout(() => setStatus(null), SAVED_MS);
    } catch (e) {
      setStatus({ kind: "error", text: api.toApiError(e).message });
    }
  };

  const commit = (): void => {
    if (props.value === undefined) return;
    const r = cleanIdentityValue(props.field, draft());
    if ("error" in r) {
      setStatus({ kind: "error", text: r.error });
      return;
    }
    if (r.value === stored()) {
      // nothing to save: show the trimmed text, and drop an error of an earlier try that this text no longer has
      setDraft(r.value);
      if (status()?.kind === "error") setStatus(null);
      return;
    }
    void run(r.value);
  };

  const shown = (): { kind: "idle" | "saved" | "warning" | "error"; text: string } => {
    const s = status();
    if (s) return s;
    const warning = identityWarning(props.field, draft());
    if (warning) return { kind: "warning", text: warning };
    return { kind: "idle", text: props.caption ?? "" };
  };

  return (
    <div class="dg-identity">
      <div class="dg-identity-line">
        <TextField
          class="dg-identity-field"
          aria-label={props.label}
          aria-describedby={statusId}
          placeholder={props.placeholder}
          spellcheck={false}
          autocomplete="off"
          value={draft()}
          disabled={props.value === undefined}
          error={shown().kind === "error"}
          onInput={(v) => {
            setDraft(v);
            if (status()) {
              clearTimeout(timer);
              setStatus(null);
            }
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            commit();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              commit();
            } else if (e.key === "Escape" && draft() !== stored()) {
              // the first Esc puts back the saved text; the next one closes the dialog
              e.preventDefault();
              e.stopPropagation();
              setDraft(stored());
              setStatus(null);
            }
          }}
        />
        {/* Without a clear button an empty place of its size keeps the boxes of both groups the same width */}
        <Show when={props.clearLabel} fallback={<span class="dg-identity-clear-space" aria-hidden="true" />}>
          {(label) => (
            <IconButton
              class={`dg-identity-clear${stored() === "" ? " is-hidden" : ""}`}
              icon="close"
              size="small"
              iconSize={12}
              label={label()}
              disabled={stored() === ""}
              tabindex={stored() === "" ? -1 : 0}
              onClick={() => {
                setDraft("");
                void run("");
              }}
            />
          )}
        </Show>
      </div>
      <div id={statusId} class="dg-identity-status" classList={{ [`is-${shown().kind}`]: true }} role="status" aria-live="polite">
        <Show when={shown().kind === "saved" || shown().kind === "warning" || shown().kind === "error"}>
          <Icon name={shown().kind === "saved" ? "check" : shown().kind === "warning" ? "warning" : "error"} size={12} />
        </Show>
        <span>{shown().text}</span>
      </div>
    </div>
  );
}

/** The two groups. Reads the config when the page opens, and again for the repository that is focused then. */
export function IdentityGroups(): JSX.Element {
  const repoId = () => focusedRepo()?.id ?? null;
  // The source is an object so that "no repository" (null) still loads the global values.
  const [identity, { mutate, refetch }] = createResource(
    () => ({ id: repoId() }),
    ({ id }) => api.identityGet(id),
  );
  const data = () => (identity.error ? undefined : identity());

  const saver = (scope: IdentityScope, field: IdentityField) => async (value: string) => {
    const next = await api.identitySet(scope, repoId(), { [field]: value });
    mutate(next);
  };
  /** The saved text at one level: undefined until the config is read, "" when the key is not set. */
  const at = (level: "global" | "local", field: IdentityField): string | undefined => {
    const d = data();
    return d ? d[level][field] ?? "" : undefined;
  };

  const globalCaption = (field: IdentityField) => {
    const d = data();
    // an include, the system config or the repository config gives git another value than this one
    if (d && !d.local[field] && d.effective[field] && d.effective[field] !== d.global[field]) return `Git uses "${d.effective[field]}" from another config file`;
    return at("global", field) === "" ? "Not set" : "";
  };
  const localCaption = (field: IdentityField) => {
    const d = data();
    if (!d) return "";
    if (d.local[field]) return "Overrides the global value";
    return d.effective[field] === d.global[field] ? "Uses the global value" : "Uses a value from another config file";
  };

  return (
    <>
      <Show when={identity.error}>
        <div class="dg-settings-note dg-identity-note" role="alert">
          <span>Could not read the Git configuration: {api.toApiError(identity.error).message}</span>
          <Button size="small" onClick={() => void refetch()}>Retry</Button>
        </div>
      </Show>

      <Section title="Identity">
        <Row label="Name" hint="The author name on your commits. Used in every repository that does not set its own.">
          <IdentityInput label="Name" field="name" value={at("global", "name")} placeholder="Your name" caption={globalCaption("name")} save={saver("global", "name")} />
        </Row>
        <Row label="Email" hint="The author email on your commits.">
          <IdentityInput label="Email" field="email" value={at("global", "email")} placeholder="you@example.com" caption={globalCaption("email")} save={saver("global", "email")} />
        </Row>
      </Section>

      <Section title="This repository">
        <Show
          when={focusedRepo()}
          fallback={<div class="dg-settings-note">Open a project to give one of its repositories its own name and email.</div>}
        >
          {(repo) => (
            <>
              <Row label="Repository" hint="Name and email set here win over the global ones, for commits in this repository only.">
                <span class="dg-identity-repo">
                  <Icon name="repo" size={14} />
                  <span class="dg-ellipsis">{repo().name}</span>
                </span>
              </Row>
              <Row label="Name">
                <IdentityInput
                  label="Name for this repository"
                  field="name"
                  value={at("local", "name")}
                  placeholder={data()?.effective.name ?? "Not set"}
                  caption={localCaption("name")}
                  save={saver("local", "name")}
                  clearLabel="Use the global name"
                />
              </Row>
              <Row label="Email">
                <IdentityInput
                  label="Email for this repository"
                  field="email"
                  value={at("local", "email")}
                  placeholder={data()?.effective.email ?? "Not set"}
                  caption={localCaption("email")}
                  save={saver("local", "email")}
                  clearLabel="Use the global email"
                />
              </Row>
            </>
          )}
        </Show>
      </Section>
    </>
  );
}
