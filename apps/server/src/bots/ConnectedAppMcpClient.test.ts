// oxlint-disable effecttsgo/node-builtin-import -- The test stands up a real MCP endpoint over node:http.
import * as NodeHttp from "node:http";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as ConnectedAppMcpClient from "./ConnectedAppMcpClient.ts";

const tools = [
  { name: "search", description: "Search mail", annotations: { readOnlyHint: true } },
  { name: "send", description: "Send mail" },
];

/** A streamable-HTTP MCP server; `sse` answers requests as server-sent events. */
const serve = (sse: boolean) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{
          readonly url: string;
          readonly server: NodeHttp.Server;
          seen: Array<string>;
        }>((resolve) => {
          const seen: Array<string> = [];
          const server = NodeHttp.createServer((request, response) => {
            let body = "";
            request.on("data", (chunk) => (body += chunk));
            request.on("end", () => {
              seen.push(
                `${request.headers.authorization ?? ""} ${request.headers["mcp-session-id"] ?? ""}`,
              );
              const message = JSON.parse(body) as {
                id?: number;
                method: string;
                params?: { name?: string };
              };
              if (message.id === undefined) {
                response.writeHead(202).end();
                return;
              }
              const result =
                message.method === "initialize"
                  ? {
                      protocolVersion: "2025-06-18",
                      capabilities: {},
                      serverInfo: { name: "mail" },
                    }
                  : message.method === "tools/list"
                    ? { tools }
                    : { content: [{ type: "text", text: `ran ${message.params?.name}` }] };
              const reply = JSON.stringify({ jsonrpc: "2.0", id: message.id, result });
              response.setHeader("mcp-session-id", "session-1");
              if (sse) {
                response.setHeader("content-type", "text/event-stream");
                response.end(
                  `event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: ${reply}\n\n`,
                );
              } else {
                response.setHeader("content-type", "application/json");
                response.end(reply);
              }
            });
          });
          server.listen(0, "127.0.0.1", () => {
            const address = server.address() as { port: number };
            resolve({ url: `http://127.0.0.1:${address.port}/mcp`, server, seen });
          });
        }),
    ),
    ({ server }) => Effect.promise(() => new Promise<void>((done) => server.close(() => done()))),
  );

it.effect.each([false, true])("lists and calls a connected app's tools (SSE: %s)", (sse) =>
  Effect.gen(function* () {
    const { url, seen } = yield* serve(sse);
    const client = yield* ConnectedAppMcpClient.ConnectedAppMcpClient;
    const endpoint = { url, bearerToken: "secret" };
    assert.deepStrictEqual(
      (yield* client.listTools(endpoint)).map((tool) => tool.name),
      ["search", "send"],
    );
    const result = yield* client.callTool(endpoint, "search", { query: "invoice" });
    assert.deepStrictEqual(result.content, [{ type: "text", text: "ran search" }]);
    // The handshake carries the credential; later requests also carry the session.
    assert.strictEqual(seen[0], "Bearer secret ");
    assert.strictEqual(seen.at(-1), "Bearer secret session-1");
  }).pipe(Effect.provide(ConnectedAppMcpClient.layer), Effect.scoped),
);

it("finds the answer among several server-sent events", () => {
  const text = `data: {"jsonrpc":"2.0","id":0,"result":{}}\n\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n`;
  assert.deepStrictEqual(ConnectedAppMcpClient.responseFor("text/event-stream", text, 1)?.result, {
    ok: true,
  });
  assert.isUndefined(ConnectedAppMcpClient.responseFor("application/json", "nope", 1));
});
