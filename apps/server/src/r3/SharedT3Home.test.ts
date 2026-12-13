import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { SERVER_EXIT_CODE_STATE_DIR_OWNED } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Runtime from "effect/Runtime";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { resolveServerConfig, type CliServerFlags } from "../cli/config.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as ServiceLauncherClient from "../cloud/serviceLauncherClient.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../cloud/serviceProtocol.ts";
import * as ServerConfig from "../config.ts";
import * as DesktopAppUpdate from "../desktopUpdate/DesktopAppUpdate.ts";
import { migrationManifest, runMigrations } from "../persistence/Migrations.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { r3SelfUpdateCapability } from "./SelfUpdateCapability.ts";

const R3 = { T3CODE_APP_FLAVOR: "r3" };
const STOCK = {};
const withEnv = (env: Record<string, string>) =>
  ConfigProvider.layer(ConfigProvider.fromEnv({ env }));
const head = Math.max(...migrationManifest.map(([id]) => id));

const noFlags: CliServerFlags = {
  mode: Option.none(),
  port: Option.none(),
  host: Option.none(),
  baseDir: Option.none(),
  cwd: Option.none(),
  devUrl: Option.none(),
  noBrowser: Option.none(),
  bootstrapFd: Option.none(),
  autoBootstrapProjectFromCwd: Option.none(),
  logWebSocketEvents: Option.none(),
  tailscaleServeEnabled: Option.none(),
  tailscaleServePort: Option.none(),
  lan: Option.none(),
};

const serverConfigIn = (home: string, env: Record<string, string>) =>
  resolveServerConfig(noFlags, Option.none(), {
    prepareDirectories: false,
    selectAutomaticPort: (preferred) => Effect.succeed(preferred),
  }).pipe(
    Effect.provide(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer, withEnv(env)),
    ),
    Effect.provideService(HostProcess.HomeDirectory, home),
  );

