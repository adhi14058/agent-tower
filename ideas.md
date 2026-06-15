# this is not meant to be read by ai agents, you can skip this file

## Ideas for next phase

- there will buckets like open ideas which will automatcailly open a ops agent runs a skill

- i will also have kanban dashboard, which opens a ops sessions and starts implementing it in phases

- have some mechanism wherre multiple projects can be a part of one feature,see the below points on refactoring the vault, this needs to be considered, ask more questions on this

- have better session management, right now it always has an uuid and we dont have it in any json. every new session must start with a featureName-<index> as the name flag. I also feel the vault being highly nested is backfiring, i feel we must have a flat structure, one folder each full of sessions, artifacts, memories, common assets there should a main web.json which keeps track of everything and all projects, we need to discuss this more.

- context and memory must be done better, i dont see a use for session memory, after every message, claude must add a line into the feature memory. If claude finds something that i have entioned that applies to the entire project, then it must write to project memory and can skip writing that exact part in the feature memory. as soon as feature memory or project memory is adde or updated, any running sessions must have a mechanmism to inject the changes into its context

- Activity feed — a cross-session event stream (S3 wrote artifact, S1 went needs-you, op consolidate finished). The "what's happening across my fleet" river.

- "While you were away" digest — on return, a summary of every status change / artifact / completed op since last visit.

- Browser/desktop notifications + sound — the Notification hook already exists; wire it to real OS notifications when a session goes needs-you. This is what makes it a background tool you can walk away from.

- "Ask the vault" — a chat over the memory graph (a pooled agent + recall, no API key) — query your accumulated knowledge in natural language.

- Memory provenance + jump-back — each note links to the session/moment that produced it.

-- when brainstorming inside agent tower, the plans and specs and run must happen in the vault and not the project

---

- how can i delete a feature, whats the flow
- i absolutely hate the left panel showing sessions, those two button session and board, this needa better ux
- edit note in feature borad page, should take me to the note section on the right panel. urrently it gets to the session, but open artifactory tab
- write appropriate prompt to make sure the right memory goes into the feature memory and right one goes into project memory
- ai rename session must be called as soon as the first message is called
- the whole ux i feel needs some depth. itss too bland, inclugin when modal opens
- search feature needs fuzzy search accross all notes
- every session must know about agent-fleet, i should be able to ask in any session about the vault and what are the features this agent fleet gives, how do we achieve this

---

1. ops sessions are not working, for the first time it asks for permission and it gets stuck, either they dont show the terminal itself or the command is ont even present in the intpu. ops needs actions like stop session, restart
2. localhost server as a artifacts, i should be able to remove the pill from a session. removing the pill also removes the artifact - only for localhost live server. other artifacts like files must remain
3. deleteing a artifact from vault is nnot working
4. when archiving a feature, all the sessions must alobe moved from the sessions folder from outside
   7, archiving i can see anything inside the archive folder in vault
5. should be able to delete artifactory from the gallery page, again not hard delete it moves it arhcived after a confirmation dialog
6. should have a back button to go back to which ver page we came from, also we need url level navigation so when we refresh we are right where we are, the url must have inofrmation about that page

------------------- SKILL ---------------

5. update the skill to not reload every 3 seconds, also no scroll i should be able to see all in one screen so update html for skill. also keepa timeout for e2e if it does not end within 3 mins, then stop and proceedits fine

6. skill write to some fleet dir and then wehen it searches, agent tower moves it to artifactory dir. skill when it tries to reverify it is not able to dinf the files, can we make this better
