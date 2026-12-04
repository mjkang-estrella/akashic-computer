# Operations

Steps and facts that live outside the repository. Variables are catalogued in `.env.example`; the `module:function` names are Convex functions.

## First production deploy

1. `npx convex deploy`, then set the Convex variables with `npx convex env set --prod`.
2. Before pointing the site at the deployment, synchronize sources and run the first audit:

   ```bash
   npx convex run --prod admin:syncSourceConfig '{"secret":"<operator-secret>"}'
   npx convex run --prod admin:runAudit '{"secret":"<operator-secret>"}'
   ```

3. Set `NEXT_PUBLIC_CONVEX_URL` and `CATALOG_REVALIDATE_SECRET` on the site, then redeploy it.

The first audit after adding a source hydrates every repository; that is a one-off baseline, not the daily cost. Repeated large `changed` counts against `discovered` mean unstable Hub SHAs: investigate before raising audit frequency.

## Hugging Face webhooks

- Account-level webhooks only (the Hub has no organization-owned ones), each targeting `https://<deployment>.convex.site/webhooks/huggingface` with the `HF_WEBHOOK_SECRET` value and the `repo`, `repo.content` and `repo.config` events.
- Four webhooks cover the organizations in `convex/sourceConfig.ts`: NVIDIA; Unsloth; language-model creators; specialized (image, video, audio, robotics, world-model) creators.
- Never list an organization in two webhooks. The Hub caps a webhook at 1,000 triggers a day; add another before one reaches 800.
- Verify with the webhook's Activity page and its replay control.
- To rotate the secret, set it in Convex and update every webhook immediately.

## Routine commands

```bash
npx convex run --prod catalog:status "{\"now\":$(node -p 'Date.now()')}"
npx convex run --prod admin:checkHealth '{"secret":"<operator-secret>"}'
npx convex run --prod admin:cancelAudit '{"secret":"<operator-secret>","reason":"<reason>"}'
npx convex run --prod admin:syncDeploymentRecipes '{"secret":"<operator-secret>"}'
npx convex run --prod admin:refreshCatalogSnapshot '{"secret":"<operator-secret>"}'
```

- `admin:publishRunReport` publishes a measured report (`"published": false` retracts it). Preserve its evidence artifact first.
- After importing rows directly into the database, run `admin:refreshCatalogSnapshot` before relying on the public list.
- When comparing database I/O with `LOG_DATABASE_IO`, use the same fixtures and workload before and after.

## Accounts and connected workspace

- GitHub OAuth callback: `https://<deployment>.convex.site/api/auth/callback/github`.
- Deploy backend changes before enabling `NEXT_PUBLIC_CONNECTED_WORKSPACE` and before upgrading the site or a controller. To roll back, turn the flag off and redeploy; keep the additive tables and local session data. Never delete a controller's state directory as an upgrade step.
- A working preview or mocked identity is not evidence that production OAuth works. Verify a real sign-in, a controller heartbeat and an inference job on the production site, in Safari, Chromium and the in-app browser.
- Convex Auth is beta.
- `workspaceMigrations:normalizeLegacySourceKeys` can be run once against an older development snapshot; it removes nothing.

## Deployment comparison rollout (not yet performed)

1. Review against a separate Convex development deployment.
2. Configure OAuth. `WORKSPACE_ACCESS_MODE=github` opens signup; verify real OAuth and two-account isolation on staging first.
3. Rehydrate exact-file metadata with the internal `artifactBuilds:refreshBatch`.
4. Enable `NEXT_PUBLIC_DEPLOYMENT_COMPARISON=true` last.

No V2 evidence has been deployed. A deployment that already holds V2 imports must recount `importedReportCount` first. Rollback: disable the flag, optionally restore single-owner access, keep additive data. Exported recipes have not been reproduced on hardware.

To exercise the workflow locally against a disposable backend with synthetic data and simulated sign-in:

```bash
npx vitest run --config test/preview.config.mts
NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3218 NEXT_PUBLIC_DEPLOYMENT_COMPARISON=true \
NEXT_PUBLIC_CONNECTED_WORKSPACE=true npm run dev -- --port 3100
```

## Website analytics

Cloudflare Web Analytics uses the manual JS snippet in `src/app/layout.tsx`. Do not also enable automatic injection in Cloudflare.

## Capability snapshot

Save a public Artificial Analysis model page's HTML and confirm the Intelligence Index version it displays, then:

```bash
node scripts/import-aa-capabilities.mjs <saved-page.html> <YYYY-MM-DD> <index-version> <source-url>
```

Review the snapshot diff and version before committing.
