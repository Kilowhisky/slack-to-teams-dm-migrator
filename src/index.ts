#!/usr/bin/env node

import "dotenv/config";
import { Command } from "commander";
import { runMigration } from "./migrator";
import { generateUserMap } from "./tools/generate-user-map";
import { validate } from "./tools/validate";
import { listConversations } from "./tools/list-conversations";
import { showStatus } from "./tools/status";
import { setLogLevel } from "./utils/logger";

const program = new Command();

program
  .name("slack-to-teams-dm")
  .description("Migrate direct messages from Slack to Microsoft Teams")
  .version("1.0.0");

// Default command: migrate
program
  .command("migrate", { isDefault: true })
  .description("Run the DM migration")
  .requiredOption(
    "--slack-token <token>",
    "Slack Bot token (xoxb-...) [env: SLACK_TOKEN]",
    process.env.SLACK_TOKEN
  )
  .requiredOption(
    "--teams-tenant-id <id>",
    "Azure AD tenant ID [env: TEAMS_TENANT_ID]",
    process.env.TEAMS_TENANT_ID
  )
  .requiredOption(
    "--teams-client-id <id>",
    "Azure AD app client ID [env: TEAMS_CLIENT_ID]",
    process.env.TEAMS_CLIENT_ID
  )
  .requiredOption(
    "--teams-client-secret <secret>",
    "Azure AD app client secret [env: TEAMS_CLIENT_SECRET]",
    process.env.TEAMS_CLIENT_SECRET
  )
  .option(
    "--mode <mode>",
    "Destination mode: chat (native Teams chats), channel (archive channels), auto (hybrid)",
    "auto"
  )
  .option(
    "--teams-team-id <id>",
    "Teams team GUID for channel mode [env: TEAMS_TEAM_ID]",
    process.env.TEAMS_TEAM_ID
  )
  .option(
    "--conversation-ids <ids>",
    "Comma-separated Slack conversation IDs to migrate"
  )
  .option(
    "--conversation-types <types>",
    "Types to migrate: im, mpim, or both",
    "both"
  )
  .option(
    "--skip-bot-dms",
    "Skip 1:1 DMs where the other participant is a bot",
    false
  )
  .option(
    "--oldest <date>",
    "Earliest message date (ISO 8601 or Unix timestamp)"
  )
  .option(
    "--latest <date>",
    "Latest message date (ISO 8601 or Unix timestamp)"
  )
  .option(
    "--state-file <path>",
    "Path to migration state file",
    "./dm-migration-state.json"
  )
  .option(
    "--user-map-file <path>",
    "Path to JSON file mapping Slack user IDs to Azure AD user IDs"
  )
  .option("--dry-run", "Fetch and transform messages without posting to Teams", false)
  .option("--concurrency <n>", "Number of concurrent Teams API requests (1-5)", "1")
  .option("--verbose", "Enable debug logging", false)
  .action(async (opts) => {
    if (opts.verbose) {
      setLogLevel("debug");
    }

    try {
      await runMigration({
        slackToken: opts.slackToken,
        teamsTenantId: opts.teamsTenantId,
        teamsClientId: opts.teamsClientId,
        teamsClientSecret: opts.teamsClientSecret,
        mode: opts.mode,
        teamsTeamId: opts.teamsTeamId,
        conversationIds: opts.conversationIds
          ? opts.conversationIds.split(",").map((s: string) => s.trim())
          : undefined,
        conversationTypes: opts.conversationTypes,
        skipBotDms: opts.skipBotDms,
        oldest: opts.oldest,
        latest: opts.latest,
        stateFile: opts.stateFile,
        userMapFile: opts.userMapFile,
        dryRun: opts.dryRun,
        concurrency: parseInt(opts.concurrency, 10),
      });
    } catch (err) {
      console.error(
        "\nMigration failed:",
        err instanceof Error ? err.message : err
      );
      process.exit(1);
    }
  });

// Subcommand: list-conversations
program
  .command("list-conversations")
  .description("List Slack DM conversations with participant names")
  .requiredOption(
    "--slack-token <token>",
    "Slack Bot token (xoxb-...) [env: SLACK_TOKEN]",
    process.env.SLACK_TOKEN
  )
  .option(
    "--types <types>",
    "Types to list: im, mpim, or both",
    "both"
  )
  .option(
    "--skip-bot-dms",
    "Exclude bot DMs from listing",
    false
  )
  .option("--json", "Output as JSON", false)
  .option("--verbose", "Enable debug logging", false)
  .action(async (opts) => {
    if (opts.verbose) setLogLevel("debug");
    try {
      await listConversations({
        slackToken: opts.slackToken,
        types: opts.types,
        skipBotDms: opts.skipBotDms,
        json: opts.json,
      });
    } catch (err) {
      console.error("\nFailed:", err instanceof Error ? err.message : err);
      process.exit(1);
    }
  });