describe("R3 on T3 Code's home", () => {
  it.layer(
    Layer.mergeAll(ProcessRunner.layer, Layer.succeed(HostProcess.Environment, {})).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  )("one server per home", (it) => {
    it.effect("refuses R3 while official T3 Code owns the same home, and the reverse", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-shared-home-" });
        const r3 = yield* serverConfigIn(home, R3);
        const stock = yield* serverConfigIn(home, STOCK);
        assert.equal(r3.stateDir, path.join(home, ".t3", "userdata"));
        assert.equal(r3.stateDir, stock.stateDir);
        assert.equal(r3.dbPath, stock.dbPath);
        assert.equal(r3.environmentIdPath, stock.environmentIdPath);
        assert.equal(r3.secretsDir, stock.secretsDir);
        assert.equal(r3.serverRuntimeStatePath, stock.serverRuntimeStatePath);

        for (const [first, second] of [
          [stock, r3],
          [r3, stock],
        ] as const) {
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* ServerOwnership.acquireServerOwnership(first.serverRuntimeStatePath);
              const refused = yield* ServerOwnership.acquireServerOwnership(
                second.serverRuntimeStatePath,
              ).pipe(Effect.flip);
              assert.equal(refused._tag, "ServerAlreadyRunningError");
              assert.include(refused.message, `A T3 Code server already owns ${r3.stateDir}.`);
              // Supervisors stop restarting on this exit code instead of looping.
              assert.equal(
                (refused as { readonly [Runtime.errorExitCode]?: number })[Runtime.errorExitCode],
                SERVER_EXIT_CODE_STATE_DIR_OWNED,
              );
            }),
          );
        }
      }).pipe(Effect.scoped),
    );
  });

  describe("data from a newer build", () => {
    const recordFuture = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${head + 1}, 'FutureMigration'), (${head + 2}, 'AnotherFutureMigration')
      `;
      return sql;
    });
    const ledger = (sql: SqlClient.SqlClient) =>
      sql<{ readonly migration_id: number }>`
        SELECT migration_id FROM effect_sql_migrations ORDER BY migration_id
      `.pipe(Effect.map((rows) => rows.map((row) => row.migration_id)));

    it.effect("refuses to start R3 and leaves the database as it was", () =>
      Effect.gen(function* () {
        const sql = yield* recordFuture.pipe(Effect.provide(withEnv(STOCK)));
        const before = yield* ledger(sql);
        const refused = yield* runMigrations().pipe(Effect.provide(withEnv(R3)), Effect.flip);
        assert.equal(refused._tag, "MigrationError");
        assert.equal(
          refused.message,
          `This data was written by a newer T3 Code or R3 Code (migrations: ${head + 1}_FutureMigration, ${head + 2}_AnotherFutureMigration). Update R3 Code first. R3 Code did not start, and the database was not changed.`,
        );
        assert.deepStrictEqual(yield* ledger(sql), before);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
    );

    it.effect("uses T3 Code's refusal for newer migrations in stock mode", () =>
      Effect.gen(function* () {
        const sql = yield* recordFuture;
        const before = yield* ledger(sql);
        const failure = yield* Effect.flip(runMigrations());
        assert.equal(failure._tag, "MigrationError");
        assert.equal(
          failure.message,
          `This T3 Code build does not support database migration ${head + 2}_AnotherFutureMigration. Its latest migration is ${head}. Start the build that wrote the database or update to a release that includes this migration.`,
        );
        assert.deepStrictEqual(yield* ledger(sql), before);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(withEnv(STOCK), NodeSqliteClient.layer({ filename: ":memory:" })),
        ),
      ),
    );

    it.effect("does not count an early R3 build's own ledger row as newer data", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        yield* sql`
          INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${head + 1}, 'Bots')
        `;
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.notInclude(yield* ledger(sql), head + 1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(withEnv(R3), NodeSqliteClient.layer({ filename: ":memory:" })),
        ),
      ),
    );
  });

  it.layer(NodeServices.layer)("remote server updates", (it) => {
    const failingRunner = ProcessRunner.ProcessRunner.of({
      run: () =>
        Effect.succeed({
          stdout: "",
          stderr: "",
          code: ChildProcessSpawner.ExitCode(1),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        }),
    });
    const updateAsBootService = (env: Record<string, string>) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "r3-self-update-" });
        const requested: Array<string> = [];
        const config = yield* ServerConfig.ServerConfig.pipe(
          Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
        );
        const selfUpdate = yield* ServerSelfUpdate.make().pipe(
          Effect.provideService(ProcessRunner.ProcessRunner, failingRunner),
          Effect.provideService(
            ServiceLauncherClient.ServiceLauncherClient,
            ServiceLauncherClient.ServiceLauncherClient.of({
              managed: true,
              protocol: SERVICE_LAUNCHER_PROTOCOL,
              requestUpdate: () => Effect.die("unexpected launcher update"),
              prepareTrial: () => Effect.undefined,
            }),
          ),
          Effect.provideService(DesktopAppUpdate.DesktopAppUpdate, {
            available: false,
            run: () => Effect.die("unexpected desktop app update"),
            commit: () => Effect.die("unexpected desktop app update"),
          }),
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.sync(() => {
                requested.push(request.url);
                return HttpClientResponse.fromWeb(request, new Response("", { status: 403 }));
              }),
            ),
          ),
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(HostProcess.Architecture, "x64"),
          Effect.provide(
            Layer.mergeAll(
              ServerConfig.layer({ ...config, mode: "web" }),
              ManagedPolicy.layerTest(),
              withEnv(env),
            ),
          ),
        );
        const error = yield* selfUpdate.update({ targetVersion: "1.1.0" }).pipe(Effect.flip);
        return { error, requested };
      }).pipe(Effect.scoped);

    it.effect("never downloads official t3 into an R3 server's home", () =>
      Effect.gen(function* () {
        const r3 = yield* updateAsBootService(R3);
        assert.deepStrictEqual(r3.requested, []);
        assert.notInclude(r3.error.reason, "Could not prepare");

        // The same request on official T3 Code reaches its release feed.
        const stock = yield* updateAsBootService(STOCK);
        assert.isAbove(stock.requested.length, 0);
        assert.include(stock.error.reason, "Could not prepare t3@1.1.0");
      }),
    );

    it.effect("reports no remote update for a launcher-managed R3 server", () =>
      Effect.gen(function* () {
        const capability = (env: Record<string, string>, value: "boot-service" | null) =>
          r3SelfUpdateCapability(value).pipe(Effect.provide(withEnv(env)));
        assert.isNull(yield* capability(R3, "boot-service"));
        assert.equal(yield* capability(STOCK, "boot-service"), "boot-service");
        assert.equal(
          yield* r3SelfUpdateCapability("desktop-managed").pipe(Effect.provide(withEnv(R3))),
          "desktop-managed",
        );
      }),
    );
  });
});
