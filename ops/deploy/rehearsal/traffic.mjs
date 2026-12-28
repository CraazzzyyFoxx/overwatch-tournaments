// Continuous traffic while a release rolls (.github/workflows/rehearse-release.yml): what a visitor would have seen.
//
//   node ops/deploy/rehearsal/traffic.mjs http://127.0.0.1:8080 out.json GET:/api/v1/x POST:/api/v1/y:422 GET:/
//
// Every target gets its own closed loops, half of them on kept-alive connections. `:422` is the expected status, 200 by
// default; anything else, a dropped connection included, is a failure. A POST sends `{}`. Stops on SIGTERM, prints a
// table, writes the failures to out.json and exits 1 if there were any.
import http from "node:http";
import { writeFileSync } from "node:fs";

const LOOPS = 2; // per target
const PAUSE_MS = 100;
const [base, out, ...specs] = process.argv.slice(2);
const targets = specs.map((spec) => {
  const [method, path, status = "200"] = spec.split(":");
  return { method, path, status: Number(status), times: [], failures: [] };
});
const kept = new http.Agent({ keepAlive: true });
let running = true;

function request({ method, path }, agent) {
  return new Promise((resolve) => {
    const body = method === "POST" ? "{}" : undefined;
    const headers = body && { "content-type": "application/json", "content-length": body.length };
    const req = http.request(new URL(path, base), { method, agent, headers, timeout: 30_000 }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
      res.on("error", (error) => resolve(error.code));
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error(), { code: "TIMEOUT" })));
    req.on("error", (error) => resolve(error.code));
    req.end(body);
  });
}

async function loop(target, agent) {
  while (running) {
    const started = Date.now();
    const result = await request(target, agent);
    target.times.push(Date.now() - started);
    if (result !== target.status) target.failures.push({ at: new Date(started).toISOString(), result });
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
}

process.on("SIGTERM", () => (running = false));
process.on("SIGINT", () => (running = false));
await Promise.all(
  targets.flatMap((target) => Array.from({ length: LOOPS }, (_, i) => loop(target, i % 2 ? kept : false)))
);
kept.destroy();

console.table(
  Object.fromEntries(
    targets.map(({ method, path, times, failures }) => {
      const sorted = times.toSorted((a, b) => a - b);
      const row = { requests: times.length, failures: failures.length, p95: sorted[Math.floor(sorted.length * 0.95)] };
      return [`${method} ${path}`, { ...row, max: sorted.at(-1), what: [...new Set(failures.map((f) => f.result))].join(" ") }];
    })
  )
);
writeFileSync(out, JSON.stringify(targets.map(({ method, path, failures }) => ({ method, path, failures })), null, 1));
process.exitCode = targets.some((target) => target.failures.length) ? 1 : 0;
