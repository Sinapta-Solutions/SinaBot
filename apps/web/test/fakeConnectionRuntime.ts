import { ConnectionDriver } from "@t3tools/client-runtime/connection";
import { Persistence } from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { connectionAtomRuntime, connectionLayerWithDriver } from "../src/connection/runtime";
import * as ConnectionStorage from "../src/connection/storage";
import { appAtomRegistry } from "../src/rpc/atomRegistry";
import { ENVIRONMENT_ID, fakeDriver } from "./fakeEnvironment";

export async function installFakeConnectionRuntime(): Promise<Disposable> {
  await Effect.runPromise(
    Effect.flatMap(Persistence.EnvironmentCacheStore, (store) => store.clear(ENVIRONMENT_ID)).pipe(
      Effect.provide(ConnectionStorage.layer),
    ),
  );
  appAtomRegistry.reset();
  const driverLayer = Layer.succeed(
    ConnectionDriver,
    ConnectionDriver.of({
      connect: (entry) => fakeDriver.connect(entry),
      preflight: () =>
        fakeDriver
          .preflight()
          .pipe(Effect.map((ready) => (ready ? ("ready" as const) : ("silent" as const)))),
      checkHost: () => Effect.succeed("unchecked"),
    }),
  );
  appAtomRegistry
    .ensureNode(connectionAtomRuntime.layer)
    .setInitialValue(connectionLayerWithDriver(driverLayer));
  return { [Symbol.dispose]: () => appAtomRegistry.reset() };
}
