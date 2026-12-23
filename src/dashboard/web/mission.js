const notice = document.querySelector("#notice");
const evidence = document.querySelector("#evidence");
const caseTitle = document.querySelector("#case-title");
const clock = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const count = new Intl.NumberFormat("en");

function formatTime(timestamp) {
  return `${clock.format(new Date(timestamp))} UTC`;
}

function setTitle(title) {
  caseTitle.textContent = title;
  document.title = `${title} — ChronoGuard`;
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function section(title) {
  const block = el("section", undefined, "case-panel");
  block.append(el("h2", title));
  return block;
}

function turnEvidence(turn) {
  if (!turn) return null;
  return disclosure("Omega turn receipt", el("p", `Agent ${turn.agent} · ${turn.completedAt} · ${turn.activeMs} ms`),
    el("p", `Run ${turn.runId} · Trace ${turn.traceId}`, "meta"), el("p", `Evidence input ${turn.inputFingerprint}`, "meta"));
}

function observations(report) {
  const wrap = el("div", undefined, "table-wrap");
  wrap.tabIndex = 0;
  wrap.setAttribute("aria-label", "Calendar observations table");
  const table = el("table");
  const header = table.createTHead().insertRow();
  for (const label of ["Stage", "Start (UTC)", "Months", "Observed", "Expected", "Result"]) {
    const cell = el("th", label);
    cell.scope = "col";
    header.append(cell);
  }
  const body = table.createTBody();
  for (const [label, rows] of [["Baseline", report.baseline], ["Follow-up", report.followUp]]) {
    for (const row of rows) {
      const pass = row.actual === row.expected;
      const tr = body.insertRow();
      for (const value of [label, row.startedAt, row.months, row.actual, row.expected]) tr.append(el("td", value));
      tr.append(el("td", pass ? "Control passed" : "Mismatch", pass ? "good" : "warning"));
    }
  }
  wrap.append(table);
  return disclosure("Saved calendar observations", wrap);
}

function disclosure(title, ...children) {
  const details = el("details", undefined, "case-details");
  details.append(el("summary", title), ...children);
  return details;
}

function badge(label, tone = "neutral") {
  return el("span", label, `case-badge case-${tone}`);
}

function outcome(verdict) {
  return verdict === "verified" ? ["Verified", "positive"] : verdict === "rejected" ? ["Rejected", "negative"] : ["Pending", "neutral"];
}

function comparison(baseline, candidate, verdict) {
  const sectionNode = section("Baseline vs. candidate");
  const cards = el("div", undefined, "case-metrics");
  for (const [title, data, state] of [
    ["Baseline", baseline, baseline ? baseline.mismatches ? ["Defect reproduced", "negative"] : ["No mismatches", "neutral"] : ["Pending", "neutral"]],
    ["Candidate", candidate, outcome(verdict)]
  ]) {
    const card = el("div", undefined, "case-metric");
    const header = el("div", undefined, "case-card-heading");
    header.append(el("h3", title), badge(...state));
    card.append(header);
    if (data) {
      card.append(el("p", count.format(data.mismatches), "case-number"),
        el("p", `Mismatches across ${count.format(data.cases)} ${data.cases === 1 ? "case" : "cases"}`, "case-muted"));
    } else card.append(el("p", "No saved result yet.", "case-muted"));
    cards.append(card);
  }
  sectionNode.append(cards);
  return sectionNode;
}

const observed = value => value ?? "Input rejected";

function example(row, actualLabel) {
  const values = el("dl", undefined, "case-values");
  for (const [label, value] of [["Case", row.input], [actualLabel, observed(row.actual)], ["Expected", observed(row.expected)]]) {
    const pair = el("div");
    pair.append(el("dt", label), el("dd", value));
    values.append(pair);
  }
  return values;
}

function temporalDefect(report, fixture) {
  const block = section("What went wrong");
  if (fixture?.input) {
    block.append(el("p", fixture.baseline && fixture.baseline.actual !== fixture.baseline.expected ?
      "In this saved example, the original rule gave a different result from the independent expectation." :
      "The loaded receipt does not establish a baseline mismatch for this fixture."));
    if (fixture.baseline) block.append(example(fixture.baseline, "Original result"));
    if (fixture.candidate) block.append(example(fixture.candidate, "Candidate result"));
    return block;
  }
  const failure = report.baseline?.result.observations.find(row => row.actual !== row.expected);
  const explanations = {
    "Temporal reliability": "A calendar rule can give the wrong answer at a month boundary, an ISO week-year boundary, or when local clocks change. The baseline checks those rules against saved expectations.",
    "Lord Howe transition investigation": "Lord Howe changes its clocks by 30 minutes. Treating the shift as a full hour can miss valid scheduled times.",
    "Lord Howe daily duplicate investigation": "When clocks move backward, the same local time can occur twice and trigger a daily job twice. When clocks jump forward, the scheduled time can be skipped entirely."
  };
  block.append(el("p", report.baseline?.result.mismatches > 0 ?
    (!report.investigation ? "Some years have only 52 ISO weeks. The baseline accepted a week 53 that did not exist instead of rejecting it." :
      (Object.hasOwn(explanations, report.investigation) ? explanations[report.investigation] : "The original rule produced a different result from the independent check. The saved case below shows the discrepancy.")) :
    report.baseline ? "The saved baseline did not reproduce a mismatch." : "No baseline result has been saved yet."));
  if (failure) block.append(example(failure, "Original result"));
  return block;
}

function timeline(events) {
  const block = section("Investigation timeline");
  block.classList.add("case-half");
  const list = el("ol", undefined, "case-timeline");
  for (const [title, detail, timestamp, state, extra] of events) {
    const item = el("li");
    const heading = el("div", undefined, "case-card-heading");
    heading.append(el("h3", title), badge(...state));
    item.append(heading, el("p", detail));
    if (timestamp) {
      const time = el("time", formatTime(timestamp));
      time.dateTime = timestamp;
      item.append(time);
    }
    if (extra) item.append(extra);
    list.append(item);
  }
  block.append(list);
  return block;
}

function correctionStates(report, fixture) {
  const block = section("Correction decisions");
  block.classList.add("case-half");
  if (fixture?.explanation) {
    const rule = el("div", undefined, "case-decision");
    rule.append(el("h3", "Rule for this fixture"), el("p", fixture.explanation));
    block.append(rule);
  }
  const decisions = report.candidate?.result.decisions ?? [];
  for (const decision of decisions) {
    const row = el("div", undefined, "case-decision");
    const state = decision.verdict === "rejected" ? ["Rejected draft", "negative"] :
      decision.verdict === "checked" ? ["Checked rule", "neutral"] : ["Inconclusive", "neutral"];
    const heading = el("div", undefined, "case-card-heading");
    heading.append(el("h3", decision.rule), badge(...state));
    row.append(heading);
    if (decision.counterexample) {
      row.append(el("p", "This example showed why the draft could not pass."), example(decision.counterexample, "Draft result"));
    } else if (state[0] === "Inconclusive") row.append(el("p", "The recorded control did not rule out this draft."));
    block.append(row);
  }
  const final = el("div", undefined, "case-decision");
  const heading = el("div", undefined, "case-card-heading");
  heading.append(el("h3", "Final candidate"), badge(...outcome(report.verdict)));
  final.append(heading, el("p", report.verdict === "verified" ?
    "The final candidate had no mismatches against the same independent check that reproduced the baseline defect." :
    report.verdict === "rejected" ? "The completed run did not satisfy the verification criteria." : "A final verification decision has not been saved."));
  block.append(final);
  return block;
}

function technicalEvidence(report) {
  const identifiers = [
    `Investigation: ${report.id}`, `Trace: ${report.traceId}`,
    ...(report.checkpoint ? [`Checkpoint: ${report.checkpoint.id} · ${report.checkpoint.phase}`] : []),
    ...(report.resumedFrom ? [`Resumed from: ${report.resumedFrom}`] : [])
  ].map(line => el("p", line, "meta"));
  const receipts = [];
  for (const [label, receipt] of [["Baseline", report.baseline], ["Candidate", report.candidate]]) {
    if (!receipt) continue;
    const rows = el("div", undefined, "case-observations");
    for (const row of receipt.result.observations) rows.append(example(row, "Observed"));
    receipts.push(disclosure(`${label} receipt and saved observations`,
      el("p", `${receipt.at} · Stage checkpoint: ${receipt.checkpoint}`, "meta"),
      el("p", `Oracle fingerprint: ${receipt.result.oracleFingerprint}`, "meta"), rows));
  }
  return disclosure("Technical evidence and runtime receipts", ...identifiers, ...receipts);
}

const campaignFamilies = { calendar: "Calendar arithmetic", billing: "Recurring billing", scheduling: "Scheduling", timezone: "Timezones", parsing: "Date parsing" };

function fixtureOutcome(status) {
  if (status === "not-established") return ["Fixture not established", "neutral"];
  if (status === "invalid") return ["Invalid receipt", "negative"];
  if (status === "unavailable") return ["Receipt unavailable", "neutral"];
  return outcome(status);
}

function renderCampaign(report) {
  setTitle("Temporal fixture campaign");
  const scopes = section("What counts as verified");
  scopes.append(el("p", `${count.format(report.verified)} of ${count.format(report.total)} fixtures have verified saved results in this checkout.`),
    el("p", "Omega used deterministic checks against independent expectations. These are synthetic reproductions, not upstream verification, model decisions, or deployed fixes. Four fixtures share one workflow; their dossier metrics are workflow totals."));
  const families = el("div", undefined, "case-campaign-index");
  for (const [key, title] of Object.entries(campaignFamilies)) {
    const cases = report.cases.filter(item => item.family === key);
    const group = section(`${title} · ${cases.length}`);
    const list = el("ul", undefined, "case-campaign-list");
    for (const item of cases) {
      const row = el("li");
      const link = el("a", item.title);
      link.href = `/campaign/${item.key}`;
      row.append(link, badge(...fixtureOutcome(item.status)));
      list.append(row);
    }
    group.append(list);
    families.append(group);
  }
  evidence.replaceChildren(scopes, families);
}

function renderIsoWeek(report, fixture) {
  setTitle(fixture?.title ?? (report.investigation === "Temporal reliability" ? "Temporal reliability investigation" : report.investigation ?? "ISO week investigation"));
  const status = report.status === "completed" ? "Investigation complete" : report.status === "interrupted" ? "Worker interrupted" : "Investigation in progress";
  const overview = el("div", undefined, "case-overview");
  overview.append(badge(status), el("p", "Deterministic verification in Omega using saved fixture evidence. No repair was applied."));
  if (fixture) overview.append(badge(...fixtureOutcome(fixture.status)));
  if (fixture?.shared) overview.append(el("p", "This fixture shares a workflow with three others. The metric cards, timeline and correction decisions describe that whole workflow; the defect examples below are specific to this fixture."));
  const events = [
    ["Reproduce the defect", report.baseline ? "Ran the original rule against independently calculated expectations." : "No baseline receipt has been saved.",
      report.baseline?.at, report.baseline ? ["Recorded", "neutral"] : ["Pending", "neutral"]]
  ];
  if (report.resumedFrom) events.push(["Resume from checkpoint", "The worker continued from saved progress.", null, ["Resumed", "neutral"]]);
  const rejected = (report.candidate?.result.decisions ?? []).filter(decision => decision.verdict === "rejected").length;
  if (rejected) events.push(["Reject a draft", `${rejected} ${rejected === 1 ? "draft failed" : "drafts failed"} on a recorded counterexample.`, null, ["Rejected", "negative"]]);
  events.push(["Independent candidate verification", report.candidate ? "Compared the final rule with the independent expectations." : "No candidate receipt has been saved.",
    report.candidate?.at, outcome(report.verdict)]);
  const references = section(fixture?.shared ? "Public sources for the shared workflow" : "Public sources");
  const list = el("ul");
  for (const source of report.citations) {
    const row = el("li");
    for (const [text, url] of [[`${source.project} report`, source.issue], ...(source.documentation === source.issue ? [] : [["Supporting reference", source.documentation]])]) {
      const link = el("a", text);
      link.href = url;
      row.append(link, document.createTextNode(" "));
    }
    list.append(row);
  }
  references.append(list);
  evidence.replaceChildren(overview, comparison(report.baseline?.result, report.candidate?.result, report.verdict),
    temporalDefect(report, fixture), timeline(events), correctionStates(report, fixture), technicalEvidence(report), references);
}

function render(report) {
  if (report.mode === "iso-week") { renderIsoWeek(report); return; }
  setTitle("UTC billing renewal investigation");
  const { investigator, reviewer, correction: check } = report;
  const local = report.mode === "local" || report.mode === "local-3b";
  const source = report.mode === "fixture" ? "Scripted Omega fixture" : local ? `Local Qwen2.5 ${report.mode === "local-3b" ? "3B" : "7B"} via Ollama` : "Read-only live pilot ledger";
  const held = report.status === "held";
  const overview = el("div", undefined, "case-overview");
  overview.append(badge(held ? "Turn held" : reviewer ? "Review recorded" : "Review pending"),
    el("p", `${source}. This is a separate calendar mission, not part of the 30-fixture campaign. Agent decisions come from saved turns; the independent check is recomputed without invoking a model. No repair was applied.`));
  if (held) overview.append(el("p", local ? "The local turn was held and was not replayed." : "The reservation does not establish a provider request or charge. The turn was not replayed."));

  const committed = turn => turn ? ["Recorded", "neutral"] : ["Pending", "neutral"];
  const probes = { "leap-february": "February in a leap year", "non-leap-century": "February in a non-leap century year", "year-rollover": "a renewal across New Year" };
  const rules = { "clamp-target-month": "use the last valid day of the target month when needed", "roll-over": "carry overflow days into the following month", "always-day-28": "always use the 28th day" };
  const chain = timeline([
    ["Investigator", investigator ? `Selected ${probes[investigator.probe]} as the next check.` : "No investigator decision was saved.", investigator?.completedAt, committed(investigator), turnEvidence(investigator)],
    ["Reviewer", reviewer ? (report.rootCause ? "Identified a date rolling into the next UTC month." : "The saved evidence did not establish a cause to verify.") : "No reviewer decision was saved.", reviewer?.completedAt, committed(reviewer), turnEvidence(reviewer)],
    ["Independent oracle", check ? `Checked ${count.format(check.cases)} cases, including ${count.format(check.heldOut)} held out from the investigation.` : "No supported correction was available to check.", null, outcome(check?.verdict)]
  ]);
  const rows = [...report.baseline, ...report.followUp];
  const failures = rows.filter(row => row.actual !== row.expected);
  const defect = section("What went wrong");
  defect.append(el("p", report.rootCause ? "If the target month is shorter, the original renewal rule can roll the date into the following month instead of staying within the intended month." :
    failures.length ? "The original rule returned a different renewal date from the expected one. The cause has not been verified." : "No date mismatch appears in the saved observations."));
  if (failures.length) {
    const row = failures[0];
    defect.append(example({ ...row, input: `${row.startedAt.slice(0, 10)} + ${row.months} months (UTC)` }, "Original result"));
  }
  const correction = section("Correction decision");
  correction.classList.add("case-half");
  correction.append(badge(...outcome(check?.verdict)), el("p", reviewer ? `The reviewer proposed this rule: ${rules[reviewer.rule]}.` : "No correction has been proposed."));
  if (check?.firstFailure) {
    const row = check.firstFailure;
    correction.append(example({ input: `${row.startedAt.slice(0, 10)} + ${row.months} months (UTC)`, actual: row.candidate, expected: row.expected }, "Candidate result"));
  }
  const quality = disclosure("Repository quality gate", el("p", report.sonar.status === "available" ?
    `SonarQube Cloud: ${report.sonar.evidence.qualityGate}. Operator-imported repository evidence; not independently authenticated.` :
    `SonarQube Cloud: ${report.sonar.status}. No passing gate established for this revision.`));
  const technical = disclosure("Technical evidence and runtime receipts",
    el("p", `Revision ${report.revision} · ${report.reservations} local turn reservation(s)`, "meta"),
    ...(check ? [el("p", `Verification fingerprint ${check.evidence} · ${check.reproduced} original failures · ${check.controls} controls`, "meta")] : []),
    observations(report), quality);
  const metrics = comparison({ mismatches: failures.length, cases: rows.length }, check && { mismatches: check.failures, cases: check.cases }, check?.verdict);
  metrics.append(el("p", "The baseline summarizes the saved observations. Candidate verification uses a separate test set.", "case-muted case-metric-note"));
  evidence.replaceChildren(overview, metrics, defect, chain, correction, technical);
}

try {
  const path = location.pathname;
  const integrated = path !== "/";
  const campaign = path === "/campaign" || path.startsWith("/campaign/");
  const endpoint = integrated ? `/api${path}.json` : "/api/report.json";
  if (campaign) setTitle(path === "/campaign" ? "Temporal fixture campaign" : "Campaign fixture");
  if (path === "/agent-results") {
    setTitle("Recorded agent results");
    document.querySelector("#case-kicker").textContent = "ChronoGuard / Recorded agent results";
  }
  document.querySelector("#headquarters-link").hidden = !integrated;
  document.querySelector("#campaign-back").hidden = !path.startsWith("/campaign/");
  document.querySelector("#evidence-link").href = endpoint;
  const response = await fetch(endpoint, { redirect: "error" });
  const report = await response.json();
  if (!response.ok) notice.textContent = report.error ?? "The investigation evidence is unavailable.";
  else {
    if (report.mode === "campaign") renderCampaign(report);
    else if (report.mode === "campaign-fixture") {
      document.querySelector("#case-kicker").textContent = `Temporal campaign / ${campaignFamilies[report.fixture.family]}`;
      if (report.report) renderIsoWeek(report.report, report.fixture);
      else {
        setTitle(report.fixture.title);
        evidence.replaceChildren(el("p", "No readable saved receipt is available. No evidence was regenerated."));
      }
    } else render(report);
    notice.textContent = "";
  }
} catch {
  notice.textContent = "The mission evidence could not be displayed.";
}
