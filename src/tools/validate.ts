import { SlackClient } from "../slack/client";
import { TeamsClient } from "../teams/client";
import { logger } from "../utils/logger";

export interface ValidateOptions {
  slackToken: string;
  teamsTenantId: string;
  teamsClientId: string;
  teamsClientSecret: string;
  mode: string;
  teamsTeamId?: string;
}

interface CheckResult {
  label: string;
  passed: boolean;
  detail: string;
}

export async function validate(options: ValidateOptions): Promise<void> {
  const results: CheckResult[] = [];

  // Slack checks
  console.log("\nSlack:");
  const slackClient = new SlackClient({ token: options.slackToken });

  try {
    const team = await slackClient.testAuth();
    results.push({ label: "Token valid", passed: true, detail: `workspace: ${team}` });
    console.log(`  \u2713 Token valid (workspace: ${team})`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ label: "Token valid", passed: false, detail: msg });
    console.log(`  \u2717 Token invalid: ${msg}`);
  }

  // Verify DM access
  try {
    const result = await slackClient.web.conversations.list({
      types: "im,mpim",
      limit: 1,
    });
    const count = result.channels?.length ?? 0;
    results.push({
      label: "DM access",
      passed: true,
      detail: `Can list DM conversations (found ${count}+)`,
    });
    console.log(`  \u2713 Can list DM conversations`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ label: "DM access", passed: false, detail: msg });
    console.log(`  \u2717 Cannot list DMs: ${msg}`);
    console.log(`    Ensure bot has: im:history, mpim:history, channels:read scopes`);
  }

  // Teams checks
  console.log("\nTeams:");
  const teamsClient = new TeamsClient({
    tenantId: options.teamsTenantId,
    clientId: options.teamsClientId,
    clientSecret: options.teamsClientSecret,
  });

  try {
    await teamsClient.testConnection();
    results.push({ label: "Azure AD credentials valid", passed: true, detail: "" });
    console.log(`  \u2713 Azure AD credentials valid`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ label: "Azure AD credentials valid", passed: false, detail: msg });
    console.log(`  \u2717 Azure AD credentials invalid: ${msg}`);
  }

  // Check Chat.Create permission (needed for chat mode)
  if (options.mode === "chat" || options.mode === "auto") {
    try {
      // Try to list chats as a proxy for permission check
      await teamsClient.graph.api("/chats").top(1).get();
      results.push({ label: "Chat API access", passed: true, detail: "" });
      console.log(`  \u2713 Chat API accessible`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ label: "Chat API access", passed: false, detail: msg });
      console.log(`  \u2717 Chat API not accessible: ${msg}`);
      console.log(`    Ensure app has: Chat.Create, Chat.ReadWrite.All, Teamwork.Migrate.All permissions`);
    }
  }

  // Check Team access (needed for channel mode)
  if ((options.mode === "channel" || options.mode === "auto") && options.teamsTeamId) {
    try {
      const team = await teamsClient.graph.api(`/teams/${options.teamsTeamId}`).get();
      results.push({ label: "Team accessible", passed: true, detail: team.displayName });
      console.log(`  \u2713 Team accessible: ${team.displayName}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ label: "Team accessible", passed: false, detail: msg });
      console.log(`  \u2717 Team not accessible: ${msg}`);
    }
  }

  // Summary
  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;

  console.log("");
  if (failed === 0) {
    console.log(`All ${passed} checks passed. Ready to migrate.`);
  } else {
    console.log(`${passed} passed, ${failed} failed. Fix the issues above before migrating.`);
    process.exitCode = 1;
  }
}
