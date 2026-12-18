import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = new URL("../../", import.meta.url);
const read = (relativePath) => readFileSync(new URL(relativePath, ROOT), "utf8");

const PUBLIC_HOST_KEYS = ["API_PUBLIC_URL", "WEB_PUBLIC_URL", "CORS_ORIGINS"];

export const PLACEHOLDER_PATTERNS = [
  /\.example\b/i,
  /\bexample\./i,
  /localhost/i,
  /127\.0\.0\.1/,
  /0\.0\.0\.0/,
  /configuration-required\.invalid/i,
];

/** Reads the two-space indented keys used by ConfigMaps and values files. */
export function yamlValues(source) {
  const values = {};
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^\s{2}([A-Z][A-Z0-9_]*):\s*"?([^"#]*?)"?\s*$/);
    if (match) values[match[1]] = match[2];
  }
  return values;
}

function checkHttpsOrigins(values, keys, errors) {
  for (const key of keys) {
    const value = values[key];
    if (!value) {
      errors.push(`${key} is missing`);
      continue;
    }
    if (PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value))) {
      errors.push(`${key} still uses a placeholder: ${value}`);
      continue;
    }
    const candidates = key === "CORS_ORIGINS" ? value.split(",").map((origin) => origin.trim()) : [value];
    for (const candidate of candidates) {
      try {
        if (new URL(candidate).protocol !== "https:") {
          errors.push(`${key} must use https: ${candidate}`);
        }
      } catch {
        errors.push(`${key} is not a valid https URL: ${candidate}`);
      }
    }
  }
}

/** Plain manifests carry sample hosts that boot but must be replaced. */
export function checkPlainProductionConfig(source) {
  const values = yamlValues(source);
  const errors = [];
  if (values.NODE_ENV !== "production") errors.push("NODE_ENV must be production");
  checkHttpsOrigins(values, PUBLIC_HOST_KEYS, errors);
  return { ok: errors.length === 0, errors, values };
}