// Subcommand: generate-user-map
program
  .command("generate-user-map")
  .description(
    "Generate a user mapping file by matching Slack users to Azure AD accounts via email address"
  )
  .requiredOption(
    "--slack-token <token>",
    "Slack Bot token (xoxb-...) [env: SLACK_TOKEN]",
    process.env.SLACK_TOKEN
  )
  .requiredOption(
    "--teams-tenant-id <id>",
    "Azure AD tenant ID [env: TEAMS_TENANT_ID]",
    process.env.TEAMS_TENANT_ID
  )
  .requiredOption(
    "--teams-client-id <id>",
    "Azure AD app client ID [env: TEAMS_CLIENT_ID]",
    process.env.TEAMS_CLIENT_ID
  )
  .requiredOption(
    "--teams-client-secret <secret>",
    "Azure AD app client secret [env: TEAMS_CLIENT_SECRET]",
    process.env.TEAMS_CLIENT_SECRET
  )
  .option(
    "-o, --output <path>",
    "Output file path for the user mapping JSON",
    "./user-map.json"
  )
  .option("--verbose", "Enable debug logging", false)
  .action(async (opts) => {
    if (opts.verbose) {
      setLogLevel("debug");
    }

    try {
      await generateUserMap({
        slackToken: opts.slackToken,
        teamsTenantId: opts.teamsTenantId,
        teamsClientId: opts.teamsClientId,
        teamsClientSecret: opts.teamsClientSecret,
        outputFile: opts.output,
        verbose: opts.verbose,
      });
    } catch (err) {
      console.error(
        "\nUser map generation failed:",
        err instanceof Error ? err.message : err
      );
      process.exit(1);
    }
  });

// Subcommand: validate
program
  .command("validate")
  .description("Preflight check: test credentials and verify access for DM migration")
  .requiredOption(
    "--slack-token <token>",
    "Slack Bot token (xoxb-...) [env: SLACK_TOKEN]",
    process.env.SLACK_TOKEN
  )
  .requiredOption(
    "--teams-tenant-id <id>",
    "Azure AD tenant ID [env: TEAMS_TENANT_ID]",
    process.env.TEAMS_TENANT_ID
  )
  .requiredOption(
    "--teams-client-id <id>",
    "Azure AD app client ID [env: TEAMS_CLIENT_ID]",
    process.env.TEAMS_CLIENT_ID
  )
  .requiredOption(
    "--teams-client-secret <secret>",
    "Azure AD app client secret [env: TEAMS_CLIENT_SECRET]",
    process.env.TEAMS_CLIENT_SECRET
  )
  .option(
    "--mode <mode>",
    "Destination mode to validate for: chat, channel, or auto",
    "auto"
  )
  .option(
    "--teams-team-id <id>",
    "Teams team GUID (for channel mode validation) [env: TEAMS_TEAM_ID]",
    process.env.TEAMS_TEAM_ID
  )
  .option("--verbose", "Enable debug logging", false)
  .action(async (opts) => {
    if (opts.verbose) setLogLevel("debug");
    try {
      await validate({
        slackToken: opts.slackToken,
        teamsTenantId: opts.teamsTenantId,
        teamsClientId: opts.teamsClientId,
        teamsClientSecret: opts.teamsClientSecret,
        mode: opts.mode,
        teamsTeamId: opts.teamsTeamId,
      });
    } catch (err) {
      console.error("\nValidation failed:", err instanceof Error ? err.message : err);
      process.exit(1);
    }
  });

// Subcommand: status
program
  .command("status")
  .description("Show DM migration progress from the state file")
  .option(
    "--state-file <path>",
    "Path to migration state file",
    "./dm-migration-state.json"
  )
  .option("--json", "Output as JSON", false)
  .action(async (opts) => {
    try {
      await showStatus({ stateFile: opts.stateFile, json: opts.json });
    } catch (err) {
      console.error("\nFailed:", err instanceof Error ? err.message : err);
      process.exit(1);
    }
  });

program.parse();
