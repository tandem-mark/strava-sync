import { Layout } from "@/components/layout";
import { 
  useGetConfig, 
  useUpdateConfig, 
  useGetStatus, 
  useListSlackChannels, 
  useListStravaClubs,
  getGetConfigQueryKey,
  getGetStatusQueryKey,
  getListSlackChannelsQueryKey,
  getListStravaClubsQueryKey
} from "@workspace/api-client-react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type {
  BotConfig,
  SlackChannel,
  StravaClub,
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
  stravaClubId: z.string().min(1, "Club selection is required").nullable(),
  slackChannelId: z.string().min(1, "Channel selection is required").nullable(),
  runsOnly: z.boolean(),
  pollingEnabled: z.boolean(),
  pollIntervalMinutes: z.coerce.number().min(2).max(60),
});

type ConfigFormValues = z.infer<typeof configSchema>;

export default function SettingsPage() {
  const queryClient = useQueryClient();

  const { data: status } = useGetStatus({
    query: { queryKey: getGetStatusQueryKey() }
  });

  const isConnected = status?.stravaConnected && status?.slackConnected;

  const { data: config, isLoading: isConfigLoading } = useGetConfig({
    query: { 
      queryKey: getGetConfigQueryKey(),
      enabled: isConnected
    }
  });

  const { data: channels, isLoading: isChannelsLoading } = useListSlackChannels({
    query: {
      queryKey: getListSlackChannelsQueryKey(),
      enabled: !!status?.slackConnected
    }
  });

  const { data: clubs, isLoading: isClubsLoading } = useListStravaClubs({
    query: {
      queryKey: getListStravaClubsQueryKey(),
      enabled: !!status?.stravaConnected
    }
  });

  if (!status) return <Layout><div /></Layout>;

  if (!isConnected) {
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
                You must connect both Strava and Slack in the Replit integrations panel before configuring the bot.
              </CardDescription>
            </CardHeader>
          </Card>
        </div>
      </Layout>
    );
  }

  // Mount the form only once config AND both option lists are loaded, so the
  // selects are created with their saved values and matching items in place.
  // (Mounting the Radix Selects before their items exist causes the controlled
  // value to be cleared, losing the saved selection on client-side navigation.)
  if (isConfigLoading || isClubsLoading || isChannelsLoading || !config || !clubs || !channels) {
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

  return <ConfigForm config={config} clubs={clubs} channels={channels} />;
}

function getAuthorizeUrl(): string {
  return `${window.location.origin}/api/strava/authorize`;
}

function ConfigForm({
  config,
  clubs,
  channels,
}: {
  config: BotConfig;
  clubs: StravaClub[];
  channels: SlackChannel[];
}) {
  const queryClient = useQueryClient();
  const updateConfig = useUpdateConfig();

  const form = useForm<ConfigFormValues>({
    resolver: zodResolver(configSchema),
    defaultValues: {
      stravaClubId: config.stravaClubId != null ? String(config.stravaClubId) : null,
      slackChannelId: config.slackChannelId ?? null,
      runsOnly: config.runsOnly,
      pollingEnabled: config.pollingEnabled,
      pollIntervalMinutes: config.pollIntervalMinutes,
    },
  });

  const onSubmit = (data: ConfigFormValues) => {
    // Find names to submit alongside IDs
    const club = clubs.find(c => c.id.toString() === data.stravaClubId);
    const channel = channels.find(c => c.id === data.slackChannelId);

    updateConfig.mutate({
      data: {
        ...data,
        stravaClubName: club?.name || null,
        slackChannelName: channel?.name || null,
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
          <p className="text-muted-foreground mt-1">Link your club to a Slack channel and configure syncing rules.</p>
        </div>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Integrations</CardTitle>
                <CardDescription>Select the source club and destination channel.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                <FormField
                  control={form.control}
                  name="stravaClubId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Strava Club</FormLabel>
                      <Select 
                        onValueChange={field.onChange} 
                        value={field.value ?? ""}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Select a club..." />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {clubs?.map((club) => (
                            <SelectItem key={club.id.toString()} value={club.id.toString()}>
                              {club.name} {club.memberCount ? `(${club.memberCount} members)` : ''}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormDescription>
                        The bot will monitor recent activities from this club's feed.
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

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
                          Periodically check the club feed for new activities.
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

        <Card>
          <CardHeader>
            <CardTitle>Clubmate Authorization</CardTitle>
            <CardDescription>
              Runs from clubmates who authorize the app include a Strava link
              and route map in Slack. Share this link with your club:
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              onClick={() => {
                window.open(getAuthorizeUrl(), "_blank", "noopener,noreferrer");
              }}
            >
              <ExternalLink className="w-4 h-4 mr-2" /> Authorize with Strava
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                void navigator.clipboard.writeText(getAuthorizeUrl());
                toast.success("Link copied to clipboard");
              }}
            >
              <Copy className="w-4 h-4 mr-2" /> Copy link
            </Button>
          </CardContent>
        </Card>
      </div>
    </Layout>
  );
}
