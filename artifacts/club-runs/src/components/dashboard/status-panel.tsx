import { useGetStatus, useGetPostsSummary, usePollNow, getGetStatusQueryKey, getGetPostsSummaryQueryKey, getListPostsQueryKey } from "@workspace/api-client-react";
import { formatDistance } from "@/lib/format";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Activity, RefreshCw, AlertTriangle, CheckCircle2, Clock3, PauseCircle } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { useState } from "react";

type RunSyncState =
  | "running"
  | "paused"
  | "awaiting"
  | "unavailable"
  | "failed"
  | "overdue";

const NO_INDIVIDUAL_AUTHORIZATION_ERROR =
  "Individual Strava authorization is required before syncing activities.";

/**
 * These failures describe one runner's Strava authorization, not the sync
 * process itself. The runner status UI owns those details, so they should
 * never turn the overall Run Sync card into a failure.
 */
function isRunnerAuthorizationError(error: string): boolean {
  return (
    /activity:read/i.test(error) ||
    /individual(?:ly)?\s+(?:authorized|strava\s+authorization)/i.test(error) ||
    /authorized\s+strava\s+(?:accounts?|activity|athletes?|runners?)/i.test(error) ||
    /re-authori[sz]e/i.test(error)
  );
}

function isNoUsableRunnerFeedError(error: string): boolean {
  return error.trim() === NO_INDIVIDUAL_AUTHORIZATION_ERROR;
}

