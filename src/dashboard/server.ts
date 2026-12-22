import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { loadDashboard, type Selection } from "./evidence.js";
import { idPattern, snapshot, Unavailable } from "./snapshot.js";
import { inspectMission, isMissionMode, type Mission } from "../mission/service.js";
import { validRevision } from "../repair/source.js";
import { inspectIsoWeek } from "../mission/iso-week-workflow.js";

type IsoWeekSelection = { isoWeek: string };

const assets = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/mark.svg": ["mark.svg", "image/svg+xml"],
  "/instrument.svg": ["instrument.svg", "image/svg+xml"]
} as const;

const missionAssets = { ...assets, "/": ["mission.html", assets["/"][1]], "/app.js": ["mission.js", assets["/app.js"][1]] } as const;

export function dashboardServer(port: number, selection: Selection | Mission | IsoWeekSelection, load = loadDashboard) {
  const mission = "mode" in selection;
  const isoWeek = "isoWeek" in selection;
  const routes = mission || isoWeek ? missionAssets : assets;
  return createServer({ maxHeaderSize: 8192, requestTimeout: 10_000, headersTimeout: 5_000 }, async (request, response) => {
    response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader("Cache-Control", "no-store");
    const send = (code: number, body: string | Buffer, type = "text/plain; charset=utf-8") => {
      response.writeHead(code, { "Content-Type": type });
      response.end(request.method === "HEAD" ? undefined : body);
    };
    const localHost = `127.0.0.1:${port || (request.socket.address() as AddressInfo).port}`;
    if (request.headers.host !== localHost ||
        (request.headers.origin !== undefined && request.headers.origin !== `http://${localHost}`) ||
        (request.headers["sec-fetch-site"] !== undefined && !["same-origin", "none"].includes(request.headers["sec-fetch-site"] as string))) return send(403, "Local dashboard only.");
    if (request.method !== "GET" && request.method !== "HEAD") { response.setHeader("Allow", "GET, HEAD"); return send(405, "Read-only endpoint."); }
    const path = request.url ?? "";
    if (path === "/api/report.json") {
      response.setHeader("Content-Disposition", "inline; filename=chronoguard-dossier.json");
      try {
        const report = isoWeek ? inspectIsoWeek(selection.isoWeek, await snapshot(selection.isoWeek)) :
          mission ? await inspectMission(selection, snapshot) : await load(selection);
        return send(200, JSON.stringify(report), "application/json; charset=utf-8");
      } catch (error) {
        const subject = isoWeek ? "ISO week investigation" : mission ? "calendar mission" : "detection";
        return send(409, JSON.stringify({ error: error instanceof Unavailable ? `No readable ${subject} snapshot. Check the selection and stop any active writer.` : `The ${subject} evidence is invalid or could not be loaded.` }), "application/json; charset=utf-8");
      }
    }
    if (!Object.hasOwn(routes, path)) return send(404, "Not found.");
    const [file, type] = routes[path as keyof typeof routes];
    try { return send(200, await readFile(new URL(`./web/${file}`, import.meta.url)), type); }
    catch { return send(500, "Dashboard asset unavailable."); }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { detection: { type: "string" }, repair: { type: "string" }, verification: { type: "string" }, watch: { type: "string" }, "calendar-revision": { type: "string" }, "calendar-mode": { type: "string" }, "iso-week": { type: "string" }, port: { type: "string", default: "4780" }, help: { type: "boolean" } } });
    if (values.help) console.log("node --import tsx src/dashboard/server.ts (--detection ID [--repair ID] [--verification ID] [--watch ID] | --calendar-revision FULL_SHA --calendar-mode fixture|live|local|local-3b | --iso-week ID) [--port 4780]");
    else {
      const { detection, repair, verification, watch, "calendar-revision": revision, "calendar-mode": mode } = values;
      const jobIds = [detection, repair, verification, watch];
      let selection: Selection | Mission | IsoWeekSelection;
      if (values["iso-week"] !== undefined) {
        if (!idPattern.test(values["iso-week"]) || [revision, mode, ...jobIds].some(value => value !== undefined)) throw new Error();
        selection = { isoWeek: values["iso-week"] };
      } else if (revision !== undefined || mode !== undefined) {
        if (!revision || !validRevision(revision) || !isMissionMode(mode) || jobIds.some(id => id !== undefined)) throw new Error();
        selection = { revision, mode };
      } else {
        if (!detection || jobIds.some(id => id !== undefined && !idPattern.test(id))) throw new Error();
        selection = { detection, repair, verification, watch };
      }
      const port = /^\d{4,5}$/.test(values.port) ? Number(values.port) : 0;
      if (port < 1024 || port > 65535) throw new Error();
      const server = dashboardServer(port, selection);
      server.on("error", () => { console.error("ChronoGuard could not bind the loopback listener."); process.exitCode = 1; });
      server.listen(port, "127.0.0.1", () => console.log(`Midnight Bureau: http://127.0.0.1:${port}`));
    }
  } catch { console.error("Select a detection job, calendar mission, or ISO week investigation and a port from 1024–65535. See --help."); process.exitCode = 1; }
}
