import {
  type EnvironmentId,
  OrchestratorMcpFailure,
  type PeerLinkError,
  type ProviderInteractionMode,
  type OrchestrationV2LinkedSender,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PeerLinks from "./PeerLinks.ts";

/** The only MCP protocol version a T3 Code `/mcp` registers. */
const PROTOCOL_VERSION = "2025-06-18";

/** A title can be any length; the header carrying it stays well under HTTP header limits. */
const SENDER_TITLE_MAX_LENGTH = 200;

/** The limits a call carries to the peer: the calling agent's modes here. */
export interface PeerCallLimits {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

/**
 * The person behind the call here, whom a peer's tool may ask to approve something. Over
 * 2026-07-28 the peer answers the call with its question, which is asked here; the call is then
 * made again with the answer. `available` is false where nobody here can be asked, so the peer
 * refuses as it would for any client that cannot ask.
 */
export interface PeerAskPerson {
  readonly available: boolean;
  /** "pending" when the question went out with this call's own answer; the call ends here. */
  readonly ask: (question: {
    readonly key: string;
    readonly message: string;
    readonly state: string;
  }) => Effect.Effect<"accept" | "decline" | "pending">;
}

/**
 * Calls a linked environment's T3 MCP tools as this environment's outside
 * agent. Each call carries the calling agent's limits in `T3-Mode-Limit`, so
 * the peer enforces the narrower of those and the link's own access.
 */
export class PeerMcpClient extends Context.Service<
  PeerMcpClient,
  {
    /** Calls `tool` on the peer and decodes its structured result with `success`. */
    readonly call: <S extends Schema.Decoder<unknown>>(input: {
      readonly environmentId: EnvironmentId;
      readonly tool: string;
      readonly arguments: Record<string, unknown>;
      readonly limits: PeerCallLimits;
      /** The thread here the call is made for, sent as `T3-Sender-Thread`. */
      readonly sender?: OrchestrationV2LinkedSender;
      /** For a tool that may ask its person: the call goes sessionless, and the peer's questions come here. */
      readonly askPerson?: PeerAskPerson;
      readonly success: S;
    }) => Effect.Effect<S["Type"], OrchestratorMcpFailure>;
  }
>()("t3/peer/PeerMcpClient") {}

/** The protocol a call that may ask its person goes over: it answers with the question. */
const SESSIONLESS_PROTOCOL_VERSION = "2026-07-28";
/** A peer that asks again after every answer is not asking a question this side can settle. */
const MAX_QUESTION_ROUNDS = 3;

const PeerQuestion = Schema.Struct({
  method: Schema.String,
  params: Schema.optional(
    Schema.Struct({
      mode: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      requestedSchema: Schema.optional(
        Schema.Struct({
          properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
        }),
      ),
    }),
  ),
});

const ToolCallResponse = Schema.Struct({
  result: Schema.optional(
    Schema.Struct({
      content: Schema.optional(
        Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })),
      ),
      structuredContent: Schema.optional(Schema.Unknown),
      isError: Schema.optional(Schema.Boolean),
      resultType: Schema.optional(Schema.String),
      inputRequests: Schema.optional(Schema.Record(Schema.String, PeerQuestion)),
      requestState: Schema.optional(Schema.String),
    }),
  ),
  error: Schema.optional(Schema.Struct({ code: Schema.Number, message: Schema.String })),
});
const decodeToolCallResponse = Schema.decodeUnknownEffect(Schema.fromJsonString(ToolCallResponse));
const decodeFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ code: OrchestratorMcpFailure.fields.code, message: Schema.String }),
  ),
);

const NOTHING_SENT =
  "The call did not run there. Retry once in a moment; if it fails again, tell the user instead of retrying.";
const OUTCOME_UNKNOWN =
  "The call may still have run there. Retry a read once. Do not repeat a send or launch unless reading there shows it did not arrive; if you cannot tell, tell the user the outcome is unknown.";

/**
 * A lost transport, as the agent that asked hears it: what kind of failure it
 * was, whether the call can have run there, and whether to retry. All stay
 * `orchestration_error`, which `RemoteDelegation` already follows again.
 */
