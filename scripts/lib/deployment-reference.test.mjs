import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  checkGitopsValueFiles,
  checkHelmDefaults,
  checkNextDockerfile,
  checkNoPlaceholders,
  checkNoRuntimeWebEnv,
  checkPlainProductionConfig,
  checkSampleProductionValues,
  checkWorkflows,
  deploymentReferenceReport,
} from "./deployment-reference.mjs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("plain reference config boots with sample hosts but rejects placeholders", () => {
  assert.equal(checkPlainProductionConfig(read("k8s/configmap.yaml")).ok, true);
  assert.equal(
    checkPlainProductionConfig(`
  NODE_ENV: production
  API_PUBLIC_URL: https://api.wpay.example
  WEB_PUBLIC_URL: https://pay.wpay.test
  CORS_ORIGINS: https://pay.wpay.test
`).ok,
    false,
  );
  assert.equal(
    checkPlainProductionConfig(`
  NODE_ENV: production
  API_PUBLIC_URL: https://api.configuration-required.invalid
  WEB_PUBLIC_URL: https://pay.wpay.test
  CORS_ORIGINS: https://pay.wpay.test
`).ok,
    false,
  );
});

test("Helm defaults fail closed while Argo sample values render", () => {
  assert.equal(checkHelmDefaults(read("helm/wpay/values.yaml")).ok, true);
  assert.equal(checkHelmDefaults("config:\n  API_PUBLIC_URL: https://api.wpay.test\n").ok, false);
  assert.equal(checkSampleProductionValues(read("helm/wpay/values-production.yaml")).ok, true);
  assert.equal(
    checkSampleProductionValues("config:\n  API_PUBLIC_URL: https://api.wpay.example\n").ok,
    false,
  );
});

test("Argo CD references value files that exist", () => {
  const result = checkGitopsValueFiles(read("gitops/apps/wpay-api.yaml"));
  assert.equal(result.ok, true);
  assert.deepEqual(result.files, ["values.yaml", "values-production.yaml"]);
  assert.equal(
    checkGitopsValueFiles("helm:\n  valueFiles: [values.yaml, values-missing.yaml]").ok,
    false,
  );
});

test("placeholder registries, repositories and hosts are rejected", () => {
  assert.equal(checkNoPlaceholders(["k8s", "image: ghcr.io/example/wpay-api:1"]).ok, false);
  assert.equal(checkNoPlaceholders(["gitops", "repoURL: https://github.com/example/wpay.git"]).ok, false);
  assert.equal(checkNoPlaceholders(["k8s", "image: ghcr.io/win-pay/wpay-api:1"]).ok, true);
});

test("frontends are configured at image build time, not runtime", () => {
  assert.equal(
    checkNoRuntimeWebEnv(["web", "env:\n  - name: NEXT_PUBLIC_API_URL\n    value: x"]).ok,
    false,
  );
  assert.equal(checkNoRuntimeWebEnv(["web", "# built with the public API URL"]).ok, true);
  assert.equal(checkNextDockerfile(read("infra/docker/next.Dockerfile")).ok, true);
  assert.equal(
    checkNextDockerfile(
      "ARG NEXT_PUBLIC_API_URL=http://localhost:4000\nENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL\n",
    ).ok,
    false,
  );
});

test("workflows pass a public API URL to the Next.js build", () => {
  assert.equal(checkWorkflows(read(".github/workflows/ci.yml"), read(".github/workflows/deploy.yml")).ok, true);
  assert.equal(checkWorkflows("build-args: APP=web", read(".github/workflows/deploy.yml")).ok, false);
});

test("committed reference artifacts pass every check", () => {
  const report = deploymentReferenceReport();
  assert.deepEqual(report.errors, []);
  assert.equal(report.ok, true);
});