/** Chart defaults must stay as sentinels so an unconfigured render fails. */
export function checkHelmDefaults(source) {
  const values = yamlValues(source);
  const errors = [];
  for (const key of PUBLIC_HOST_KEYS) {
    if (!values[key]?.includes("configuration-required.invalid")) {
      errors.push(`config.${key} must keep the configuration-required.invalid sentinel`);
    }
  }
  if (/ghcr\.io\/example\//.test(source)) errors.push("image.registry still uses a placeholder");
  return { ok: errors.length === 0, errors, values };
}

/** The Argo CD sample values must be renderable and bootable. */
export function checkSampleProductionValues(source) {
  const values = yamlValues(source);
  const errors = [];
  checkHttpsOrigins(values, PUBLIC_HOST_KEYS, errors);
  if (/\.example\b|ghcr\.io\/example\//i.test(source)) {
    errors.push("sample values still contain placeholder hosts or images");
  }
  return { ok: errors.length === 0, errors, values };
}

export function checkGitopsValueFiles(source) {
  const match = source.match(/valueFiles:\s*\[([^\]]*)\]/);
  if (!match) return { ok: false, error: "valueFiles is missing" };
  const files = match[1]
    .split(",")
    .map((entry) => entry.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
  if (files.length === 0) return { ok: false, error: "valueFiles is empty" };
  const chart = source.match(/path:\s*([^\s#]+)/)?.[1] ?? "helm/wpay";
  for (const file of files) {
    const path = `${chart.replace(/\/$/, "")}/${file}`;
    if (!existsSync(new URL(path, ROOT))) {
      return { ok: false, error: `${path} referenced by Argo CD does not exist`, files };
    }
  }
  return { ok: true, files };
}

export function checkNoPlaceholders(...sources) {
  const errors = [];
  for (const [name, source] of sources) {
    if (/ghcr\.io\/example\//.test(source)) errors.push(`${name} references ghcr.io/example`);
    if (/github\.com\/example\//.test(source)) errors.push(`${name} references github.com/example`);
    if (/\.example\b/i.test(source)) errors.push(`${name} still contains a .example host`);
  }
  return { ok: errors.length === 0, errors };
}

export function checkNoRuntimeWebEnv(...sources) {
  const errors = [];
  for (const [name, source] of sources) {
    if (/name:\s*NEXT_PUBLIC_API_URL/.test(source)) {
      errors.push(`${name} injects NEXT_PUBLIC_API_URL at runtime`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function checkNextDockerfile(source) {
  const errors = [];
  if (!/^ARG NEXT_PUBLIC_API_URL(=\S+)?$/m.test(source)) {
    errors.push("next.Dockerfile does not accept NEXT_PUBLIC_API_URL as a build arg");
  }
  if (/^ARG NEXT_PUBLIC_API_URL=https?:\/\/(localhost|127\.0\.0\.1)/m.test(source)) {
    errors.push("next.Dockerfile still defaults NEXT_PUBLIC_API_URL to a local address");
  }
  if (!/RUN test -n "\$NEXT_PUBLIC_API_URL"/.test(source)) {
    errors.push("next.Dockerfile does not fail closed when NEXT_PUBLIC_API_URL is missing");
  }
  if (!/ENV NEXT_PUBLIC_API_URL=\$NEXT_PUBLIC_API_URL/.test(source)) {
    errors.push("next.Dockerfile does not export NEXT_PUBLIC_API_URL to next build");
  }
  return { ok: errors.length === 0, errors };
}

export function checkWorkflows(ci, deploy) {
  const errors = [];
  if (!/NEXT_PUBLIC_API_URL=https:\/\/api\.ci\.test/.test(ci)) {
    errors.push("CI image build does not supply a public NEXT_PUBLIC_API_URL build arg");
  }
  if (!/NEXT_PUBLIC_API_URL=\$\{\{ vars\.API_PUBLIC_URL \}\}/.test(deploy)) {
    errors.push("deploy workflow does not supply the real NEXT_PUBLIC_API_URL build arg");
  }
  return { ok: errors.length === 0, errors };
}

export function collectDeploymentReferenceFindings() {
  const files = {
    plainConfig: read("k8s/configmap.yaml"),
    plainWeb: read("k8s/web-deployment.yaml"),
    plainIngress: read("k8s/ingress.yaml"),
    helmDefaults: read("helm/wpay/values.yaml"),
    helmSample: read("helm/wpay/values-production.yaml"),
    helmDeployments: read("helm/wpay/templates/deployments.yaml"),
    helmDashboards: read("helm/wpay/templates/dashboards.yaml"),
    gitops: read("gitops/apps/wpay-api.yaml"),
    dockerfile: read("infra/docker/next.Dockerfile"),
    ci: read(".github/workflows/ci.yml"),
    deploy: read(".github/workflows/deploy.yml"),
  };
  return [
    ["plain production config", checkPlainProductionConfig(files.plainConfig)],
    ["Helm defaults", checkHelmDefaults(files.helmDefaults)],
    ["Argo CD sample values", checkSampleProductionValues(files.helmSample)],
    ["Argo CD value files", checkGitopsValueFiles(files.gitops)],
    [
      "placeholder images and hosts",
      checkNoPlaceholders(
        ["k8s/api-deployment.yaml", read("k8s/api-deployment.yaml")],
        ["k8s/indexer-deployment.yaml", read("k8s/indexer-deployment.yaml")],
        ["k8s/web-deployment.yaml", files.plainWeb],
        ["k8s/ingress.yaml", files.plainIngress],
        ["helm/wpay/values.yaml", files.helmDefaults],
        ["helm/wpay/values-production.yaml", files.helmSample],
        ["gitops/apps/wpay-api.yaml", files.gitops],
      ),
    ],
    [
      "runtime web API URL",
      checkNoRuntimeWebEnv(
        ["k8s/web-deployment.yaml", files.plainWeb],
        ["helm/wpay/templates/deployments.yaml", files.helmDeployments],
        ["helm/wpay/templates/dashboards.yaml", files.helmDashboards],
      ),
    ],
    ["Next.js Dockerfile", checkNextDockerfile(files.dockerfile)],
    ["workflow build args", checkWorkflows(files.ci, files.deploy)],
  ];
}

export function deploymentReferenceReport() {
  const errors = [];
  for (const [name, result] of collectDeploymentReferenceFindings()) {
    if (!result.ok) errors.push(`${name}: ${result.error ?? result.errors.join("; ")}`);
  }
  return { ok: errors.length === 0, errors };
}

const CLI = fileURLToPath(import.meta.url) === process.argv[1];
if (CLI) {
  const report = deploymentReferenceReport();
  if (!report.ok) {
    for (const error of report.errors) console.error(error);
    process.exitCode = 1;
  } else {
    console.log("deployment reference checks passed");
  }
}