export function StatusPanel() {
  const queryClient = useQueryClient();
  const [isPolling, setIsPolling] = useState(false);
  const [lookbackDays, setLookbackDays] = useState("14");

  const { data: status } = useGetStatus({
    query: {
      queryKey: getGetStatusQueryKey(),
      refetchInterval: 15000,
    }
  });

  const { data: summary } = useGetPostsSummary({
    query: {
      queryKey: getGetPostsSummaryQueryKey(),
    }
  });

  const pollNow = usePollNow();

  const handlePoll = () => {
    setIsPolling(true);
    pollNow.mutate({ data: { lookbackDays: Number(lookbackDays) } }, {
      onSuccess: (result) => {
        toast.success(`Poll complete`, {
          description: `Checked ${result.checked} activities, posted ${result.posted} new runs.`
        });
        queryClient.invalidateQueries({ queryKey: getGetStatusQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetPostsSummaryQueryKey() });
        queryClient.invalidateQueries({ queryKey: getListPostsQueryKey() });
      },
      onError: (err) => {
        toast.error("Failed to poll", {
          description: err?.data?.error || "Unknown error occurred"
        });
      },
      onSettled: () => {
        setIsPolling(false);
      }
    });
  };

  if (!status) return null;

  const isConfigured = status.stravaConnected && status.slackConnected && status.configured;
  // The retired club feed can leave an old 404 in persisted configuration.
  // It is not a current sync failure, and individual runner authorization
  // errors are intentionally owned by the runner status panel.
  const retiredFeedError = !!status.lastPollError &&
    /club/i.test(status.lastPollError) && /404|not found/i.test(status.lastPollError);
  // This is different from a partial runner warning: it means the poller
  // could not find a single usable Strava feed to check.
  const unavailableError =
    [status.lastPollError, status.activityReadError].find(
      (error): error is string => !!error && isNoUsableRunnerFeedError(error),
    ) ?? null;
  const syncError =
    status.lastPollError &&
    !retiredFeedError &&
    !unavailableError &&
    !isRunnerAuthorizationError(status.lastPollError)
      ? status.lastPollError
      : null;
  const lastPollMs = status.lastPollAt ? Date.parse(status.lastPollAt) : Number.NaN;
  const hasLastPoll = Number.isFinite(lastPollMs);
  const pollIntervalMs = status.pollIntervalMinutes * 60_000;
  // The poller schedules its next check after the current check completes.
  // Allow a small grace period so a healthy sync does not briefly flap to
  // overdue while a scheduled timer is being set up.
  const overdueToleranceMs = Math.max(2 * 60_000, pollIntervalMs * 0.5);
  const isOverdue =
    status.pollingEnabled &&
    hasLastPoll &&
    Date.now() - lastPollMs > pollIntervalMs + overdueToleranceMs;

  let syncState: RunSyncState;
  if (!status.pollingEnabled) {
    syncState = "paused";
  } else if (unavailableError) {
    syncState = "unavailable";
  } else if (syncError) {
    syncState = "failed";
  } else if (!hasLastPoll) {
    syncState = "awaiting";
  } else if (isOverdue) {
    syncState = "overdue";
  } else {
    syncState = "running";
  }

  const lastPollDescription = hasLastPoll
    ? `Last checked ${formatDistanceToNow(new Date(lastPollMs), { addSuffix: true })}`
    : "No sync check has completed yet.";
  const stateDetails: Record<
    RunSyncState,
    {
      label: string;
      description: string;
      icon: typeof CheckCircle2;
      iconClassName: string;
    }
  > = {
    running: {
      label: "Running",
      description: lastPollDescription,
      icon: CheckCircle2,
      iconClassName: "text-emerald-500",
    },
    paused: {
      label: "Paused",
      description: "Automatic syncing is disabled.",
      icon: PauseCircle,
      iconClassName: "text-muted-foreground",
    },
    awaiting: {
      label: "Awaiting first check",
      description: "The first automatic sync check has not run yet.",
      icon: Clock3,
      iconClassName: "text-amber-500",
    },
    unavailable: {
      label: "Sync unavailable",
      description: "No usable Strava runner feeds are available.",
      icon: AlertTriangle,
      iconClassName: "text-amber-500",
    },
    failed: {
      label: "Sync failed",
      description: lastPollDescription,
      icon: AlertTriangle,
      iconClassName: "text-destructive",
    },
    overdue: {
      label: "Sync overdue",
      description: lastPollDescription,
      icon: AlertTriangle,
      iconClassName: "text-amber-500",
    },
  };
  const currentState = stateDetails[syncState];
  const StateIcon = currentState.icon;

  return (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
          <CardTitle className="text-sm font-medium text-muted-foreground">Run Sync</CardTitle>
          <StateIcon className={`h-4 w-4 ${currentState.iconClassName}`} />
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-bold tracking-tight" data-testid="status-run-sync">
            {currentState.label}
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            {currentState.description}
          </p>
          {syncState === "unavailable" && unavailableError && (
            <div
              className="mt-2 text-xs text-amber-700 bg-amber-500/10 p-2 rounded-md border border-amber-500/20"
              data-testid="status-sync-unavailable"
            >
              {unavailableError}
            </div>
          )}
          {syncState === "failed" && syncError && (
            <div
              className="mt-2 text-xs text-destructive bg-destructive/10 p-2 rounded-md border border-destructive/20"
              data-testid="status-sync-error"
            >
              {syncError}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
          <CardTitle className="text-sm font-medium text-muted-foreground">Posted Runs</CardTitle>
          <Activity className="h-4 w-4 text-muted-foreground" />
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-bold font-mono tracking-tight">{summary?.totalPosted || 0}</div>
          <p className="text-xs text-muted-foreground mt-1">
            {summary?.postedLast7Days || 0} in the last 7 days
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
          <CardTitle className="text-sm font-medium text-muted-foreground">Total Distance</CardTitle>
          <span className="text-xs font-mono text-muted-foreground tracking-widest">KM</span>
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-bold font-mono tracking-tight">
            {summary ? formatDistance(summary.totalDistanceMeters).replace(' km', '') : '0.00'}
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Logged across {summary?.distinctAthletes || 0} athletes
          </p>
        </CardContent>
      </Card>

      <Card className="flex flex-col justify-center border-dashed bg-muted/30">
        <CardContent className="pt-6">
          <div className="flex flex-col gap-2">
            <Button 
              className="w-full font-semibold" 
              onClick={handlePoll} 
              disabled={!isConfigured || isPolling}
            >
              <RefreshCw className={`mr-2 h-4 w-4 ${isPolling ? 'animate-spin' : ''}`} />
              Force Sync
            </Button>
            <Select value={lookbackDays} onValueChange={setLookbackDays}>
              <SelectTrigger className="w-full" aria-label="Sync lookback">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="2">2 days</SelectItem>
                <SelectItem value="7">1 week</SelectItem>
                <SelectItem value="14">2 weeks</SelectItem>
                <SelectItem value="30">30 days</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <p className="text-center text-xs text-muted-foreground mt-3">
            Manually sync runs from the selected period
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
