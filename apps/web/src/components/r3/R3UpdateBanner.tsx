import { isR3UpdateBusy, R3UpdateView } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import * as Schema from "effect/Schema";
import { useGT, plural, part, n } from "gt-react";
import { ArrowUpCircleIcon, ChevronRightIcon } from "lucide-react";

import { IS_R3_CODE } from "../../branding";
import { readDesktopPrimaryBearerToken } from "../../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary/target";
import { SidebarUpdateReleaseNotes } from "../sidebar/SidebarUpdateReleaseNotes";
import { Button } from "../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

const url = () => resolvePrimaryEnvironmentHttpUrl("/api/r3-update");
const auth = async () => {
  const token = await readDesktopPrimaryBearerToken();
  if (!token) throw new Error("SinaBot desktop session unavailable");
  return { Authorization: `Bearer ${token}` };
};

const decodeUpdate = Schema.decodeUnknownSync(R3UpdateView);
const read = async (signal: AbortSignal) => {
  const response = await fetch(url(), { headers: await auth(), signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return decodeUpdate(await response.json());
};

const action = async (action: "install" | "rollback") => {
  const response = await fetch(url(), {
    method: "POST",
    headers: { ...(await auth()), "Content-Type": "application/json" },
    body: JSON.stringify({ action }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
};

function useUpdater() {
  const [snapshot, setSnapshot] = useState<{
    view: typeof R3UpdateView.Type | null;
    observedAt: number;
  }>();
  const view = snapshot?.view;
  const [pendingAt, setPendingAt] = useState<number | null>(null);
  const [failedToLaunch, setFailedToLaunch] = useState(false);
  const pending =
    pendingAt !== null &&
    (snapshot?.observedAt ?? pendingAt) - pendingAt < 10_000 &&
    (!view?.status?.startedAt || Date.parse(view.status.startedAt) < pendingAt);
  const busy = pending || isR3UpdateBusy(view?.status);
  const interval = busy ? 1_500 : 10_000;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll the local updater's durable status while the R3 banner is mounted.
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const status = await read(controller.signal);
        if (!controller.signal.aborted) setSnapshot({ view: status, observedAt: Date.now() });
      } catch {
        // The server is unreachable during the swap. Keep the last reported phase.
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, interval);
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [interval]);

  const start = async (command: "install" | "rollback") => {
    setFailedToLaunch(false);
    setPendingAt(Date.now());
    try {
      await action(command);
    } catch {
      setPendingAt(null);
      setFailedToLaunch(true);
    }
  };
  return { view, busy, failedToLaunch, start };
}

export function R3DesktopUpdateBanner() {
  const gt = useGT();
  const { view, busy, failedToLaunch, start } = useUpdater();
  if (!view?.configured) return null;
  const { release, status } = view;
  const phase = status?.phase;
  const failed = phase === "failed" || phase === "conflicts";
  if (!release && !busy && !failed && !status?.rolledBack) return null;

  const title = failedToLaunch
    ? gt`Could not start the SinaBot updater`
    : phase === "waiting-for-idle"
      ? gt`Waiting for SinaBot to become idle`
      : phase === "restoring"
        ? gt`Restoring SinaBot`
        : phase === "backing-up"
          ? gt`Backing up SinaBot`
          : phase === "verifying"
            ? gt`Verifying SinaBot`
            : phase === "swapping" || phase === "quitting"
              ? gt`Installing SinaBot update`
              : busy && status?.dryRun
                ? gt`Preparing SinaBot update`
                : busy
                  ? gt`Updating SinaBot`
                  : status?.rolledBack
                    ? gt`Previous SinaBot version restored`
                    : failed
                      ? gt`SinaBot update failed`
                      : gt`SinaBot update available`;
  const detail =
    release &&
    gt`${{ release: release.name }} · ${plural(
      { count: release.changes },
      {
        one: part`${n} change`,
        other: part`${n} changes`,
      },
    )}`;

  return (
    <SidebarMenu>
      <SidebarMenuItem className="flex min-w-0 items-center">
        <Popover>
          <PopoverTrigger
            render={
              <SidebarMenuButton
                className="min-w-0 grow"
                aria-label={detail ? `${title} · ${detail}` : title}
              />
            }
          >
            <ArrowUpCircleIcon aria-hidden />
            <span className="truncate" aria-live="polite">
              {title}
              {detail ? ` · ${detail}` : ""}
            </span>
            <ChevronRightIcon aria-hidden className="ml-auto" />
          </PopoverTrigger>
          <PopoverContent side="right" align="end" className="w-80">
            {release ? (
              <SidebarUpdateReleaseNotes
                shell={window.desktopBridge}
                state={{
                  enabled: true,
                  status: "available",
                  channel: "nightly",
                  currentVersion: release.tag.slice(1),
                  hostArch: "other",
                  appArch: "other",
                  runningUnderArm64Translation: false,
                  availableVersion: release.tag.slice(1),
                  downloadedVersion: null,
                  omittedReleaseCount: 0,
                  downloadPercent: null,
                  checkedAt: null,
                  message: null,
                  errorContext: null,
                  canRetry: false,
                  releaseNotes: [
                    {
                      version: release.tag.slice(1),
                      items: release.highlights,
                      totalItems: release.changes,
                    },
                  ],
                }}
              />
            ) : (
              <p className="text-sm font-medium">{title}</p>
            )}
            {status?.error ? (
              <p
                role="status"
                className="max-h-24 overflow-auto break-words text-xs text-destructive"
              >
                {status.error}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {(failed || status?.rolledBack) && status?.backupPath && !busy ? (
                <Button size="sm" variant="outline" onClick={() => void start("rollback")}>
                  {gt`Restore previous version`}
                </Button>
              ) : null}
            </div>
          </PopoverContent>
        </Popover>
        {release && !busy ? (
          <Button variant="ghost" size="xs" onClick={() => void start("install")}>
            {gt`Install`}
          </Button>
        ) : null}
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function R3UpdateBanner() {
  return IS_R3_CODE ? <R3DesktopUpdateBanner /> : null;
}
