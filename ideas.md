# this is not meant to be read by ai agents, you can skip this file

## Ideas for next phase

- there will buckets like open ideas which will automatcailly open a ops agent runs a skill

- i will also have kanban dashboard, which opens a ops sessions and starts implementing it in phases

- have some mechanism wherre multiple projects can be a part of one feature,see the below points on refactoring the vault, this needs to be considered, ask more questions on this

- have better session management, right now it always has an uuid and we dont have it in any json. every new session must start with a featureName-<index> as the name flag. I also feel the vault being highly nested is backfiring, i feel we must have a flat structure, one folder each full of sessions, artifacts, memories, common assets there should a main web.json which keeps track of everything and all projects, we need to discuss this more.

- context and memory must be done better, i dont see a use for session memory, after every message, claude must add a line into the feature memory. If claude finds something that i have entioned that applies to the entire project, then it must write to project memory and can skip writing that exact part in the feature memory. as soon as feature memory or project memory is adde or updated, any running sessions must have a mechanmism to inject the changes into its context

- redesign the index html per layer, i.e feature level and project level and root level. there should be a better way to see all artifacts in one place. to add on, have one page for Global artifact gallery — every artifact across every session in one browsable view (with thumbnails). Today artifacts only live in the per-session tab.

- Activity feed — a cross-session event stream (S3 wrote artifact, S1 went needs-you, op consolidate finished). The "what's happening across my fleet" river.

- "While you were away" digest — on return, a summary of every status change / artifact / completed op since last visit.

- Browser/desktop notifications + sound — the Notification hook already exists; wire it to real OS notifications when a session goes needs-you. This is what makes it a background tool you can walk away from.

- "Ask the vault" — a chat over the memory graph (a pooled agent + recall, no API key) — query your accumulated knowledge in natural language.

- Memory provenance + jump-back — each note links to the session/moment that produced it.

- remove cost related tabs for now

- have a bettter way to show and edit json in the vault page