export const transportFailure = {
  /** No address answered as this peer, so the token never left. */
  unreachable: (didNotAnswer: string) =>
    new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `${didNotAnswer} It may be offline or asleep, or its address may have changed, and the call did not run there. Retrying right away rarely helps: go on with other work and try again later, or tell the user it is unreachable.`,
    }),
  /** The peer answered the reachability check, then no session started. */
  sessionNotStarted: new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: `The linked environment answered a reachability check, then did not start a session. It may be waking up or restarting. ${NOTHING_SENT}`,
  }),
  /** The tool request left and no reply came back. */
  replyLost: new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: `The connection to the linked environment dropped before its reply arrived. ${OUTCOME_UNKNOWN}`,
  }),
  /** A 5xx is mostly a tunnel or proxy speaking for a peer behind it, such as Cloudflare's 524. */
  gateway: (status: number, toolRequestSent: boolean) =>
    new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `The linked environment's address answered HTTP ${status} instead of T3 Code. That is usually a tunnel or proxy in front of it reporting that T3 Code there is down, restarting, or took too long. ${toolRequestSent ? OUTCOME_UNKNOWN : NOTHING_SENT}`,
    }),
};

/** The handshake's own transport failure, kept apart from one after the tool request left. */
class PeerSessionNotStarted extends Schema.TaggedError<PeerSessionNotStarted>()(
  "PeerSessionNotStarted",
  { cause: Schema.Defect() },
) {}

/** A 5xx from the peer's address, which says nothing lasting about the link. */
class PeerGatewayError extends Schema.TaggedError<PeerGatewayError>()("PeerGatewayError", {
  status: Schema.Number,
  toolRequestSent: Schema.Boolean,
}) {}

/** A peer link problem, as the agent that asked hears it. */
const fromLinkError = (error: PeerLinkError) =>
  error.reason === "unreachable"
    ? transportFailure.unreachable(error.message)
    : new OrchestratorMcpFailure({
        code:
          error.reason === "unknown_link"
            ? "invalid_request"
            : error.reason === "expired" || error.reason === "incompatible"
              ? "capability_denied"
              : "orchestration_error",
        message: error.message,
      });

/** A peer whose links are off, by policy or an older one's Labs beta. Not final: a task there resumes once they are on. */
const linkedEnvironmentsOffThere = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message:
    "The linked environment has linked environments turned off, by its organization's policy or, on an older version, in its Settings → Labs.",
});

const unrelayableQuestion = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "The linked environment asked for input that this environment cannot pass on.",
});

/** Ends a call whose question went out with this call's answer; that request replaces it. */
const waitingForPerson = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "Waiting for the user's answer.",
});

/** The body of an MCP response: JSON, or a single server-sent event carrying JSON. */
const responseJson = (contentType: string | undefined, text: string) =>
  contentType?.includes("text/event-stream") === true
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trim())
        .join("")
    : text;

