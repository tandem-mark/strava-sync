import { Layout } from "@/components/layout";
import { 
  useGetConfig, 
  useUpdateConfig, 
  useGetStatus, 
  useListSlackChannels, 
  getGetConfigQueryKey,
  getGetStatusQueryKey,
  getListSlackChannelsQueryKey
} from "@workspace/api-client-react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type {
  BotConfig,
  SlackChannel,
} from "@workspace/api-client-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";

import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from "@/components/ui/card";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Save, AlertCircle, Copy, ExternalLink } from "lucide-react";

const configSchema = z.object({
  slackChannelId: z.string().min(1, "Channel selection is required").nullable(),
  runsOnly: z.boolean(),
  pollingEnabled: z.boolean(),
  pollIntervalMinutes: z.coerce.number().min(2).max(60),
});

type ConfigFormValues = z.infer<typeof configSchema>;

export default function SettingsPage() {
  const queryClient = useQueryClient();

  const { data: status } = useGetStatus({
    query: {
      queryKey: getGetStatusQueryKey(),
      refetchInterval: 15000,
      refetchOnWindowFocus: true,
    }
  });

  const isSlackConnected = !!status?.slackConnected;

  const { data: config, isLoading: isConfigLoading } = useGetConfig({
    query: { 
      queryKey: getGetConfigQueryKey(),
      enabled: isSlackConnected
    }
  });

  const { data: channels, isLoading: isChannelsLoading } = useListSlackChannels({
    query: {
      queryKey: getListSlackChannelsQueryKey(),
      enabled: isSlackConnected
    }
  });

  if (!status) return <Layout><div /></Layout>;

  if (!isSlackConnected) {
    return (
      <Layout>
        <div className="space-y-6 max-w-2xl mx-auto">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Configuration</h1>
            <p className="text-muted-foreground mt-1">Manage bot settings.</p>
          </div>
          <Card className="border-amber-500/30">
            <CardHeader>
              <div className="flex items-center space-x-2">
                <AlertCircle className="h-5 w-5 text-amber-500" />
                <CardTitle>Connections Required</CardTitle>
              </div>
              <CardDescription>
                Connect Slack in the Replit Integrations panel to choose a posting destination. Individual runners authorize Strava with activity access using the share link below.
              </CardDescription>
            </CardHeader>
          </Card>
          <AuthorizationCard />
        </div>
      </Layout>
    );
  }

  // Mount the form only once config and the Slack channel list are loaded, so
  // the select is created with its saved value and matching items in place.
  if (isConfigLoading || isChannelsLoading || !config || !channels) {
    return (
      <Layout>
        <div className="space-y-6 max-w-2xl mx-auto">
          <Skeleton className="h-10 w-48" />
          <Card>
            <CardContent className="p-6 space-y-6">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </CardContent>
          </Card>
        </div>
      </Layout>
    );
  }

  return <ConfigForm config={config} channels={channels} />;
}

function getAuthorizeUrl(): string {
  return `${window.location.origin}/api/strava/authorize`;
}

