# MCP

Every admin action is a tool at `<KAIDO_URL>/mcp`. Sign in with OAuth, or send
an access token (Agents page) as a bearer token. OAuth needs https
outside localhost.

```bash
claude mcp add --transport http kaido https://support.example.org/mcp
```

Each tool takes an optional `organization` slug.

To wire up an app from its own repository, ask your agent to call
`get_integration_instructions`, then `create_app`, `create_api_key` and
`send_test_report`.

## Tools

- **orgs:** `list_organizations`, `create_organization`, `update_organization`, `get_setup_progress`, `list_admins`, `invite_admin`, `revoke_admin_invite`, `remove_admin`, `list_admin_tokens`, `create_admin_token`, `revoke_admin_token`
- **apps:** `list_apps`, `get_app`, `create_app`, `update_app_settings`, `rotate_webhook_secret`, `send_test_webhook`, `list_api_keys`, `create_api_key`, `revoke_api_key`, `get_integration_instructions`
- **intake:** `list_reporters`, `get_reporter`, `block_reporter`, `unblock_reporter`, `clear_reporter_flag`, `get_embeddings_status`, `reembed_all`, `get_intake_stats`, `send_test_report`
- **review:** `list_issues`, `export_issues_csv`, `get_issue`, `list_review_queue`, `approve_review`, `set_verdict`, `close_issue`, `reopen_issue`, `set_issue_app`, `add_note`, `reply_to_watchers`, `run_reviewer`, `review_issue`, `get_rules`, `update_org_rules`, `update_app_rules`, `set_always_review_fixes`, `get_review_schedule`, `update_review_schedule`, `list_review_runs`, `get_overview`
- **forge:** `list_forge_connections`, `connect_forge`, `disconnect_forge`, `list_repositories`, `list_available_repositories`, `add_repository`, `link_repository`, `unlink_repository`, `remove_repository`, `check_repository_access`, `set_forge_sync`, `sync_forge_now`, `push_issue_to_forge`
- **fix:** `get_fix_setup`, `update_fix_setup`, `list_fix_runs`, `get_fix_run`, `stop_fix_run`, `retry_fix_run`, `get_fixer_status`, `start_fixer_login`, `finish_fixer_login`
- **branding:** `get_branding`, `update_branding`, `upload_logo`, `remove_logo`, `reset_branding`

Repositories belong to the organization: `add_repository` adds one, and
`link_repository` or `unlink_repository` say which apps use it. `set_forge_sync`
and `update_fix_setup` act on the repository, for all of its apps. When several
apps use it, the AI issue reviewer picks the app of each new issue;
`set_issue_app` chooses it where the reviewer was unsure or wrong.
