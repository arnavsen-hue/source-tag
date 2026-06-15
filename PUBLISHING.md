# Publishing source-tag

This package is a Node.js preload library. Publish it to a package registry, then install it in each service that needs outbound source headers.

## Recommended Target

Use AWS CodeArtifact as a private npm registry.

This fits the current setup well:

- Source code can stay in Bitbucket.
- Jenkins can authenticate to CodeArtifact during build using AWS credentials or an assumed role.
- Runtime environment variables can stay in S3.
- Services can install the package with `npm install`/`npm ci`.

Avoid using S3 as the package host unless this is only a short manual test. S3 tarballs work, but they make versioning, auth, lockfiles, and rollback more awkward than a real npm registry.

## Package Name

For a private registry, prefer an organization scope:

```json
{
  "name": "@your-company/source-tag"
}
```

The current public package name, `source-tag`, was not found on the public npm registry when checked, but a scoped name is still safer for internal packages.

## One-Time AWS Setup

Create a CodeArtifact domain and npm repository:

```bash
aws codeartifact create-domain \
  --domain your-domain \
  --region ap-south-1

aws codeartifact create-repository \
  --domain your-domain \
  --repository npm-internal \
  --region ap-south-1
```

Grant the Jenkins AWS principal permission to call at least:

```text
codeartifact:GetAuthorizationToken
codeartifact:GetRepositoryEndpoint
codeartifact:ReadFromRepository
codeartifact:PublishPackageVersion
sts:GetServiceBearerToken
```

Consumer service builds only need read access.

## Publish Manually

Run this from the library checkout:

```bash
export AWS_REGION=ap-south-1
export CODEARTIFACT_DOMAIN=your-domain
export CODEARTIFACT_OWNER=123456789012
export CODEARTIFACT_REPOSITORY=npm-internal

npm ci
npm test

aws codeartifact login \
  --tool npm \
  --domain "$CODEARTIFACT_DOMAIN" \
  --domain-owner "$CODEARTIFACT_OWNER" \
  --repository "$CODEARTIFACT_REPOSITORY" \
  --region "$AWS_REGION"

npm publish
```

Every publish needs a new semver version in `package.json`.

## Jenkins Publish Stage

Example scripted shell stage:

```bash
set -euo pipefail

export AWS_REGION=ap-south-1
export CODEARTIFACT_DOMAIN=your-domain
export CODEARTIFACT_OWNER=123456789012
export CODEARTIFACT_REPOSITORY=npm-internal

npm ci
npm test

aws codeartifact login \
  --tool npm \
  --domain "$CODEARTIFACT_DOMAIN" \
  --domain-owner "$CODEARTIFACT_OWNER" \
  --repository "$CODEARTIFACT_REPOSITORY" \
  --region "$AWS_REGION"

npm publish
```

For staging-only builds, publish prerelease versions so Jenkins can produce unique packages:

```bash
npm version "0.4.1-staging.${BUILD_NUMBER}" --no-git-tag-version
npm publish --tag staging
```

Production releases should use normal semver versions and the default `latest` tag.

## Consumer Service Setup

In the service repository, authenticate to CodeArtifact before `npm ci`:

```bash
aws codeartifact login \
  --tool npm \
  --domain "$CODEARTIFACT_DOMAIN" \
  --domain-owner "$CODEARTIFACT_OWNER" \
  --repository "$CODEARTIFACT_REPOSITORY" \
  --region "$AWS_REGION"

npm ci
```

Install the package:

```bash
npm install @your-company/source-tag
```

Preload it in the actual Node.js process:

```bash
node -r @your-company/source-tag dist/server.js
```

If the service loads dotenv first:

```bash
node -r dotenv/config -r @your-company/source-tag dist/server.js
```

## S3 Environment Variables

The library reads `SERVICE_NAME` once, when Node preloads it. Make sure the S3-backed environment loader has already exported runtime env vars before the Node process starts.

Required/recommended staging value:

```bash
SERVICE_NAME=my-staging-service
```

Optional canary controls:

```bash
SOURCE_TAG_DISABLE_FETCH=1
SOURCE_TAG_DISABLE_HTTP2=1
SOURCE_TAG_DISABLE_UNDICI=1
```

## Staging Verification

After deploying a staging service:

1. Confirm the service starts with `-r @your-company/source-tag`.
2. Make the service call an outbound echo endpoint.
3. Confirm the echo endpoint receives:

```http
X-Source-Service: my-staging-service
```

If the header is missing, check that `SERVICE_NAME` exists before Node starts and that the outbound call is made by the same Node process.

## Public npm Alternative

If this package is meant to be public:

```bash
npm login
npm test
npm publish --access public
```

The public package name `source-tag` appeared available when checked, but availability can change at any time.
