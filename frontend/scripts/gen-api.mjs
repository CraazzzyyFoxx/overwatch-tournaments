#!/usr/bin/env node
/**
 * Dump the gateway's public+admin OpenAPI docs and generate their component
 * schemas into `src/types/api.generated.ts`.
 *
 * Needs `go` on PATH (the dump command lives in gateway/cmd/dump-openapi).
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import openapiTS, { astToString } from "openapi-typescript";

const here = dirname(fileURLToPath(import.meta.url));
const frontend = join(here, "..");
const gateway = join(frontend, "..", "gateway");
const outFile = join(frontend, "src/types/api.generated.ts");

function dump(kind) {
  const r = spawnSync("go", ["run", "./cmd/dump-openapi", kind], {
    cwd: gateway,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024
  });
  if (r.status !== 0) {
    process.stderr.write(r.stderr || "");
    throw new Error(`dump-openapi ${kind} failed (${r.status})`);
  }
  return JSON.parse(r.stdout);
}

const publicDoc = dump("public");
const adminDoc = dump("admin");

const schemas = { ...publicDoc.components.schemas, ...adminDoc.components.schemas };

const operations = [publicDoc, adminDoc].flatMap((doc) => Object.values(doc.paths).flatMap((path) => Object.values(path)));
const nameOf = (node) => (typeof node.$ref === "string" ? node.$ref.split("/").pop() : null);

/** Component schemas the nodes name, directly or nested. */
function reachable(nodes) {
  const seen = new Set();
  const visit = (node) => {
    if (node === null || typeof node !== "object") return;
    const name = nameOf(node);
    if (name !== null && !seen.has(name)) {
      seen.add(name);
      visit(schemas[name]);
    }
    Object.values(node).forEach(visit);
  };
  nodes.forEach(visit);
  return seen;
}

/**
 * The RPC methods that leave null fields out of their answer (`exclude_none=True`): `grep -rn exclude_none backend`.
 * `balancer.jobs.result` returns what `normalize_balance_job_result_payload` stored.
 */
const SPARSE_SUBJECTS = [
  "rpc.balancer.jobs.result",
  "rpc.tournament.encounters_insights",
  "rpc.tournament.encounters_overview",
  "rpc.tournament.get_encounter",
  "rpc.tournament.get_stages",
  "rpc.tournament.get_standings",
  "rpc.tournament.get_team",
  "rpc.tournament.get_tournament",
  "rpc.tournament.list_encounters",
  "rpc.tournament.list_teams",
  "rpc.tournament.list_tournaments",
  "rpc.tournament.saved_view_create",
  "rpc.tournament.saved_views"
];
const sparseAnswers = SPARSE_SUBJECTS.map((subject) => {
  const operation = operations.find((each) => each.description?.includes(`\`${subject}\``));
  if (!operation) throw new Error(`no operation calls ${subject}`);
  return operation.responses;
});

const inRequests = reachable(operations.map((operation) => operation.requestBody));
const inResponses = reachable(operations.map((operation) => operation.responses));
const sparse = reachable(sparseAnswers);

const isOptional = (name) => {
  const { properties = {}, required = [] } = schemas[name];
  return Object.keys(properties).some((field) => !required.includes(field));
};
const isNullable = (schema) =>
  schema.type === "null" || (schema.type === undefined && !schema.$ref && !schema.anyOf) || (schema.anyOf ?? []).some(isNullable);

// The documents call every field with a server default "not required", which is true of a request only. So a model used
// both ways that has such a field, itself or nested, gets a second schema for its request side: `<name>Input`.
const inputNames = new Map(
  [...inRequests]
    .filter((name) => inResponses.has(name) && [...reachable([schemas[name]]), name].some(isOptional))
    .map((name) => [name, `${name}Input`])
);
for (const input of inputNames.values()) if (schemas[input]) throw new Error(`${input} is taken`);
const asInput = (node) =>
  JSON.parse(JSON.stringify(node), (key, value) => {
    const input = key === "$ref" && inputNames.get(value.split("/").pop());
    return input ? `#/components/schemas/${input}` : value;
  });
for (const name of inRequests) {
  if (inputNames.has(name)) schemas[inputNames.get(name)] = asInput(schemas[name]);
  else if (!inResponses.has(name)) schemas[name] = asInput(schemas[name]);
}

// A response always carries a field with a default. Exceptions: the gateway's `Error` envelope and the stored mix
// lineups, whose keys really can be absent, and a nullable field of a model that a sparse answer carries.
for (const name of inResponses) {
  const { properties } = schemas[name];
  if (!properties || name === "Error" || name.startsWith("balancer.CustomGameLineup")) continue;
  schemas[name].required = Object.keys(properties).filter((field) => !(sparse.has(name) && isNullable(properties[field])));
}

// `Schema<"...">` (src/types/api.ts) is the only reader, so the routes stay out: `paths` is emptied and the aliases
// openapi-typescript writes for what is then empty are dropped.
const ast = await openapiTS(
  {
    ...publicDoc,
    paths: {},
    components: { schemas }
  },
  { defaultNonNullable: false }
);
const EMPTY_ALIASES = ["paths", "webhooks", "$defs", "operations"];
const nodes = ast.filter((node) => !EMPTY_ALIASES.includes(node.name?.text));
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(
  outFile,
  `// Generated by scripts/gen-api.mjs — do not edit.
// Regenerate: bun run gen:api

${astToString(nodes)}`
);
console.error(`wrote ${outFile}`);
