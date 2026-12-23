const notice = document.querySelector("#notice");
const evidence = document.querySelector("#evidence");

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function section(title) {
  const block = el("section", undefined, "section");
  block.append(el("h2", title));
  return block;
}

function step(title, turn, decision) {
  const row = el("li");
  row.append(el("h3", title), el("p", decision));
  if (turn) {
    const details = el("details");
    details.append(el("summary", "Omega turn receipt"), el("p", `Agent ${turn.agent} · ${turn.completedAt} · ${turn.activeMs} ms`),
      el("p", `Run ${turn.runId} · Trace ${turn.traceId}`, "meta"), el("p", `Evidence input ${turn.inputFingerprint}`, "meta"));
    row.append(details);
  }
  return row;
}

function observations(report) {
  const block = section("Calendar observations");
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
  block.append(wrap);
  return block;
}

function renderIsoWeek(report) {
  const progress = section(report.investigation ?? "ISO week investigation");
  progress.append(el("p", `${report.status} · ${report.verdict} · ${report.runs} worker start(s)`, "stamp"),
    el("p", "Interactive investigation; deterministic Omega verification. No repair was applied.", "lede"),
    el("p", `Investigation ${report.id} · Trace ${report.traceId}`, "meta"));
  if (report.checkpoint) progress.append(el("p", `Checkpoint ${report.checkpoint.id} · ${report.checkpoint.phase}`, "meta"));
  if (report.resumedFrom) progress.append(el("p", `Resumed from ${report.resumedFrom}`, "meta"));
  const results = section("Baseline and independent candidate verification");
  for (const [label, receipt] of [["Baseline", report.baseline], ["Candidate", report.candidate]]) {
    results.append(el("h3", label));
    if (!receipt) { results.append(el("p", "Not committed")); continue; }
    const { result } = receipt;
    results.append(el("p", `${result.mismatches} mismatches across ${result.cases} cases · ${receipt.at}`),
      el("p", `Stage checkpoint ${receipt.checkpoint} · Oracle ${result.oracleFingerprint}`, "meta"));
    for (const decision of result.decisions ?? []) {
      results.append(el("p", `${decision.rule} · ${decision.verdict}`));
      if (decision.counterexample) {
        const row = decision.counterexample;
        results.append(el("p", `${row.input}: draft ${row.actual ?? "rejected"}; expected ${row.expected ?? "rejected"}.`));
      }
    }
    for (const row of result.observations) {
      results.append(el("p", `${row.input}: observed ${row.actual ?? "rejected"}; expected ${row.expected ?? "rejected"}.`));
    }
  }
  const references = section("Public sources");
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
  evidence.replaceChildren(progress, results, references);
}

function render(report) {
  if (report.mode === "iso-week") { renderIsoWeek(report); return; }
  const held = report.status === "held";
  const fixture = report.mode === "fixture";
  const chain = section("Who did what");
  const list = el("ol", undefined, "watch-list");
  list.append(step("01 / Investigator", report.investigator, report.investigator ?
    `Selected ${report.investigator.probe} as the next probe. Those observations became the reviewer's input.` : "No investigator decision committed."),
  step("02 / Reviewer", report.reviewer, report.reviewer ?
    `Diagnosis: ${report.reviewer.cause}. Proposed rule: ${report.reviewer.rule}.` : "No reviewer decision committed."));
  const check = report.correction;
  const verdict = check ? (check.verdict === "verified" ? "Verified" : "Rejected") : "Not run";
  list.append(step("03 / Independent oracle", null, check ?
    `${verdict}: ${check.cases} cases, ${check.heldOut} held out, ${check.reproduced} original failures, ${check.controls} controls, ${check.failures} candidate mismatches.` :
    "No supported correction to verify."));
  chain.append(list);
  if (check) {
    chain.append(el("p", `Verification fingerprint ${check.evidence}`, "meta"));
    if (check.firstFailure) chain.append(el("p", `Counterexample: ${check.firstFailure.startedAt} + ${check.firstFailure.months} months; candidate ${check.firstFailure.candidate}, expected ${check.firstFailure.expected}.`, "warning"));
  }
  const quality = section("Repository quality gate");
  quality.append(el("p", report.sonar.status === "available" ?
    `SonarQube Cloud: ${report.sonar.evidence.qualityGate}. Operator-imported repository evidence; not independently authenticated.` :
    `SonarQube Cloud: ${report.sonar.status}. No passing gate established for this revision.`));
  const local = report.mode === "local" || report.mode === "local-3b";
  const source = fixture ? "Fixture · Omega runtime, scripted decisions" : local ? `Local Qwen2.5 ${report.mode === "local-3b" ? "3B" : "7B"} · Omega runtime via Ollama` : "Live pilot ledger · read only";
  const heldDetail = local ? "Local-only turn held. No replay." : "The local reservation does not establish HTTP dispatch or provider billing. No replay.";
  evidence.replaceChildren(el("p", source, "eyebrow"),
    el("p", held ? `Held at ${report.reserved}. ${heldDetail}` :
      report.status === "at-handoff" ? "At handoff · investigator committed; review pending." : `Review committed · correction ${verdict.toLowerCase()}.`, "stamp"),
    el("p", `Revision ${report.revision} · ${report.reservations} local turn reservation(s)`, "meta"),
    el("p", "Receipts come from the saved checkpoint. This build recomputes the observations and oracle verdict without invoking agents. No source changes were applied.", "lede"),
    chain, observations(report), quality);
}

try {
  const response = await fetch("/api/report.json");
  const report = await response.json();
  if (!response.ok) notice.textContent = report.error ?? "The mission evidence is unavailable.";
  else {
    render(report);
    notice.textContent = "";
  }
} catch {
  notice.textContent = "The mission evidence could not be displayed.";
}
