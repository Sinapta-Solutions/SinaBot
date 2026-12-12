import { ConnectionDriver } from "@t3tools/client-runtime/connection";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { connectionAtomRuntime, connectionLayerWithDriver } from "../src/connection/runtime";
import { appAtomRegistry } from "../src/rpc/atomRegistry";
import { fakeDriver } from "./fakeEnvironment";

export function installFakeConnectionRuntime(): Disposable {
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
