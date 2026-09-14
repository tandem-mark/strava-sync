import { useListPosts, getListPostsQueryKey } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { formatDistance, formatPace, formatDuration, formatElevation } from "@/lib/format";
import { Activity, Clock, Mountain, ArrowUpRight } from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

export function RunFeed() {
  const { data: posts, isLoading } = useListPosts(
    { limit: 20 },
    { query: { queryKey: getListPostsQueryKey({ limit: 20 }) } }
  );

  if (isLoading) {
    return (
      <div className="space-y-4">
        {[...Array(3)].map((_, i) => (
          <Card key={i} className="animate-pulse">
            <CardContent className="p-6 h-24 bg-muted/20" />
          </Card>
        ))}
      </div>
    );
  }

  if (!posts || posts.length === 0) {
    return (
      <Card className="bg-muted/30 border-dashed">
        <CardContent className="flex flex-col items-center justify-center p-12 text-center text-muted-foreground">
          <Activity className="h-12 w-12 mb-4 text-muted" />
          <p className="text-lg font-medium text-foreground">No runs synced yet</p>
          <p className="text-sm mt-1">When an individually authorized runner uploads a run, it will appear here.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {posts.map((run, index) => (
        <Card 
          key={run.id} 
          className="group overflow-hidden transition-all hover:shadow-md animate-in fade-in slide-in-from-bottom-4"
          style={{ animationDelay: `${index * 50}ms`, animationFillMode: 'both' }}
        >
          <CardContent className="p-0">
            <div className="flex flex-col md:flex-row md:items-center">
              {/* Activity Type Indicator Bar */}
              <div className="h-1 md:h-auto md:w-1 bg-primary self-stretch shrink-0" />
              
              <div className="flex-1 p-5 md:p-6">
                <div className="flex justify-between items-start mb-2">
                  <div>
                    <h3 className="font-bold text-lg leading-tight group-hover:text-primary transition-colors">
                      {run.activityName}
                    </h3>
                    <p className="text-sm text-muted-foreground mt-0.5">
                      {run.athleteName} • {run.startDate
                        ? format(new Date(run.startDate), "EEE, MMM d 'at' HH:mm")
                        : `${formatDistanceToNow(new Date(run.postedAt), { addSuffix: true })}`}
                    </p>
                  </div>
                  <div className="hidden md:flex items-center px-2 py-1 bg-muted rounded text-xs font-medium text-muted-foreground">
                    via {run.source}
                  </div>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-6">
                  <div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wider mb-1">Distance</div>
                    <div className="font-mono text-xl font-semibold tracking-tight text-foreground">
                      {formatDistance(run.distanceMeters)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wider mb-1 flex items-center">
                      <Clock className="w-3 h-3 mr-1" /> Pace
                    </div>
                    <div className="font-mono text-xl font-semibold tracking-tight text-foreground">
                      {formatPace(run.movingTimeSeconds, run.distanceMeters)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wider mb-1">Time</div>
                    <div className="font-mono text-xl font-semibold tracking-tight text-foreground">
                      {formatDuration(run.movingTimeSeconds)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wider mb-1 flex items-center">
                      <Mountain className="w-3 h-3 mr-1" /> Elevation
                    </div>
                    <div className="font-mono text-xl font-semibold tracking-tight text-foreground">
                      {formatElevation(run.elevationGainMeters)}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