const make = Effect.gen(function* () {
  const links = yield* PeerLinks.PeerLinks;
  const httpClient = yield* HttpClient.HttpClient;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  // One MCP session per peer and address, reused across calls. The peer keeps
  // sessions in memory, so a restart there answers 404 and we start a new one.
  const sessions = yield* Ref.make<ReadonlyMap<string, string>>(new Map());

  const post = (url: string, token: string, body: unknown, headers: Record<string, string>) =>
    httpClient.execute(
      HttpClientRequest.post(`${url}/mcp`).pipe(
        HttpClientRequest.setHeaders({
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
          ...headers,
        }),
        HttpClientRequest.setBody(HttpBody.text(JSON.stringify(body), "application/json")),
      ),
    );

  // A peer that renews a used link says when it now ends; one that does not sends nothing.
  const recordLinkExpiry = (
    link: PeerLinks.ResolvedPeerLink["link"],
    headers: Readonly<Record<string, string>>,
  ) =>
    Option.match(
      Option.filter(
        Option.flatMap(
          Option.fromNullishOr(headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
          DateTime.make,
        ),
        (expiresAt) => !DateTime.Equivalence(expiresAt, link.expiresAt),
      ),
      {
        onNone: () => Effect.void,
        onSome: (expiresAt) => links.recordExpiry(link.environmentId, expiresAt),
      },
    );

  const openSession = Effect.fn("PeerMcpClient.openSession")(
    function* (
      { link, url, token }: PeerLinks.ResolvedPeerLink,
      limitHeader: Record<string, string>,
    ) {
      const initialized = yield* post(
        url,
        token,
        {
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "t3code-peer", version: "1" },
          },
        },
        limitHeader,
      );
      const sessionId = initialized.headers["mcp-session-id"];
      if (initialized.status === 403) return yield* linkedEnvironmentsOffThere;
      if (initialized.status >= 500) {
        return yield* new PeerGatewayError({ status: initialized.status, toolRequestSent: false });
      }
      if (initialized.status !== 200 || sessionId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: initialized.status === 401 ? "capability_denied" : "orchestration_error",
          message:
            initialized.status === 401
              ? "The linked environment no longer accepts this link. It may have been revoked there; link it again."
              : `The linked environment refused to start an MCP session (HTTP ${initialized.status}).`,
        });
      }
      yield* recordLinkExpiry(link, initialized.headers);
      const notified = yield* post(
        url,
        token,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { ...limitHeader, "mcp-session-id": sessionId, "mcp-protocol-version": PROTOCOL_VERSION },
      );
      if (notified.status >= 500) {
        return yield* new PeerGatewayError({ status: notified.status, toolRequestSent: false });
      }
      return sessionId;
    },
    // Only the handshake is bounded: a forwarded tool call may wait for minutes.
    (effect, { url }) =>
      effect.pipe(
        Effect.timeout(PeerLinks.probeTimeout(url)),
        Effect.catchTags({
          HttpClientError: (cause) => Effect.fail(new PeerSessionNotStarted({ cause })),
          TimeoutError: (cause) => Effect.fail(new PeerSessionNotStarted({ cause })),
        }),
      ),
  );

  const call: PeerMcpClient["Service"]["call"] = Effect.fn("PeerMcpClient.call")(
    function* (input) {
      const resolved = yield* links.resolve(input.environmentId);
      const limitHeader = {
        [McpInvocationContext.MODE_LIMIT_HEADER]: `${input.limits.runtimeMode}/${input.limits.interactionMode}`,
      };
      const senderHeader =
        input.sender === undefined
          ? {}
          : {
              [McpInvocationContext.SENDER_THREAD_HEADER]: [
                input.sender.environmentId,
                input.sender.threadId,
                // Whole code points, so a cut never leaves half an emoji for encodeURIComponent.
                Array.from(input.sender.title).slice(0, SENDER_TITLE_MAX_LENGTH).join(""),
              ]
                // encodeURIComponent throws on an unpaired surrogate, which a title can hold.
                .map((part) => encodeURIComponent(part.toWellFormed()))
                .join("/"),
            };
      // The peer keeps the name this environment paired with; this one follows a rename.
      const labelHeader = {
        [McpInvocationContext.LINK_LABEL_HEADER]: encodeURIComponent(
          `${PeerLinks.LINK_CLIENT_NAME_PREFIX}${(yield* environment.getDescriptor).label}`.toWellFormed(),
        ),
      };
      const toolCall = (extra: Record<string, unknown>) => ({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: input.tool, arguments: input.arguments, ...extra },
      });
      const overSession = Effect.gen(function* () {
        const sessionKey = `${input.environmentId} ${resolved.url}`;
        const callOnce = (sessionId: string) =>
          post(resolved.url, resolved.token, toolCall({}), {
            ...limitHeader,
            ...senderHeader,
            ...labelHeader,
            "mcp-session-id": sessionId,
            "mcp-protocol-version": PROTOCOL_VERSION,
          });
        const existing = (yield* Ref.get(sessions)).get(sessionKey);
        const sessionId = existing ?? (yield* openSession(resolved, limitHeader));
        // The initialized session outlives a tool request, including a long wait or cancellation.
        if (existing === undefined) {
          yield* Ref.update(sessions, (current) => new Map(current).set(sessionKey, sessionId));
        }
        const response = yield* callOnce(sessionId);
        if (response.status !== 404) return response;
        const renewed = yield* openSession(resolved, limitHeader);
        yield* Ref.update(sessions, (current) => new Map(current).set(sessionKey, renewed));
        return yield* callOnce(renewed);
      });
      const readBody = Effect.fnUntraced(function* (
        response: HttpClientResponse.HttpClientResponse,
      ) {
        if (response.status === 401) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              "The linked environment no longer accepts this link. It may have been revoked there; link it again.",
          });
        }
        if (response.status === 403) return yield* linkedEnvironmentsOffThere;
        if (response.status >= 500) {
          return yield* new PeerGatewayError({ status: response.status, toolRequestSent: true });
        }
        if (response.status !== 200) {
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `The linked environment answered HTTP ${response.status}.`,
          });
        }
        yield* recordLinkExpiry(resolved.link, response.headers);
        return yield* decodeToolCallResponse(
          responseJson(response.headers["content-type"], yield* response.text),
        ).pipe(
          Effect.mapError(
            () =>
              // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field; the peer's malformed answer is not relayed to the agent
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "The linked environment answered in an unexpected shape.",
              }),
          ),
        );
      });
      const askPerson = input.askPerson;
      let body: typeof ToolCallResponse.Type;
      if (askPerson === undefined) {
        body = yield* readBody(yield* overSession);
      } else {
        const sessionless = (continuation: Record<string, unknown>) =>
          post(
            resolved.url,
            resolved.token,
            toolCall({
              ...continuation,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": SESSIONLESS_PROTOCOL_VERSION,
                "io.modelcontextprotocol/clientCapabilities": askPerson.available
                  ? { elicitation: { form: {} } }
                  : {},
                "io.modelcontextprotocol/clientInfo": { name: "t3code-peer", version: "1" },
              },
            }),
            {
              ...limitHeader,
              ...senderHeader,
              ...labelHeader,
              "mcp-method": "tools/call",
              "mcp-name": input.tool,
              "mcp-protocol-version": SESSIONLESS_PROTOCOL_VERSION,
            },
          );
        let continuation: Record<string, unknown> = {};
        for (let round = 1; ; round++) {
          body = yield* readBody(yield* sessionless(continuation));
          const asked = body.result;
          if (asked?.resultType !== "input_required") break;
          if (round === MAX_QUESTION_ROUNDS) return Result.fail(unrelayableQuestion);
          const inputResponses: Record<
            string,
            { action: "accept"; content: Record<string, never> } | { action: "decline" }
          > = {};
          for (const [key, question] of Object.entries(asked.inputRequests ?? {})) {
            const message = question.params?.message;
            // Only a yes-or-no question can be put to the person here as it was asked there.
            if (
              question.method !== "elicitation/create" ||
              (question.params?.mode ?? "form") !== "form" ||
              message === undefined ||
              Object.keys(question.params?.requestedSchema?.properties ?? {}).length > 0
            ) {
              return Result.fail(unrelayableQuestion);
            }
            const answer = yield* askPerson.ask({
              key,
              message,
              state: `${input.environmentId} ${asked.requestState ?? ""}`,
            });
            if (answer === "pending") return Result.fail(waitingForPerson);
            inputResponses[key] =
              answer === "accept" ? { action: "accept", content: {} } : { action: "decline" };
          }
          continuation = {
            inputResponses,
            ...(asked.requestState === undefined ? {} : { requestState: asked.requestState }),
          };
        }
      }
      if (body.error !== undefined) {
        return Result.fail(
          new OrchestratorMcpFailure({ code: "invalid_request", message: body.error.message }),
        );
      }
      if (body.result === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "The linked environment returned no result.",
        });
      }
      const text = (body.result.content ?? []).map((part) => part.text ?? "").join("");
      if (body.result.isError === true) {
        // A refusal keeps the peer's own code, so the agent sees why it was refused.
        const refused = decodeFailure(text);
        return Result.fail(
          refused._tag === "Some"
            ? new OrchestratorMcpFailure({
                code: refused.value.code,
                message: refused.value.message,
              })
            : new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: text || "The linked environment refused the call.",
              }),
        );
      }
      const success = Schema.fromJsonString(input.success);
      return yield* Schema.decodeEffect(success)(text).pipe(
        Effect.map(Result.succeed),
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field; the peer's malformed answer is not relayed to the agent
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message:
                "The linked environment's answer did not match this version. Update both environments.",
            }),
        ),
      );
    },
    (effect, input) =>
      effect.pipe(
        Effect.tapError((error) =>
          // Listing checks again whether the peer answers, so a stored
          // "did not answer" would only outlast the peer waking up.
          error._tag === "HttpClientError" ||
          error._tag === "PeerSessionNotStarted" ||
          error._tag === "PeerGatewayError" ||
          (error._tag === "PeerLinkError" && error.reason === "unreachable")
            ? Effect.void
            : links.recordOutcome(input.environmentId, { error: error.message }),
        ),
        // A refusal is still an answer: the link works, so only this call fails.
        Effect.tap(() => links.recordOutcome(input.environmentId, { error: null })),
        Effect.catchTags({
          PeerLinkError: (error) => Effect.fail(fromLinkError(error)),
          PeerSessionNotStarted: () => Effect.fail(transportFailure.sessionNotStarted),
          PeerGatewayError: (error) =>
            Effect.fail(transportFailure.gateway(error.status, error.toolRequestSent)),
          // Past the handshake, so the tool request left before the transport dropped.
          HttpClientError: () => Effect.fail(transportFailure.replyLost),
        }),
        Effect.flatMap(Effect.fromResult),
      ),
  );

  return PeerMcpClient.of({ call });
});

export const layer = Layer.effect(PeerMcpClient, make);