function ConfigForm({
  config,
  channels,
}: {
  config: BotConfig;
  channels: SlackChannel[];
}) {
  const queryClient = useQueryClient();
  const updateConfig = useUpdateConfig();

  const form = useForm<ConfigFormValues>({
    resolver: zodResolver(configSchema),
    defaultValues: {
      slackChannelId: config.slackChannelId ?? null,
      runsOnly: config.runsOnly,
      pollingEnabled: config.pollingEnabled,
      pollIntervalMinutes: config.pollIntervalMinutes,
    },
  });

  const onSubmit = (data: ConfigFormValues) => {
    const channel = channels.find(c => c.id === data.slackChannelId);

    updateConfig.mutate({
      data: {
        // Club fields are intentionally omitted. They remain in the response
        // and in storage for backwards compatibility, while the update
        // contract treats omitted fields as unchanged.
        slackChannelId: data.slackChannelId,
        slackChannelName: channel?.name || null,
        runsOnly: data.runsOnly,
        pollingEnabled: data.pollingEnabled,
        pollIntervalMinutes: data.pollIntervalMinutes,
      }
    }, {
      onSuccess: () => {
        toast.success("Settings saved successfully");
        queryClient.invalidateQueries({ queryKey: getGetConfigQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetStatusQueryKey() });
      },
      onError: (err) => {
        toast.error("Failed to save settings", {
          description: err.data?.error || "An unknown error occurred"
        });
      }
    });
  };

  return (
    <Layout>
      <div className="space-y-6 max-w-2xl mx-auto">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Configuration</h1>
          <p className="text-muted-foreground mt-1">Choose a Slack destination and configure syncing for individually authorized runners.</p>
        </div>

        <Card className="border-primary/30 bg-primary/5">
          <CardHeader>
            <CardTitle>How Strava syncing works now</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            <p>
              Strava removed its club activity feeds on September 1, 2026. Every runner must individually authorize this app with Strava activity access before their runs can sync.
            </p>
            <p>
              The app checks authorized runners' activities and waits 30 minutes after a run finishes before posting, so there is time to update the activity title.
            </p>
          </CardContent>
        </Card>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Integrations</CardTitle>
                <CardDescription>Choose where individually authorized runs should be posted.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                <FormField
                  control={form.control}
                  name="slackChannelId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Slack Channel</FormLabel>
                      <Select 
                        onValueChange={field.onChange} 
                        value={field.value ?? ""}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Select a channel..." />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {channels?.map((channel) => (
                            <SelectItem key={channel.id} value={channel.id}>
                              #{channel.name} {channel.isPrivate ? '(Private)' : ''}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormDescription>
                        Where the bot will post new activities. Ensure the bot is invited to private channels.
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Sync Rules</CardTitle>
                <CardDescription>Configure how and when activities are synced.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                <FormField
                  control={form.control}
                  name="runsOnly"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                      <div className="space-y-0.5">
                        <FormLabel className="text-base">Runs Only</FormLabel>
                        <FormDescription>
                          Ignore cycling, swimming, and other non-run activities.
                        </FormDescription>
                      </div>
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="pollingEnabled"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                      <div className="space-y-0.5">
                        <FormLabel className="text-base">Enable Automatic Sync</FormLabel>
                        <FormDescription>
                          Periodically check individually authorized runners for new activities.
                        </FormDescription>
                      </div>
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                    </FormItem>
                  )}
                />

                {form.watch("pollingEnabled") && (
                  <FormField
                    control={form.control}
                    name="pollIntervalMinutes"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Poll Interval (minutes)</FormLabel>
                        <FormControl>
                          <Input 
                            type="number" 
                            min={2} 
                            max={60} 
                            {...field} 
                            className="w-32 font-mono"
                          />
                        </FormControl>
                        <FormDescription>
                          How frequently the bot should check for new activities (2-60).
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}
              </CardContent>
              <CardFooter className="bg-muted/50 border-t py-4 px-6">
                <Button 
                  type="submit" 
                  disabled={updateConfig.isPending || !form.formState.isDirty}
                  className="w-full sm:w-auto"
                >
                  {updateConfig.isPending ? (
                    "Saving..."
                  ) : (
                    <>
                      <Save className="w-4 h-4 mr-2" /> Save Configuration
                    </>
                  )}
                </Button>
              </CardFooter>
            </Card>
          </form>
        </Form>

        <AuthorizationCard />
      </div>
    </Layout>
  );
}

function AuthorizationCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Clubmate Authorization</CardTitle>
        <CardDescription>
          Every runner must authorize the app with Strava activity access.
          Runs from authorized clubmates include a Strava link and route map
          in Slack. Share this link with your club:
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          data-testid="button-authorize-strava"
          onClick={() => {
            window.open(getAuthorizeUrl(), "_blank", "noopener,noreferrer");
          }}
        >
          <ExternalLink className="w-4 h-4 mr-2" /> Authorize with Strava
        </Button>
        <Button
          type="button"
          variant="outline"
          data-testid="button-copy-authorization-link"
          onClick={() => {
            void navigator.clipboard.writeText(getAuthorizeUrl());
            toast.success("Link copied to clipboard");
          }}
        >
          <Copy className="w-4 h-4 mr-2" /> Copy link
        </Button>
      </CardContent>
    </Card>
  );
}
