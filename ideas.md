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

-- when brainstorming inside agent tower, the plans and specs and run must happen in the vault and not the project

---

- rename from fleet to agent-tower, move away from .fleet to .agent-tower, where ever there is fleet, rename it to agent-tower
- add a folder to a feature, dont ask everytime i open a new sesion in a feature
- the rail strip expansion should animate to expand, not show another strip that too immediately after i hover, maybe on hover for atleast 3 seconds, you recommend. the name should be parallel to the icon
- preview html is not loading the css and assets
- why is every session in the vault has a pending.md
- also some sessions pending.md is showing an error on the md editor optins called - Cannot read properties of null (reading '1')
- delete all the sessions in the vault
- settings for rail strip expansion not working
- there is nothing calld add repo, we can only add a project to a feature, we can add a repo as a project
- everytime on server restart, when i reopen a session, the artifacts not not linekd on the right panel
- how can i delete a feature, whats the flow
- i absolutely hate the left panel showing sessions, those two button session and board, this needa better ux
- i should be able to star a session so it syas on the top
- on features board page, when this opens, we dont show the right artifacts/notes panel
- on the board we should have one more tile called where i should be able to see al notes for this feature accross session.. also i am not able to see artifacts created in this feature, neithre am i able to see the memory created, i guess thats a bug
- the whole UX needs a depth factor whena modal opens
- in the projects page, in artifacts tile, we show the gallery view, not a list of tiles
- remove cost from all pages, we dont have that information now, we will come to this later
- write appropriate prompt to make sure the right memory goes into the feature memory and right one goes into project memory
- ai rename session must be called as soon as the first message is called, after some time rename must be called again once it understands more about what this session is about
- clear the vault and lets starts fresh
- when i click on a new folder in vault, the right content should b empty,
- we need to work on status part of a session, when ever claude comes back with a session or a follow up question to finish a task, then status is needs you, when claudeis working, then it is working status, when session is reopened, or a new session is opened then status is new, else it is idle. when the existing session is not even reopened, then it inactive - lets discuss. the home dasboard must show correctly
- can you list all places where we have context menu, i think we need it in many more places
- the whole ux i feel needs some depth. itss too bland
- i think we can a top menu bar which shows eveything except features, the left app rail can have the session only, those icons can move to the top, search can be on the center
- search feature needs fuzzy search accross all notes and session anmes, features, projects, artifact anmes
- in the vault, dont show the session id, its unreadable, show the session name
- when is ops agent fired
- have a bettter way to show and edit json in the vault page
- every session must know about agent-fleet, i should be able to ask in any session about the vault and what are the features this agent fleet gives, how do we achieve this
- reopened sessions is not starting with bypass permission on

---

spec review and code quality must be done by the subasgent handling the plan, not the main agent. note the subagent created hsa the access to create new agents and access all the skills when needed

after meging the code, we run e2e again from the main agent, can we start with the next wave in parallel when this 2e2 is running

build a html which reads the wave-execution.md and generate a diagram which connects different plans. like it shows what plan the ai is working on, which is in sequence and which is in parallel. basiclly this html show a visual cue on whats happening with thiss spec plan
