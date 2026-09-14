import { useGetStatus, useGetPostsSummary, usePollNow, getGetStatusQueryKey, getGetPostsSummaryQueryKey, getListPostsQueryKey } from "@workspace/api-client-react";
import { formatDistance } from "@/lib/format";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Activity, RefreshCw, AlertTriangle, CheckCircle2 } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { useState } from "react";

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
  const activityAccessMissing = status.activityReadPermission === "missing";
  // Ignore only the obsolete club-feed error; keep other persisted failures
  // visible across restarts, including Slack and authorization failures.
  const retiredFeedError = !!status.lastPollError &&
    /club/i.test(status.lastPollError) && /404|not found/i.test(status.lastPollError);
  const lastError = status.activityReadError ||
    (retiredFeedError ? null : status.lastPollError);
  const needsActivityAccess = activityAccessMissing || !!lastError;
  const isActive = isConfigured && !needsActivityAccess;

  return (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
          <CardTitle className="text-sm font-medium text-muted-foreground">System Status</CardTitle>
          {isActive ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-amber-500" />
          )}
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-bold tracking-tight" data-testid="status-system">
            {isActive ? "Active" : "Action Needed"}
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            {!status.stravaConnected && "Individual Strava authorization required. "}
            {!status.slackConnected && "Missing Slack auth. "}
            {activityAccessMissing && "Missing Strava activity access for one or more authorized runners. "}
            {!activityAccessMissing && status.activityReadError && "Could not verify runner activity access. "}
            {(status.stravaConnected && status.slackConnected && !status.configured) && "Configuration required."}
            {isConfigured && !needsActivityAccess && (
              status.lastPollAt 
                ? `Last checked ${formatDistanceToNow(new Date(status.lastPollAt), { addSuffix: true })}`
                : "Awaiting first poll..."
            )}
          </p>
          {lastError && (
            <div
              className="mt-2 text-xs text-destructive bg-destructive/10 p-2 rounded-md border border-destructive/20"
              data-testid="status-activity-access-error"
            >
              {lastError}
              {activityAccessMissing && (
                <span className="block mt-1 text-destructive/80">
                  Ask the affected runner to re-authorize with Strava activity access.
                </span>
              )}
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
