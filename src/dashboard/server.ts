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
import { campaignRoutes, readCampaign, readCampaignFixture } from "./campaign.js";

type IsoWeekSelection = { isoWeek: string };
type DashboardExtras = { dossier?: string; campaign?: boolean; agent?: { mission: Mission; directory?: string } };

const assets = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/source-compare.js": ["source-compare.js", "text/javascript; charset=utf-8"],
  "/mark.svg": ["mark.svg", "image/svg+xml"],
  "/instrument.svg": ["instrument.svg", "image/svg+xml"]
} as const;

const missionScript = ["mission.js", assets["/app.js"][1]] as const;
const missionAssets = { ...assets, "/": ["mission.html", assets["/"][1]], "/app.js": missionScript, "/mission.js": missionScript } as const;

export function dashboardServer(port: number, selection: Selection | Mission | IsoWeekSelection, load = loadDashboard, extras: DashboardExtras = {}) {
  const mission = "mode" in selection;
  const isoWeek = "isoWeek" in selection;
  const standalone = mission || isoWeek;
  const dossier = !standalone && extras.dossier && idPattern.test(extras.dossier) ? extras.dossier : undefined;
  const campaign = !standalone && extras.campaign;
  const agent = standalone ? undefined : extras.agent;
  const routes = standalone ? missionAssets : {
    ...assets, ...(dossier || campaign || agent ? { "/mission.js": missionScript } : {})
  };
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
    const selectedDossier = path === "/api/investigation.json" ? dossier : undefined;
    const campaignIndex = campaign && path === "/api/campaign.json";
    const campaignFixture = campaign && path.startsWith("/api/campaign/") && path.endsWith(".json") ?
      campaignRoutes.get(path.slice(4, -5)) : undefined;
    const selectedAgent = path === "/api/agent-results.json" ? agent : undefined;
    if (path === "/api/report.json" || selectedDossier || campaignIndex || campaignFixture || selectedAgent) {
      if (dossier) response.setHeader("X-Chronoguard-Dossier", "available");
      if (campaign) response.setHeader("X-Chronoguard-Campaign", "available");
      if (agent) response.setHeader("X-Chronoguard-Agent", "available");
      response.setHeader("Content-Disposition", "inline; filename=chronoguard-dossier.json");
      try {
        const id = selectedDossier || (isoWeek ? selection.isoWeek : undefined);
        const report = campaignIndex ? await readCampaign() : campaignFixture ? await readCampaignFixture(campaignFixture) :
          selectedAgent ? await inspectMission(selectedAgent.mission, id => snapshot(id, selectedAgent.directory)) :
          id ? inspectIsoWeek(id, await snapshot(id)) :
          mission ? await inspectMission(selection, snapshot) : "detection" in selection ? await load(selection) : null;
        return send(200, JSON.stringify(report), "application/json; charset=utf-8");
      } catch (error) {
        const subject = campaignIndex || campaignFixture ? "campaign" : isoWeek || selectedDossier ? "temporal investigation" : mission || selectedAgent ? "calendar mission" : "detection";
        return send(409, JSON.stringify({ error: error instanceof Unavailable ? `No readable ${subject} snapshot. Check the selection and stop any active writer.` : `The ${subject} evidence is invalid or could not be loaded.` }), "application/json; charset=utf-8");
      }
    }
    const dossierPage = (dossier && path === "/investigation") || (agent && path === "/agent-results") ||
      (campaign && (path === "/campaign" || campaignRoutes.has(path)));
    const asset = dossierPage ? missionAssets["/"] : Object.hasOwn(routes, path) ? routes[path as keyof typeof routes] : undefined;
    if (!asset) return send(404, "Not found.");
    const [file, type] = asset;
    try { return send(200, await readFile(new URL(`./web/${file}`, import.meta.url)), type); }
    catch { return send(500, "Dashboard asset unavailable."); }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { detection: { type: "string" }, repair: { type: "string" }, verification: { type: "string" }, watch: { type: "string" }, "calendar-revision": { type: "string" }, "calendar-mode": { type: "string" }, "iso-week": { type: "string" }, dossier: { type: "string" }, campaign: { type: "boolean" }, "agent-runtime": { type: "string" }, port: { type: "string", default: "4780" }, help: { type: "boolean" } } });
    if (values.help) console.log("node --import tsx src/dashboard/server.ts (--detection ID [--repair ID] [--verification ID] [--watch ID] [--dossier ID] [--campaign] [--calendar-revision FULL_SHA --calendar-mode MODE [--agent-runtime DIRECTORY]] | --calendar-revision FULL_SHA --calendar-mode MODE | --iso-week ID) [--port 4780]");
    else {
      const { detection, repair, verification, watch, "calendar-revision": revision, "calendar-mode": mode } = values;
      const jobIds = [detection, repair, verification, watch];
      let selection: Selection | Mission | IsoWeekSelection;
      let calendar: Mission | undefined;
      if (revision !== undefined || mode !== undefined) {
        if (!revision || !validRevision(revision) || !isMissionMode(mode)) throw new Error();
        calendar = { revision, mode };
      }
      if (values["iso-week"] !== undefined) {
        if (!idPattern.test(values["iso-week"]) || [revision, mode, ...jobIds].some(value => value !== undefined)) throw new Error();
        selection = { isoWeek: values["iso-week"] };
      } else if (calendar && jobIds.every(id => id === undefined)) {
        selection = calendar;
      } else {
        if (!detection || jobIds.some(id => id !== undefined && !idPattern.test(id))) throw new Error();
        selection = { detection, repair, verification, watch };
      }
      const port = /^\d{4,5}$/.test(values.port) ? Number(values.port) : 0;
      if (port < 1024 || port > 65535) throw new Error();
      if (values.dossier !== undefined && (!("detection" in selection) || !idPattern.test(values.dossier))) throw new Error();
      if (values.campaign && !("detection" in selection)) throw new Error();
      const agentDirectory = values["agent-runtime"];
      const agent = "detection" in selection && calendar ? {
        mission: calendar, directory: agentDirectory ? resolve(agentDirectory) : undefined
      } : undefined;
      if (agentDirectory !== undefined && (!agent || !agentDirectory.trim())) throw new Error();
      const server = dashboardServer(port, selection, loadDashboard, { dossier: values.dossier, campaign: values.campaign, agent });
      server.on("error", () => { console.error("ChronoGuard could not bind the loopback listener."); process.exitCode = 1; });
      server.listen(port, "127.0.0.1", () => console.log(`Midnight Bureau: http://127.0.0.1:${port}`));
    }
  } catch { console.error("Select a detection job, calendar mission, or ISO week investigation and a port from 1024–65535. See --help."); process.exitCode = 1; }
}
