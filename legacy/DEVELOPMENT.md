# Development specification: hierarchical LaTeX editor

**Status:** Design and milestones for the initial MVP. See [README.md](README.md) for setup, the implemented workflow, and the macOS and Docker options for isolated PDF builds.

## 1. Product goal

Build a local, single-user writing workspace where authors can explore alternatives at any scale without losing the ability to reconstruct a manuscript. A manuscript can contain sections, sections can contain arguments, and arguments can contain paragraphs or sentences. These are descriptive labels, not levels enforced by the application. The same editing, branching, and composition operations apply at every depth.

The core abstraction is a **writing unit with immutable, recursively composable versions**. A writing unit is a stable identity such as “Motivation”; a version is a particular piece of LaTeX or an ordered assembly of other exact versions. You can revise a sentence while viewing the whole paper, but the paper changes only when you explicitly adopt the revision.

## 2. Three distinct relationships

| Relationship | Answers | Source of truth |
| --- | --- | --- |
| Containment | Which writing units belong inside this unit? | `writing_units.parent_unit_id` |
| Evolution | Which previous versions did this version derive from? | `evolution_edges`, directed from older input to new output |
| Composition | Which exact child versions appear in this snapshot, and in what order? | `composition_items`, ordered by position within a composite version |

Containment defines workspace boundaries. Evolution records provenance, including branches and merges. Composition defines the rendered manuscript. A canvas edge can visualize any of these, but dragging a node or drawing an evolution edge must not change composition. A composition “follows” edge is a projection of adjacent slots, not a separate editable record.

## 3. Workspace and MVP scope

- **Canvas:** At each level, show the selected version's ordered child slots and a version-history view for the focused unit. Use separate visual treatments for composition and evolution. Alternatives that are not included in the selected snapshot must be clearly marked as such.
- **Drill-down first:** Open a child slot to enter its unit at the exact version pinned by the parent. `Paper / Introduction / Motivation` breadcrumbs return to the previous scope and selection. Preserve independent layout and viewport state. Display the pinned version separately from any newer candidate selected for inspection.
- **Editing:** Use CodeMirror for atomic LaTeX and an ordered child picker for composites. Keep drafts separate from saved versions. Provide explicit actions to save a branch, merge, decompose, or adopt a candidate into the manuscript. Inspecting a version does not adopt it.
- **Preview:** Keep the full-paper PDF panel visible at any depth. Display the root version being previewed, build status, and errors. Switching canvas scope does not change the preview target. If a build fails, retain the last successful PDF and label it as stale.
- **MVP:** Create and reopen a local project; create atomic LaTeX units; decompose an atomic version; browse nested workspaces; branch and merge at any depth; assemble and commit composites; compile and preview the full paper. No fixed hierarchy depth.
- **Later:** Inline expansion with React Flow sub-flows (`parentId`), AI generation, elaborate merge assistance, and project-wide reparenting. React Flow's visual grouping never defines database containment.

## 4. Persistence and invariants

| SQLite entity | Key fields and responsibilities |
| --- | --- |
| `projects` | `id`, `title`, `root_unit_id`, `head_root_version_id`; the head is the currently adopted manuscript snapshot. |
| `writing_units` | `id`, `project_id`, `parent_unit_id`, `title`, `unit_type`, optional `active_version_id`. The active version is a browsing default and never an input to snapshot resolution. |
| `writing_versions` | `id`, `unit_id`, `kind` (`text` or `composite`), `title`, `latex_source`, optional `wrapper_prefix` and `wrapper_suffix`, `operation`, `created_at`. Published rows are immutable. |
| `evolution_edges` | `parent_version_id`, `version_id`; one row per predecessor. A first version has none; a merge has multiple distinct predecessors. |
| `composition_items` | `composite_version_id`, `position`, `child_version_id`, optional `separator_after`; primary key `(composite_version_id, position)`. Separators are explicit; empty separators allow exact preservation during decomposition. |
| `graph_layouts` | Workspace key, view kind, node positions, viewport; mutable and separate from manuscript history. |
| `builds` | Root version, immutable build-input manifest or fingerprint, status, artifact and log paths, timestamps. |
| `generation_runs` (later) | Target, exact input version IDs, base root version, instructions, provider/model, status, output candidate IDs. |

**Validation rules**

- A project has one rooted, acyclic containment tree. Every non-root unit has a parent in the same project. Unit types do not restrict nesting. For MVP, do not reparent units or delete records referenced by history.
- Text versions require LaTeX source and have no child slots or wrappers. Composite versions have ordered child slots and optional literal wrappers instead of atomic source. Each child version belongs to a direct child unit and to the same project. Order is local to each composite version, never derived from containment or layout.
- Evolution parents are existing versions of the same unit in the MVP. Validate distinct parents and append new versions and their references atomically; existing edges cannot be rewritten. Future cross-unit generation inputs are recorded separately from same-unit evolution parents.
- Root and active-version pointers must reference versions of the corresponding unit. Resolver and build workers read pinned IDs, never active pointers, titles on mutable units, or layout state.
- Enable SQLite foreign keys and use service-level validation for cross-row constraints. Reject invalid references before writing; detect cycles and missing records defensively on read. Use an explicit traversal stack or equivalent so product semantics do not depend on a language recursion limit. Practical build size/time limits are separate from graph depth.

## 5. Editing and copy-on-write semantics

