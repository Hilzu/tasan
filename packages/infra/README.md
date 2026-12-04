# `@tasan/infra`

AWS CDK infrastructure for Tasan. It defines the DynamoDB global table, Cognito authentication, Lambda runtimes, CloudFront distribution, ACM certificate, S3 assets, DNS, and regional application resources.

The CDK app currently targets the AWS account and regions configured in `src/cdk-app.ts`. Review synthesized changes carefully before applying them.

## AWS authentication

Local deployments use the `SCOy-TasanApp` AWS profile:

```sh
export AWS_PROFILE=SCOy-TasanApp
aws sso login
```

## GitHub Actions deployment

Run the [Deploy workflow](../../.github/workflows/deploy.yml) from **Actions → Deploy → Run workflow** on `main`. It builds and deploys the existing production installation, then runs read-only public smoke tests. Review infrastructure changes before running it.

For initial setup, ensure account `412381763181` has the default [CDK bootstrap resources](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html) in `eu-central-1`, `ap-southeast-1`, `us-east-1`, and `us-east-2`. Using the SSO profile above, run these commands from the repository root:

```sh
pnpm build
pnpm --filter @tasan/infra access:diff
bash scripts/resolve-deployment-resources.sh
```

Deploy the access stack, replacing the placeholders with the bucket and distribution IDs printed by the discovery script:

```sh
pnpm --filter @tasan/infra access:deploy \
  --parameters AssetsBucketName=YOUR_BUCKET_NAME \
  --parameters CloudFrontDistributionId=YOUR_DISTRIBUTION_ID
```

If GitHub's OIDC provider already exists in IAM, add `--parameters CreateGitHubOidcProvider=false`; its audience must include `sts.amazonaws.com`. If the repository uses immutable OIDC subjects, set `GitHubOidcSubject` to its exact production subject; see [GitHub's OIDC guide](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws).

In GitHub settings, create the `production` environment, restrict it to `main`, and set its `AWS_ROLE_ARN` variable to the access stack's `AWSRoleArn` output. Add required reviewers if desired. The workflow discovers the bucket and distribution automatically.

Manage later role changes through `access:diff` and `access:deploy` using SSO; the app workflow does not deploy the access stack. The access stack grants the GitHub deployment role permission to invoke the parameter-sync function. Update its resource parameters if the bucket or distribution is replaced.

The deployment workflow copies every parameter under `/tasan-app/` from `eu-central-1` to `ap-southeast-1` and `us-east-2` after deploying `TasanStack` and before deploying regional app stacks. Parameters are read in paginated requests and written concurrently (up to 10 writes at a time), preserving their parameter types. The copy runs inside Lambda, so decrypted values do not pass through the GitHub runner. New source parameters are copied on the next deployment.

## DNSSEC deployment

The `.app` delegation signer (DS) record is managed at the registrar, not by CDK. Before publishing it, confirm Route 53 is signing, wait at least the zone's previous maximum TTL, and confirm a tested notification subscription to the `DnssecAlarmTopicArn` output of `CertificateStack` in `us-east-1`. Follow the [Route 53 rollout guidance](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/dns-configuring-dnssec-enable-signing.html) for monitoring and verifying the chain of trust.

To roll back after publishing the DS record, [remove it at the registrar and wait out its TTL after removal propagates](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/dns-configuring-dnssec-disable.html) **before** reverting or disabling signing. Keep the KMS key enabled until the rollback is complete.

## Commands

- `pnpm build` — compile the CDK and runtime sources and bundle the edge function.
- `pnpm build:edge` — bundle the edge function.
- `pnpm cdk:synth` — synthesize the CloudFormation templates.
- `pnpm cdk:diff` — compare the local definition with deployed stacks.
- `pnpm access:synth` — synthesize the separate deployment access stack.
- `pnpm access:diff` — compare the access stack with AWS.
- `pnpm access:deploy` — deploy the access stack intentionally using SSO credentials.
- `pnpm test` — compile and test deployment configuration.
- `pnpm clean` — remove `dist/` and `cdk.out/`.
- `pnpm deploy` — build, synchronize web assets, and deploy all stacks.

`deploy` changes live AWS resources and uploads production assets. Run it only when an intentional deployment has been requested and the diff has been reviewed.

Generated output is written to `dist/` and `cdk.out/`; edit files in `src/` and `assets/` instead.

## Login branding configuration

CDK manages the existing Cognito login style using `assets/login/settings.json` and the logo and favicon files alongside it. Light and dark artwork is encoded at synthesis time. The source SVGs match the web app's branding; keep these copies aligned when the brand changes. The login logo adds transparent padding to fit Cognito's maximum 4:1 aspect ratio and accommodate the dark wordmark's outline, which keeps it visible when Cognito's recovery page uses a light background in dark mode. This workaround does not change the recovery page's theme.

`assets/managed-login-branding.json` is the AWS CLI baseline exported on 2026-11-03. To refresh it from AWS (read only), run from the repository root:

```sh
aws --profile SCOy-TasanApp --region eu-central-1 \
  cognito-idp describe-managed-login-branding-by-client \
  --user-pool-id eu-central-1_IZpw4ziIq \
  --client-id q3s2pre9jnpb96o5es526nh5m \
  --no-return-merged-resources --output json \
  > packages/infra/assets/managed-login-branding.json
```

The export is a reference snapshot; edits to the deployed style belong in `assets/login/`. Synthesis and diff do not apply the branding. Verify the hosted login, sign-up, and recovery pages on mobile and desktop in both color modes after deployment.
