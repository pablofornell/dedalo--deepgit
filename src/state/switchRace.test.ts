// Quick switches A then B must end on B, and the backend must hear the clicks in order, so the project it saves is B too.
import { describe, expect, it, vi } from "vitest";
import type { Project } from "../api/types";

const calls: string[] = [];
const gates: Record<string, () => void> = {};
let projects: Project[] = [];

vi.mock("../api/tauri", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/tauri")>()),
  projectSetActive: (id: string) => {
    calls.push(`start ${id}`);
    return new Promise<Project>((resolve) => {
      gates[id] = () => {
        calls.push(`end ${id}`);
        resolve(projects.find((p) => p.id === id) as Project);
      };
    });
  },
}));

import { loadWorkspace, setActiveProject, sortedProjects, workspace } from "./workspace";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("quick project switches", () => {
  it("applies only the latest switch, and sends the requests one after the other in click order", async () => {
    await loadWorkspace();
    projects = sortedProjects();
    expect(projects.length).toBeGreaterThan(1);
    const b = workspace.activeProjectId as string; // A is another project, B is where the user ends
    const a = (projects.find((p) => p.id !== b) as Project).id;

    const first = setActiveProject(a);
    const second = setActiveProject(b);
    await tick();
    // B is not sent before A has answered
    expect(calls).toEqual([`start ${a}`]);
    gates[a]();
    await tick();
    expect(calls).toEqual([`start ${a}`, `end ${a}`, `start ${b}`]);
    // A's answer arrived after B was clicked: it must not put A on screen
    expect(workspace.activeProjectId).not.toBe(a);
    gates[b]();
    await Promise.all([first, second]);
    expect(workspace.activeProjectId).toBe(b);
  });
});
