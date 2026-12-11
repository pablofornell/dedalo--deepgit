/** Remote files: where the file tree of the "Browse remote files" window sits. */
import { type JSX } from "solid-js";
import { resetSettings, setSetting, settings } from "../../../state/settings";
import { registerSettingsSection } from "../registry";
import { type Choice, ChoiceList, Row, Section } from "../widgets";

const SIDES: Choice<"right" | "left">[] = [
  { value: "right", label: "Right of the content" },
  { value: "left", label: "Left of the content" },
];

function RemoteFilesSection(): JSX.Element {
  return (
    <Section title="Layout">
      <Row label="File tree position" hint="Where the file tree, the filter and the search of the branch sit in the Remote files window. At the right, the file you read is the first thing you see.">
        <ChoiceList label="File tree position" value={settings.remoteTreeSide} options={SIDES} onChange={(v) => setSetting("remoteTreeSide", v)} />
      </Row>
    </Section>
  );
}

registerSettingsSection({
  id: "remote-files",
  title: "Remote files",
  order: 27,
  icon: "remote",
  keywords: ["remote", "files", "browse", "branch", "tree", "side", "left", "right", "position", "layout", "search", "preview", "markdown"],
  component: RemoteFilesSection,
  reset: () => resetSettings(["remoteTreeSide"]),
});