1. **Branch:** Save an edit as a new version derived from the selected base. Saving does not change the project's root pointer. A root version can also be saved as an alternative.
2. **Merge:** Select two or more versions of the same unit. Resolve the content manually using a LaTeX draft or an ordered child-version selection, then save a new version with all selected versions as evolution parents. No automatic conflict resolution is required.
3. **Decompose:** Split a text version into explicitly selected source ranges, create child units and their first text versions, and create a composite successor of the original version. Preserve all characters, including whitespace, using child source and explicit separators/wrappers. Verify the resolved source matches before accepting the split. The original text version remains intact.
4. **Adopt:** Specify a base manuscript root and a path of composition slots to replace. Copy each composite on that path from the target back up to the root, changing only the targeted reference. Reuse all untouched versions. Record each old composite as the predecessor of its replacement. For a candidate root version, adoption only updates the head pointer.
5. **Commit:** Insert new composites and advance the head in one SQLite transaction. Compare the expected root head before advancing it; if the head has changed, return a conflict and ask the user to reselect the path against the new head. Identify the edit by slot path, not by unit ID alone, so replacing one use does not silently replace other uses.

Example: `Paper V1 → Introduction V1 → [Motivation V2, Gap V1, Contribution V1]`. Saving `Motivation V3` leaves `Paper V1` byte-for-byte unchanged on resolution. Adopting it creates `Introduction V2 → [Motivation V3, Gap V1, Contribution V1]` and `Paper V2` pointing to `Introduction V2`, while retaining all other original child version IDs. Both roots remain buildable.

## 6. LaTeX assembly and PDF builds

1. Accept an explicit manuscript root version ID. Resolve text leaves verbatim and concatenate each composite's prefix, ordered children and separators, and suffix. Traverse only composition links. Keep a path-local cycle guard so a shared version encountered on two paths is not mistaken for a cycle.
2. Start with a generated `main.tex`. Keep the preamble and document boundaries in versioned root source or wrappers. During assembly, produce a line-range map from generated file/line to version ID and slot path, with local source line when available. Support versioned auxiliary files and bibliography inputs as a follow-up; do not read mutable project resources implicitly for historical builds.
3. Run TeX Live + `latexmk` in an isolated per-build workspace, with shell escape disabled, no network, bounded time/resources, and restricted filesystem access. Treat source as untrusted even in a local app. Record logs and translate compiler line references to source versions where possible.
4. Serve artifacts through the local backend and render with PDF.js. Track build requests by root ID and build ID so a late response cannot overwrite a newer preview. Include compiler/toolchain identity and input fingerprints in build metadata. Immutable snapshots guarantee exact reconstruction of source; byte-identical PDFs also depend on pinned tooling and reproducible build settings.

## 7. Technical architecture and API boundaries

- **Frontend:** React + TypeScript, React Flow (`@xyflow/react`) for canvases, ELK.js for initial layout, CodeMirror 6 for source editing, and PDF.js for preview. Persist manual layout independently; only relayout when requested or placing new nodes.
- **Backend:** FastAPI with a Python domain layer for validation, version creation, copy-on-write adoption, and assembly. SQLite is the source of truth; a local build worker handles PDF jobs outside request handling. Bind the service to loopback for local use.
- **Initial API:** `POST /projects`; `GET /projects/{id}` for head and root; `POST /units/{id}/children` to create a child unit and its initial version without adopting it; `GET /units/{id}/workspace?version_id=…` for the scoped graph and version history; `POST /units/{id}/versions` for branching and merging; `POST /versions/{id}/decompose`; `POST /projects/{id}/adopt` for expected head, base root, slot path, and replacement version; `PUT /workspaces/{id}/layout/{kind}`; `POST /projects/{id}/builds` with an explicit root ID; `GET /builds/{id}` for status and artifact links. Domain errors should identify the invalid ID or slot; conflicting head updates return HTTP 409.

## 8. Future AI generation

Treat a generation request as a proposal, not a manuscript edit. Build context from exact versions pinned by the request, show the user what will be sent, and record the selected IDs and instructions. At sentence scope, supply surrounding paragraph text; at section scope, supply selected paragraphs and the manuscript objective; at manuscript scope, allow a proposed composition built from version references. For cross-section synthesis, Motivation, Main Theorem, and Key Findings can feed an Abstract candidate without moving any of the source units. Save the output as an unadopted version, then use the normal review and adoption workflow. No external provider is required for the MVP.

## 9. Implementation milestones and acceptance checks

| Milestone | Deliverable | Acceptance check |
| --- | --- | --- |
| 1. Model and persistence | SQLite migrations, domain services, seed project (`Paper / Introduction / Motivation`) | Reopen the project without losing units or history. Reject cross-project, wrong-parent, and cyclic references; verify layouts do not create versions. |
| 2. Version engine | Branch, merge, decompose, materialize, and adopt | Decomposition preserves exact source; merging records both parents; adoption changes only the intended slot path; old roots still resolve identically. Cover stale-head conflicts and deeper-than-demo nesting. |
| 3. Graph and editor | React Flow workspace, breadcrumbs, history, source editor and composite picker | Drill down and back while preserving scope and selection; reopening a historical parent opens its pinned child, not the child's newest branch. |
| 4. Build and preview | Local worker, `latexmk`, source mapping, PDF.js | From a nested sentence, compile the selected whole-paper root; show compiler errors with source locations where possible; retain and clearly label the last good PDF after a failed build. |
| 5. End-to-end MVP | Local setup instructions and regression fixture | Create a paper, decompose a section, branch and merge a paragraph, adopt the result, and build both the original and revised manuscripts after an application restart. |

## References

- [React Flow: Sub Flows](https://reactflow.dev/learn/layouting/sub-flows)
- [React Flow: Expand and Collapse](https://reactflow.dev/examples/layout/expand-collapse)
- [React Flow: Parent Child Relation](https://reactflow.dev/examples/grouping/parent-child-relation)

Sub-flows are a follow-up UI capability, not a dependency of the drill-down MVP. Some advanced examples require React Flow Pro.
