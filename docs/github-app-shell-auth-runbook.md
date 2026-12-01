# GitHub App shell authentication for VKE bots

## Credential boundary

The GitHub App private key belongs only to the Orca Cloud connector service. Bot homes, bot shells, `orcad`, arguments, repository files, and logs never receive it. The existing `orca-bots` installation state remains the authorization source: the connector returns the installations visible to the signed-in Orca account, and the host refuses a repository unless the calling bot has GitHub enabled and the repository is inside one of that bot's remaining installations.

The host exposes `bots.github.shellToken` to the bot's own runtime. The request comes from the bot's host-injected `ORCA_BOT_TOOLS_TOKEN` plus session identity, never from a caller-supplied bot id or installation id. The host returns an opaque connector request for exactly one `owner/repository`; Orca Cloud validates its own account/machine connection, selects an authorized installation, signs the GitHub App JWT in service memory, and calls GitHub's installation-token endpoint with a repository allowlist. The token is returned only to that authenticated host.

The CLI command `orca bot github shell-run --repository <owner/repo> --command <command>` asks for that token, verifies its expiry and repository, and starts exactly one child process. `GH_TOKEN` is set in the child environment. Git receives a non-secret temporary askpass helper that reads the inherited variable. The helper directory is removed when the child exits. The token is not placed in argv, written to a credential file, retained in memory after the command, or reported by normal course. Errors pass through the shared redactor.

## Cloud implementation contract

`POST /v1/connector/github/shell-tokens` with `{v:1, repository: "owner/repo"}` must:

1. Authenticate the existing machine/user connector credential. Do not create a second browser sign-in or accept a PAT.
2. Resolve an installation for that user/machine that includes the exact repository and has not been removed for the calling bot. Refuse an installation that is unavailable, suspended, revoked, or not repository-scoped.
3. Mint a GitHub App JWT with App ID `5570688` using the existing `orca-bots` private key from the connector service's secret manager. Keep the key in service memory only.
4. Exchange the JWT for an installation token restricted to the requested repository using `POST /app/installations/{installation_id}/access_tokens` with `repositories: [repository-name]`. Do not return the App JWT.
5. Return `{token, expiresAt, repository}`. Never log or include the token in error text, and fail closed on missing key, wrong App, expired JWT, unavailable installation, or GitHub refusal.

The source change in this PR supplies the machine contract and host/CLI consumers. The connector service implementation is requested as the matching deployment-side review surface below and is not present in this repository checkout.

## VKE deployment/runbook diff

Apply this only in the separate cloud-connector deployment change after Tier 0 approval:

```diff
# Cloud connector service only; do not mount on VKE bot hosts or in bot homes
+ GITHUB_APP_ID=5570688
+ GITHUB_APP_INSTALLATION_ID=184871819
+ GITHUB_APP_PRIVATE_KEY=<existing secret-manager reference>
+ GITHUB_APP_TOKEN_ALLOWED_REPOSITORIES=mithril-lang/mithril-fund,mithril-lang/orca

# VKE orca-0: no GitHub App private key and no GitHub Secret
+ ORCA_CONNECTOR_GITHUB_SHELL_TOKEN_VERSION=1
```

The private-key reference must resolve to the existing App key in the connector service's workload identity or secret manager. Do not create a new Secret or copy a key into VKE. The installation ID remains a runtime discovery/check input: every mint must still verify the installation and repository scope through the authenticated connector identity. The repository allowlist is defense in depth and must include only the deployment's intended repositories.

Rollback removes `ORCA_CONNECTOR_GITHUB_SHELL_TOKEN_VERSION=1` from the connector workload and stops routing bot shell-token requests. Revoke issued installation tokens through GitHub or let them expire; the App key and installation remain unchanged. The VKE bots fall back to signed-out `gh` behavior. No token or private key is persisted, so no credential-file cleanup is required.

## Remaining acceptance

After owner approval for the live connector deployment, the Tier 0 acceptance is:

1. From a GitHub-connected VKE bot with its GitHub connector enabled, run `orca bot github shell-run --repository mithril-lang/mithril-fund --command "gh pr view 3946 -R mithril-lang/mithril-fund"`.
2. In the same bounded command, perform a private-repository `git fetch`.
3. Inspect process argv, bot-home files, connector logs, shell logs, and Orca logs to prove no App key or installation token appears.
4. Confirm a different repository and a bot with GitHub off both fail closed, and confirm the installation token stops working after expiry.

Live minting, VKE rollout, Secret creation, App permission changes, and `gh` execution against GitHub are UNKNOWN/NOT-RUN in this task.
