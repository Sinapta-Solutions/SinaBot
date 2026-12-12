// oxlint-disable effecttsgo/global-date -- Playwright callbacks run outside the Effect runtime.
import type {
  PreviewAutomationConsoleEntry,
  PreviewAutomationConsoleLogsInput,
  PreviewAutomationDownloadEntry,
  PreviewAutomationDownloadsInput,
  PreviewAutomationNetworkEntry,
  PreviewAutomationNetworkLogsInput,
} from "@t3tools/contracts";
import { constVoid } from "effect/Function";
import type { Request, Response } from "playwright-core";

import * as ServerBrowserPage from "../preview/ServerBrowserPage.ts";

const NETWORK_HEADER_LIMIT = 64;
const NETWORK_HEADER_VALUE_LIMIT = 1024;
const NETWORK_BODY_PREVIEW_LIMIT = 4096;
const REDACTED_HEADER_VALUE = "<REDACTED>";
/** Names that carry credentials: auth and cookie headers, API keys, CSRF and session tokens. */
const SENSITIVE_NAME =
  /auth(?!or(?:s|ity)?(?![a-z]))|cookie|token(?!s)|api[-_]?key|secret|csrf|xsrf|session|password|signature/i;
export const boundedHeaders = (headers: Record<string, string>) => {
  const bounded: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers).slice(0, NETWORK_HEADER_LIMIT)) {
    bounded[name] = SENSITIVE_NAME.test(name)
      ? REDACTED_HEADER_VALUE
      : value.slice(0, NETWORK_HEADER_VALUE_LIMIT);
  }
  return bounded;
};

/** Masks string and number values of credential-named JSON fields in a body preview. */
export const redactBodyPreview = (body: string) =>
  body.replace(
    /("([^"\\]*)"\s*:\s*)("(?:[^"\\]|\\.)*"|-?\d[\w.+-]*)/g,
    (match, prefix: string, name: string) =>
      SENSITIVE_NAME.test(name) ? `${prefix}"${REDACTED_HEADER_VALUE}"` : match,
  );

const isTextualResponse = (contentType: string) =>
  /^(?:text\/|application\/(?:json|xml|graphql)\b|application\/[^;\s]+\+(?:json|xml)\b)/i.test(
    contentType.trim(),
  );

const pushBounded = (
  entries: Array<PreviewAutomationNetworkEntry>,
  entry: PreviewAutomationNetworkEntry,
) => {
  entries.push(entry);
  if (entries.length > ServerBrowserPage.DIAGNOSTIC_BUFFER_LIMIT)
    entries.splice(0, entries.length - ServerBrowserPage.DIAGNOSTIC_BUFFER_LIMIT);
};

export function createNetworkLog(entries: Array<PreviewAutomationNetworkEntry>) {
  const requestStartedAt = new WeakMap<object, number>();
  const requestHeaders = (request: { headers(): Record<string, string> }) => {
    try {
      return boundedHeaders(request.headers());
    } catch {
      return undefined;
    }
  };
  const durationOf = (request: object) => {
    const started = requestStartedAt.get(request);
    return started === undefined ? undefined : Math.max(0, performance.now() - started);
  };

  const requestFailed = (request: Request, errorText: string) => {
    const headers = requestHeaders(request);
    const durationMs = durationOf(request);
    pushBounded(entries, {
      url: ServerBrowserPage.withoutDataPayload(request.url()),
      method: request.method(),
      status: null,
      failed: true,
      errorText,
      timestamp: new Date().toISOString(),
      ...(headers === undefined ? {} : { requestHeaders: headers }),
      ...(durationMs === undefined ? {} : { durationMs }),
    });
  };
  const recordResponse = (response: Response) => {
    const request = response.request();
    const headers = requestHeaders(request);
    const durationMs = durationOf(request);
    const entry: {
      -readonly [K in keyof PreviewAutomationNetworkEntry]: PreviewAutomationNetworkEntry[K];
    } = {
      url: ServerBrowserPage.withoutDataPayload(response.url()),
      method: request.method(),
      status: response.status(),
      failed: false,
      timestamp: new Date().toISOString(),
      ...(headers === undefined ? {} : { requestHeaders: headers }),
      ...(durationMs === undefined ? {} : { durationMs }),
    };
    try {
      entry.responseHeaders = boundedHeaders(response.headers());
    } catch {}
    pushBounded(entries, entry);
    void (async () => {
      const contentType = entry.responseHeaders?.["content-type"] ?? "";
      if (!isTextualResponse(contentType)) return;
      const body = await response.body().catch(() => null);
      if (body === null) return;
      entry.responseBodyPreview = redactBodyPreview(
        body.toString("utf8", 0, Math.min(body.length, NETWORK_BODY_PREVIEW_LIMIT * 2)),
      ).slice(0, NETWORK_BODY_PREVIEW_LIMIT);
    })().catch(constVoid);
  };
  return {
    recordRequest: (request: Request) => {
      requestStartedAt.set(request, performance.now());
    },
    requestFailed,
    recordResponse,
  };
}

const takeLimited = <A>(entries: ReadonlyArray<A>, limit: number | undefined) =>
  limit === undefined ? [...entries] : entries.slice(-limit);

export const downloadEntries = (
  downloads: ReadonlyArray<PreviewAutomationDownloadEntry>,
  input: PreviewAutomationDownloadsInput,
) => ({
  downloads: takeLimited(
    downloads.map(({ fileName, path, sizeBytes, url, completedAt }) => ({
      fileName,
      path,
      sizeBytes,
      url,
      completedAt,
    })),
    input.limit,
  ),
});

export const consoleLogEntries = (
  log: ReadonlyArray<PreviewAutomationConsoleEntry>,
  input: PreviewAutomationConsoleLogsInput,
) => {
  const sinceMs = input.since === undefined ? undefined : Date.parse(input.since);
  if (sinceMs !== undefined && Number.isNaN(sinceMs)) {
    throw new ServerBrowserPage.ServerBrowserOperationError({
      tag: "PreviewAutomationExecutionError",
      message: "consoleLogs `since` must be an ISO timestamp.",
    });
  }
  const entries = log.filter(
    (entry) =>
      (input.level === undefined || entry.level === input.level) &&
      (sinceMs === undefined || Date.parse(entry.timestamp) >= sinceMs),
  );
  return { consoleEntries: takeLimited(entries, input.limit) };
};

export const networkLogEntries = (
  log: ReadonlyArray<PreviewAutomationNetworkEntry>,
  input: PreviewAutomationNetworkLogsInput,
) => {
  const method = input.method?.toUpperCase();
  const entries = log.filter(
    (entry) =>
      (input.urlIncludes === undefined || entry.url.includes(input.urlIncludes)) &&
      (method === undefined || entry.method.toUpperCase() === method) &&
      (input.statusMin === undefined ||
        (entry.status !== null && entry.status >= input.statusMin)) &&
      (input.statusMax === undefined ||
        (entry.status !== null && entry.status <= input.statusMax)) &&
      (input.failedOnly !== true || entry.failed),
  );
  return { networkEntries: takeLimited(entries, input.limit) };
};
