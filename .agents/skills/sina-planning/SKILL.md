---
name: sina-planning
description: Start or resume SinaBot sessions, find the right note in Cérebro, plan deliveries with Spec Kit, and keep documentation indexes up to date.
---

# SINA Planning

Use this skill when starting or resuming any SinaBot session, including worktree sessions. Confirm the project before applying it.

## Start or resume a session

1. Confirm the objective, authorized scope, owners, and existing session or dossier. In the selected checkout, run `git rev-parse --show-toplevel HEAD`, `git status --short --branch`, and `git remote -v`. In a worktree, verify its association and expected base before writing. Preserve local work from other deliveries.
2. Read the applicable `AGENTS.md`, the checkout's [constitution](../../../.specify/memory/constitution.md), and the Cérebro entry point.

   ```bash
   notesmd-cli print 'SinaBot Dev/Index.md' --vault 'Cérebro'
   ```

3. Follow the relevant topic to its decision or dossier. When resuming, read the specification, tasks, and handoff if available. The main index links to the guide for looking up symbols and calls with Codebase Memory and checking gaps against the source. The `SinaBot/` folder holds bot memory. Work with the project documentation in `SinaBot Dev/`.

## Plan a delivery

- Use the checkout's Spec Kit. For existing work, keep its ID and use the associated dossier. A simple investigation can use existing notes.
- For a new delivery, check for an unused global ID across `feat`, `chore`, `bug`, and `test`. Use `SinaBot Dev/Planos/<type>/<NNN-short-name>/` with `Index.md`, `spec.md`, `plan.md`, and `tasks.md`. Link the session with a `[TYPE NN] Short title`, such as `[FEAT 01] Memória e autonomia dos bots`. Use at least three digits in the folder and two in the title. Preserve task IDs `T001`, `T002`, and onward.
- Use `$speckit-specify` for behavior and observable acceptance criteria, `$speckit-plan` for the approach, risks, and proportional validation, `$speckit-tasks` for verifiable steps, and `$speckit-analyze` for consistency. Use `$speckit-implement` when implementation is authorized. Record decisions, observed status, evidence, and open items in the dossier.
- In the selected checkout, point Spec Kit to the plan's absolute directory. To verify while preserving the local pointer, run `SPECIFY_FEATURE_DIRECTORY='<absolute dossier path>' SPECIFY_FEATURE_NO_PERSIST=1 .specify/scripts/bash/check-prerequisites.sh --json --require-spec --require-tasks --include-tasks`.

## Maintain the indexes

- When adding, moving, or changing a relevant topic, artifact, location, or status, update the local index and any affected category and parent indexes as part of the same work. Verify every changed link before finishing.
- Keep one list per level. The main index routes by topic, the category index lists dossiers, and the dossier's `Index.md` records the objective, status, location, session, and links to the specification, plan, tasks, handoff, and available evidence. Use full vault paths in wikilinks.
- Verify the registered vault and exact paths. Use NotesMD to write or to read back a safe local replacement. Work in sequence, preserve the previous note when replacing it, and read the saved content back with NotesMD to compare it.

## Coordinate and close the work

- The coordinator retains authorization, follows the work through completion, and verifies the result. Assign one writer per area and one owner for shared indexes. For delegated work, scope paths, evidence, and completion criteria under the applicable orchestration policy.
- Report the observed outcome, checks, open items, and links to the dossier, session, and evidence to M.i.A. Keep the session active until acceptance. M.i.A. applies Settle after verifying the delivery. Reopen a settled session only at Yantor's explicit request.
