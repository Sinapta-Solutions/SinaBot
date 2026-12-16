import * as Effect from "effect/Effect";
import { Command, Flag } from "effect/cli";

import { projectLocationFlags } from "../../cli/config.ts";

export const r3MoveInCommand = Command.make("r3-move-in", {
  ...projectLocationFlags,
  from: Flag.String("from").pipe(
    Flag.withDescription("The R3 data dir to move in from. Defaults to ~/.r3-code/userdata."),
    Flag.optional,
  ),
  r3Home: Flag.String("r3-home").pipe(
    Flag.withDescription(
      "The R3 home --from was written under, when --from is a copy. Its scratch and worktrees folders are found from it.",
    ),
    Flag.optional,
  ),
  envMap: Flag.String("env-map").pipe(
    Flag.withDescription(
      "OLD_ID=NEW_ID: another machine's R3 environment id and its new id. Repeat for more.",
    ),
    Flag.atLeast(0),
  ),
  fullAccess: Flag.String("full-access").pipe(
    Flag.withDescription(
      "A bot (id or @handle) or scheduled task id whose mode moves to full-access. Repeat for more.",
    ),
    Flag.atLeast(0),
  ),
  apply: Flag.Boolean("apply").pipe(
    Flag.withDescription("Write the move-in. Without it, only show what it would do."),
    Flag.withDefault(false),
  ),
  json: Flag.Boolean("json").pipe(
    Flag.withDescription("Emit JSON instead of human-readable output."),
    Flag.withDefault(false),
  ),
}).pipe(
  // An operator command for the R3 switch runbook, so it stays out of T3's listed commands.
  Command.unlisted,
  Command.withDescription(
    "Move an R3 Code install's threads, projects, bots and routines into this server's data, once. The server must be stopped for --apply.",
  ),
  // Loaded on use: the server runtime is heavy and other commands must not pay for it.
  Command.withHandler((flags) =>
    Effect.promise(() => import("./run.ts")).pipe(
      Effect.flatMap(({ runMoveIn }) => runMoveIn(flags).pipe(Effect.scoped)),
    ),
  ),
);
