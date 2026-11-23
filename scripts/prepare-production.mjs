const required = [
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_API_TOKEN",
  "CF_WORKER_NAME",
  "CF_SITE_URL",
  "CF_ALLOWED_ORIGINS",
  "CF_COMMENTS_DOMAIN",
  "CF_D1_DATABASE_NAME",
  "CF_D1_DATABASE_ID",
  "CF_MODERATION_MODE",
  "CF_MAX_CONTENT_LENGTH",
  "CF_GRAVATAR_ENABLED",
  "CF_ADMIN_EMAIL_PROVIDER",
  "CF_REPLY_EMAIL_PROVIDER",
];

const missing = required.filter((name) => !process.env[name]?.trim());
if (missing.length) {
  throw new Error(`Missing production settings: ${missing.join(", ")}.`);
}

const {
  CLOUDFLARE_ACCOUNT_ID: account,
  CLOUDFLARE_API_TOKEN: token,
  CF_WORKER_NAME: worker,
  CF_SITE_URL: site,
  CF_ALLOWED_ORIGINS: origins,
  CF_COMMENTS_DOMAIN: domain,
  CF_D1_DATABASE_ID: databaseId,
  CF_MODERATION_MODE: moderation,
  CF_MAX_CONTENT_LENGTH: maxLength,
  CF_GRAVATAR_ENABLED: gravatar,
  CF_ADMIN_EMAIL_PROVIDER: adminProvider,
  CF_REPLY_EMAIL_PROVIDER: replyProvider,
  CF_EMAIL_FROM: from,
  CF_ADMIN_NOTIFY_EMAIL: adminEmail,
  CF_EMAIL_HTTP_ENDPOINT: emailEndpoint,
} = process.env;

const WILDCARD_HTTPS_ORIGIN_RE =
  /^https:\/\/\*\.((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?::(\d+))?$/i;

function isHttpsOrigin(value) {
  const url = URL.parse(value);
  return url?.protocol === "https:" && url.origin === value;
}

function parseWildcardHttpsOrigin(value) {
  const match = value.match(WILDCARD_HTTPS_ORIGIN_RE);
  if (!match) return null;
  const baseDomain = match[1].toLowerCase();
  const rawPort = match[2];
  const normalized = URL.parse(
    `https://x.${baseDomain}${rawPort ? `:${rawPort}` : ""}`,
  );
  if (normalized?.protocol !== "https:") return null;
  return { baseDomain, port: normalized.port };
}

function isHttpsOriginPattern(value) {
  return isHttpsOrigin(value) || parseWildcardHttpsOrigin(value) !== null;
}

function isOriginAllowed(origin, patterns) {
  if (patterns.includes(origin)) return true;
  const parsed = URL.parse(origin);
  if (parsed?.protocol !== "https:" || parsed.origin !== origin) {
    return false;
  }
  return patterns.some((pattern) => {
    const wildcard = parseWildcardHttpsOrigin(pattern);
    if (!wildcard || parsed.port !== wildcard.port) return false;
    const suffix = `.${wildcard.baseDomain}`;
    return (
      parsed.hostname.length > suffix.length && parsed.hostname.endsWith(suffix)
    );
  });
}

const allowedOrigins = origins.split(",").map((origin) => origin.trim());
if (
  !/^[a-f0-9]{32}$/i.test(account) ||
  !/^[a-z0-9][a-z0-9-]*$/.test(worker) ||
  !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain) ||
  !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(databaseId) ||
  !isHttpsOrigin(site) ||
  !allowedOrigins.every(isHttpsOriginPattern) ||
  !isOriginAllowed(site, allowedOrigins) ||
  !["pre", "post"].includes(moderation) ||
  !/^\d+$/.test(maxLength) ||
  Number(maxLength) < 100 ||
  Number(maxLength) > 10000 ||
  !["true", "false"].includes(gravatar) ||
  !["none", "cf_email_routing", "resend", "http"].includes(adminProvider) ||
  !["none", "resend", "http"].includes(replyProvider) ||
  (adminProvider === "cf_email_routing" && !adminEmail?.trim()) ||
  ((adminProvider !== "none" || replyProvider !== "none") && !from?.trim()) ||
  ((adminProvider === "http" || replyProvider === "http") &&
    URL.parse(emailEndpoint ?? "")?.protocol !== "https:")
) {
  throw new Error(
    "Invalid production settings; check the deployment variables.",
  );
}

async function cloudflare(path) {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}${path}`,
    {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Could not verify production bindings (HTTP ${response.status}).`,
    );
  }
  const data = await response.json();
  if (!data.success)
    throw new Error("Cloudflare could not verify production bindings.");
  return data.result;
}

const [settings, domains, service] = await Promise.all([
  cloudflare(`/workers/scripts/${worker}/settings`),
  cloudflare(`/workers/domains?${new URLSearchParams({ service: worker })}`),
  cloudflare(`/workers/services/${worker}`),
]);
const database = settings?.bindings?.find(({ name }) => name === "DB");
if (
  database?.type !== "d1" ||
  (database.id ?? database.database_id) !== databaseId
) {
  throw new Error("Configured D1 must match the existing Worker's DB binding.");
}
if (
  !Array.isArray(domains) ||
  domains.length !== 1 ||
  domains[0].hostname !== domain ||
  domains[0].service !== worker
) {
  throw new Error(
    "Configured domain must match the existing Worker's sole custom domain.",
  );
}
if (service?.default_environment?.script?.last_deployed_from === "dash") {
  throw new Error(
    "The live Worker was last edited in the Cloudflare Dashboard (last_deployed_from=dash), which blocks non-interactive cf@0.15.0 deploys. Edit GitHub production variables instead of the Dashboard. To recover, run `pnpm run build && cf deploy --prebuilt` once locally and confirm overriding remote settings, then re-run this workflow.",
  );
}
console.log("Validated the existing Worker, production D1, and custom domain.");
