# slack-to-teams-dm-migrator

Migrate direct messages (1:1 and group DMs) from Slack to Microsoft Teams with full timestamp and user attribution fidelity.

## Features

- **Three destination modes**: native Teams chats, archive channels, or automatic hybrid routing
- **Timestamp preservation**: messages appear with their original Slack timestamps
- **User attribution**: messages are attributed to the correct user via Azure AD mapping
- **Bot attribution fallback**: unmapped users' messages are posted by the app with `[Display Name]` prepended
- **File migration**: downloads files from Slack and uploads to Teams/SharePoint
- **Resumable**: state file tracks progress per-conversation for safe restart
- **Rate limiting**: built-in Bottleneck-based rate limiting for both Slack and Teams APIs

## Prerequisites

### Slack Bot Token

Create a Slack app with a Bot Token (`xoxb-...`) that has these scopes:

- `im:history`, `im:read` — read 1:1 DMs
- `mpim:history`, `mpim:read` — read group DMs
- `users:read`, `users:read.email` — resolve user info
- `files:read` — download shared files

### Azure AD App Registration

Register an app in Azure AD with these **application** permissions:

- `Chat.ReadWrite.All` — create and post to chats (Mode A)
- `Teamwork.Migrate.All` — use migration mode APIs for timestamp backdating
- `User.Read.All` — look up users by email for the user map
- `Team.ReadBasic.All`, `Channel.Create`, `ChannelMessage.ReadWrite.All` — archive channels (Mode B)

Grant admin consent for these permissions in the Azure portal.

## Installation

```bash
npm install -g slack-to-teams-dm-migrator
```

Or run from source:

```bash
git clone https://github.com/your-org/slack-to-teams-dm-migrator.git
cd slack-to-teams-dm-migrator
npm install
npm run build
```

## Quick Start

### 1. Generate a user map

Match Slack users to Azure AD accounts by email:

```bash
slack-to-teams-dm generate-user-map \
  --slack-token $SLACK_TOKEN \
  --teams-tenant-id $TEAMS_TENANT_ID \
  --teams-client-id $TEAMS_CLIENT_ID \
  --teams-client-secret $TEAMS_CLIENT_SECRET \
  -o user-map.json
```

### 2. Validate credentials

```bash
slack-to-teams-dm validate \
  --slack-token $SLACK_TOKEN \
  --teams-tenant-id $TEAMS_TENANT_ID \
  --teams-client-id $TEAMS_CLIENT_ID \
  --teams-client-secret $TEAMS_CLIENT_SECRET
```

### 3. List conversations

```bash
slack-to-teams-dm list-conversations \
  --slack-token $SLACK_TOKEN \
  --types both
```

### 4. Run the migration

```bash
slack-to-teams-dm migrate \
  --slack-token $SLACK_TOKEN \
  --teams-tenant-id $TEAMS_TENANT_ID \
  --teams-client-id $TEAMS_CLIENT_ID \
  --teams-client-secret $TEAMS_CLIENT_SECRET \
  --user-map-file user-map.json \
  --mode auto
```

## Destination Modes

### Chat Mode (`--mode chat`)

Creates native Teams 1:1 or group chats. Messages appear in the Teams "Chat" sidebar with original timestamps and user attribution. Uses the Graph **beta** API for migration mode.

### Channel Mode (`--mode channel`)

Creates private archive channels in a designated Team (requires `--teams-team-id`). One channel per conversation, named like `dm-alice-bob`. Uses the stable v1.0 channel migration API.

### Auto Mode (`--mode auto`, default)

Routes per-conversation: if both sides of a 1:1 DM (or 2+ participants of a group DM) have Azure AD mappings, uses chat mode. Otherwise falls back to channel mode (if `--teams-team-id` is provided).

## CLI Reference

### `migrate` (default command)

| Option | Description | Default |
|---|---|---|
| `--slack-token` | Slack Bot token (required) | `$SLACK_TOKEN` |
| `--teams-tenant-id` | Azure AD tenant ID (required) | `$TEAMS_TENANT_ID` |
| `--teams-client-id` | Azure AD app client ID (required) | `$TEAMS_CLIENT_ID` |
| `--teams-client-secret` | Azure AD app client secret (required) | `$TEAMS_CLIENT_SECRET` |
| `--mode` | `chat`, `channel`, or `auto` | `auto` |
| `--teams-team-id` | Teams team GUID for channel mode | `$TEAMS_TEAM_ID` |
| `--conversation-ids` | Comma-separated Slack conversation IDs | all |
| `--conversation-types` | `im`, `mpim`, or `both` | `both` |
| `--skip-bot-dms` | Skip DMs with bots | `false` |
| `--oldest` | Earliest message date (ISO 8601 or Unix ts) | — |
| `--latest` | Latest message date | — |
| `--user-map-file` | Path to user mapping JSON | — |
| `--state-file` | Path to state file | `./dm-migration-state.json` |
| `--dry-run` | Fetch and transform without posting | `false` |
| `--concurrency` | Concurrent Teams API requests (1-5) | `1` |
| `--verbose` | Enable debug logging | `false` |

### `list-conversations`

List Slack DM conversations with participant names.

### `generate-user-map`

Generate a JSON mapping of Slack user IDs to Azure AD user IDs by matching email addresses.

### `validate`

Preflight check: test Slack and Teams credentials and verify API access.

### `status`

Show migration progress from the state file.

## Environment Variables

All required options can be set via environment variables. Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

## Unmapped Users

When a Slack user cannot be matched to an Azure AD account, their messages are still migrated. The message is posted by the application identity with the user's display name prepended to the body:

> **[Alice Smith]** Hey, here's that document you asked about

This ensures no messages are ever skipped due to missing user mappings.

## Resumability

The migration state file tracks progress per-conversation. If the process is interrupted, simply re-run the same command — completed conversations and messages are skipped automatically.

## License

MIT
