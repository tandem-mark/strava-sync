import { Layout } from "@/components/layout";
import { StatusPanel } from "@/components/dashboard/status-panel";
import { RunFeed } from "@/components/dashboard/run-feed";
import { useGetStatus, getGetStatusQueryKey } from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AlertCircle, ArrowRight, Cog, PlugZap } from "lucide-react";
import { Link } from "wouter";

export default function DashboardPage() {
  const { data: status, isLoading } = useGetStatus({
    query: {
      queryKey: getGetStatusQueryKey(),
      refetchInterval: 15000,
      refetchOnWindowFocus: true,
    }
  });

  const needsConnection = status && !status.slackConnected;
  const needsConfig = status && status.slackConnected && !status.configured;

  return (
    <Layout>
      <div className="space-y-8">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Dashboard</h1>
          <p className="text-muted-foreground mt-1">Monitor individually authorized runs and syncing status.</p>
        </div>

        {needsConnection && (
          <Card className="border-amber-500/30 bg-amber-500/5 dark:bg-amber-500/10">
            <CardHeader>
              <div className="flex items-center space-x-2">
                <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-500" />
                <CardTitle className="text-amber-800 dark:text-amber-400">Connection Required</CardTitle>
              </div>
              <CardDescription className="text-amber-700/80 dark:text-amber-400/80">
                Connect Slack in the Replit Integrations panel to choose a posting destination. Individual runners authorize Strava with activity access using the share link in Configuration.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col space-y-2">
                <div className="flex items-center justify-between p-3 bg-background/50 rounded-md border border-amber-500/20">
                  <div className="flex items-center space-x-3">
                    <div className={`w-2 h-2 rounded-full ${status.slackConnected ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                    <span className="font-medium">Slack API</span>
                  </div>
                  {status.slackConnected ? (
                    <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">Connected</span>
                  ) : (
                    <span className="text-xs text-amber-600 dark:text-amber-400 font-medium">Waiting for Auth</span>
                  )}
                </div>
              </div>
              <p className="text-sm mt-4 text-amber-800/80 dark:text-amber-400/80">
                Open the Replit Integrations tool (usually in the side panel or command palette), search for Slack, and complete the connection flow. This page will automatically update once connected.
              </p>
            </CardContent>
          </Card>
        )}

        {needsConfig && (
          <Card className="border-primary/30 bg-primary/5">
            <CardHeader>
              <div className="flex items-center space-x-2">
                <PlugZap className="h-5 w-5 text-primary" />
                <CardTitle className="text-primary">Ready to Configure</CardTitle>
              </div>
              <CardDescription>
                Slack is connected. Choose where to post runs and share the authorization link with each runner.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Link href="/settings" className="inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 bg-primary text-primary-foreground shadow hover:bg-primary/90 h-9 px-4 py-2">
                <Cog className="w-4 h-4 mr-2" /> Configure Bot <ArrowRight className="w-4 h-4 ml-2" />
              </Link>
            </CardContent>
          </Card>
        )}

        <StatusPanel />

        <div className="mt-12">
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-xl font-semibold tracking-tight">Recent Activity</h2>
          </div>
          <RunFeed />
        </div>
      </div>
    </Layout>
  );
}
