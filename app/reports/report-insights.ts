import { billingMonthOffset } from "./report-catalog";
import { getReportView } from "./report-views";
import type { Cell, ChartPoint, Item, ReportInput, ReportResult, Sources } from "./report-data";

export const insightIds = new Set(["cost-recovery", "utility-anomaly", "meter-health", "energy-intensity", "budget-forecast"]);
type Helpers = {
  monthForId: (id: unknown) => string;
  monthRange: (start: string, end: string) => string[];
  meterReading: (row: Item) => number | null;
};
const str = (v: unknown) => String(v ?? "").trim();
const upper = (v: unknown) => str(v).toUpperCase();
const number = (v: unknown): number | null => (typeof v === "number" || typeof v === "string" && v.trim() !== "") && Number.isFinite(Number(v)) ? Number(v) : null;
const rounded = (v: number, digits = 2) => Math.round(v * 10 ** digits) / 10 ** digits;
// A missing component is not zero, even when other components exist.
const completeSum = (values: (number | null)[]): number | null => values.length && values.every(v => v !== null) ? values.reduce<number>((s, v) => s + v!, 0) : null;
const unavailable = "\u2014";
const fmt = (v: number | null, digits = 2) => v === null ? unavailable : v.toLocaleString("en-US", { maximumFractionDigits: digits });
const dollars = (v: number | null) => v === null ? unavailable : v.toLocaleString("en-US", { style: "currency", currency: "USD" });
const percent = (v: number | null) => v === null ? unavailable : `${fmt(v)}%`;
const ratio = (numerator: number | null, denominator: number | null) => numerator !== null && denominator !== null && denominator > 0 ? rounded(numerator / denominator * 100) : null;
const point = (label: string, value: number | null): ChartPoint => ({ label, value });
const top = (points: ChartPoint[]) => points.filter(p => p.value !== null).sort((a, b) => (b.value ?? 0) - (a.value ?? 0)).slice(0, 8);
function group<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) { const k = key(item), list = groups.get(k); if (list) list.push(item); else groups.set(k, [item]); }
  return groups;
}
const units: Record<string, string> = { EL: "KWH", NG: "MMBTU", PW: "KGAL", SS: "KGAL" };
const excludedPump = (r: Item) => ["PW_PUMPING", "SS_PUMPING"].includes(upper(r.AllocationSource));
const rpId = (r: Item) => str(r.LogicalMonthlyRPID) || str(r.MonthlyRPID) || str(r.LegacyRPID);

export function buildInsightReport(input: ReportInput, sources: Sources, helpers: Helpers): ReportResult {
  const { report, start, end, commodity } = input;
  const { monthForId, monthRange, meterReading } = helpers;
  const view = getReportView(report), months = monthRange(start, end);
  const notes: string[] = [], rows: Cell[][] = [];
  let metrics = view.metrics.map(() => unavailable), charts: ChartPoint[][] = view.charts.map(() => []), source = "", draft = false;
  const missingMonths = (sources.missingMonths ?? []).filter(m => m >= start && m <= end);
  const within = (r: Item) => { const m = monthForId(r.billing_period_id); return m >= start && m <= end; };

  if (report.id === "cost-recovery") {
    source = "Frozen cost-recovery summaries from active saved bills";
    notes.push("Uses the same saved utility-group recovery control as Billing, including its purchased-water/sewer treatment. Calculated recovery includes CE-absorbed costs; customer recovery compares saved customer charges with invoice cost, not cash collected. Missing historical amounts are not inferred.");
    const items = sources.records.filter(r => r.RecordType === "BILL_METADATA" && within(r) && Array.isArray(r.CostRecovery));
    type Recovery = { month: string; group: string; utility: string; invoice: number | null; customer: number | null; ce: number | null; calculated: number | null; difference: number | null; status: string };
    const values: Recovery[] = items.flatMap(r => (r.CostRecovery as Item[]).filter(v => v && typeof v === "object" && str(v.utilityGroup) && str(v.utilitySystem)).map(v => ({ month: monthForId(r.billing_period_id), group: str(v.utilityGroup), utility: str(v.utilitySystem), invoice: number(v.invoiceCost), customer: number(v.customerBilling), ce: number(v.ceAbsorbed), calculated: number(v.calculatedBilling), difference: number(v.difference), status: str(v.status) || "Unavailable" })));
    values.sort((a, b) => a.month.localeCompare(b.month) || a.group.localeCompare(b.group) || a.utility.localeCompare(b.utility));
    for (const v of values) rows.push([v.month, v.group, v.utility, v.invoice, v.customer, v.ce, v.calculated, v.difference, ratio(v.calculated, v.invoice), ratio(v.customer, v.invoice), v.status]);
    const total = (vs: Recovery[], key: "invoice" | "customer" | "ce" | "calculated") => completeSum(vs.map(v => v[key]));
    if (values.length) {
      metrics = [dollars(total(values, "invoice")), dollars(total(values, "customer")), dollars(total(values, "ce")), percent(ratio(total(values, "calculated"), total(values, "invoice")))];
      charts = [months.map(m => { const vs = values.filter(v => v.month === m); return point(m, ratio(total(vs, "calculated"), total(vs, "invoice"))); }), top([...group(values, v => v.utility)].map(([u, vs]) => point(u, total(vs, "invoice"))))];
    }
    for(const m of months) if(!values.some(v=>v.month===m)&&!missingMonths.includes(m)) missingMonths.push(m);
    notes.push("Summary totals cover only months with available saved recovery records. Older bills without recovery metadata cannot be reconstructed from today's invoices.");

  } else if (report.id === "utility-anomaly") {
    source = "Usable monthly meter readings and saved building reconciliation allocations";
    notes.push("Review flag: usage at least 50% above or below the mean of the preceding three consecutive calendar months, with all four observations available and a positive baseline. Zero actual usage may flag a drop; missing, excluded, negative or incompatible-unit readings are not coerced to zero. This is a screening threshold, not proof of a leak, fault or fraud.", "Building results include reconciled metered and estimated consumption, excluding plant pumping electricity. Meter and building results overlap; do not add their usage totals.");
    type Observation = { kind: string; id: string; facility: string; month: string; consumption: number | null };
    const registry = new Map((sources.meters ?? []).map(r => [str(r.meterid), r]));
    const earliest = billingMonthOffset(end, -3);
    const meterRows = sources.records.filter(r => upper(r.utility_type_cd || registry.get(str(r.meterid))?.utility_type_cd) === commodity && str(r.meterid));
    const meterObs: Observation[] = meterRows.map(r => { const v = meterReading(r); return { kind: "Meter", id: str(r.meterid), facility: str(r.facility_nbr) || str(registry.get(str(r.meterid))?.facility_nbr), month: monthForId(r.billing_period_id), consumption: v === null || v < 0 ? null : commodity === "NG" ? v * .001031 : v }; });
    const buildingRows = (sources.reconciliation ?? []).filter(r => r.RecordType === "ALLOCATION" && upper(r.UtilityType) === commodity && !excludedPump(r) && str(r.FacilityNumber));
    const buildingObs: Observation[] = [...group(buildingRows, r => JSON.stringify([str(r.FacilityNumber), monthForId(r.billing_period_id)]))].map(([, rs]) => ({ kind: "Building", id: str(rs[0].FacilityNumber), facility: str(rs[0].FacilityNumber), month: monthForId(rs[0].billing_period_id), consumption: completeSum(rs.map(r => { const v = number(r.AllocatedTotalConsumption); return upper(r.ConsumptionUM) === units[commodity] && v !== null && v >= 0 ? v : null; })) }));
    const observations = [...meterObs, ...buildingObs].filter(o => o.month >= earliest && o.month <= end);
    let evaluated = 0, insufficient = 0, spikes = 0, drops = 0;
    const flags: { row: Cell[]; kind: string; label: string; delta: number }[] = [];
    for (const [, os] of group(observations, o => JSON.stringify([o.kind, o.id]))) {
      const byMonth = group(os, o => o.month);
      const lookup = (m: string) => { const entries = byMonth.get(m); return entries?.length === 1 ? entries[0].consumption : null; };
      const current = lookup(end), historical = completeSum([1, 2, 3].map(offset => lookup(billingMonthOffset(end, -offset))));
      if (current === null || historical === null || historical <= 0) { insufficient++; continue; }
      evaluated++;
      const average = historical / 3, delta = (current - average) / average * 100;
      if (Math.abs(delta) < 50) continue;
      const o = byMonth.get(end)![0], flag = delta >= 50 ? "Spike" : "Drop";
      if (flag === "Spike") spikes++; else drops++;
      flags.push({ kind: o.kind, label: `${o.kind} ${o.id}`, delta, row: [o.kind, o.id, o.facility, end, commodity, units[commodity], rounded(current, 6), rounded(average, 6), rounded(delta), flag] });
    }
    flags.sort((a,b) => Math.abs(b.delta) - Math.abs(a.delta)); rows.push(...flags.map(f => f.row));
    if (observations.length) {
      metrics = [fmt(evaluated), fmt(spikes), fmt(drops), fmt(insufficient)];
      charts = [["Meter", "Building"].map(kind => point(kind, flags.filter(f=>f.kind===kind).length)), top(flags.map(f => point(f.label, rounded(Math.abs(f.delta)))))];
      if (!flags.length) notes.push(evaluated ? "No evaluated entities met the flag threshold." : "No entities had a complete positive three-month comparison baseline.");
    }

  } else if (report.id === "meter-health") {
    source = "Selected-period meter readings and current meter registry";
    notes.push("Missing means no reading row was recorded for a selected calendar month; it does not prove a meter was installed or expected to report then. Registry membership is current, not historical. Excluded rows include intentionally unused, pending, quarantined or otherwise unusable readings; these are review indicators, not hardware diagnoses.", "Corrections count rows with an adjustment or a recorded correction rule. A zero streak counts consecutive usable zero-consumption months ending in the selected through-month; gaps and excluded readings break the streak.");
    const registry = new Map((sources.meters ?? []).map(r => [str(r.meterid), r]));
    const records = sources.records.filter(r => within(r) && str(r.meterid) && upper(r.utility_type_cd || registry.get(str(r.meterid))?.utility_type_cd) === commodity);
    const grouped = group(records, r => str(r.meterid));
    const ids = new Set([...grouped.keys(), ...[...registry].filter(([, r]) => upper(r.utility_type_cd) === commodity).map(([id]) => id).filter(Boolean)]);
    let latestMissing = 0, excludedMeters = 0, zeroMeters = 0;
    const statuses = new Map<string, number>(), usableByMonth = new Map<string, number>();
    for (const id of [...ids].sort((a,b) => a.localeCompare(b,undefined,{numeric:true}))) {
      const rs = grouped.get(id) ?? [], byMonth = group(rs, r => monthForId(r.billing_period_id));
      const usageFor = (m: string) => { const items = byMonth.get(m); return items?.length === 1 ? meterReading(items[0]) : null; };
      const usableMonths = months.filter(m => usageFor(m) !== null);
      for (const m of usableMonths) usableByMonth.set(m, (usableByMonth.get(m) ?? 0) + 1);
      const excluded = byMonth.size - usableMonths.length, missing = months.length - byMonth.size;
      const corrected = [...byMonth.values()].filter(items => items.some(r => number(r.adjusted_consumption) !== null || !!str(r.meter_correction_rule_cd))).length;
      let streak = 0;
      for (const m of [...months].reverse()) { if (usageFor(m) !== 0) break; streak++; }
      const latestRow = byMonth.get(end)?.[0], latest = usageFor(end), registryRow = registry.get(id);
      if (!latestRow) latestMissing++; if (excluded) excludedMeters++; if (streak >= 3) zeroMeters++;
      const status = !rs.length ? "No rows in period" : !latestRow ? "Latest row missing" : latest === null ? "Latest reading excluded" : streak >= 3 ? "Repeated zero usage" : excluded ? "Historical exclusions" : missing ? "Historical gaps" : corrected ? "Correction recorded" : "No flags";
      statuses.set(status, (statuses.get(status) ?? 0) + 1);
      rows.push([id, str(latestRow?.facility_nbr) || str([...rs].sort((a,b)=>monthForId(b.billing_period_id).localeCompare(monthForId(a.billing_period_id)))[0]?.facility_nbr) || str(registryRow?.facility_nbr), registryRow ? "Yes" : "Not found", byMonth.size, usableMonths.length, missing, excluded, corrected, units[commodity], latest === null ? null : commodity === "NG" ? rounded(latest * .001031, 6) : latest, streak, status]);
    }
    if (ids.size) {
      metrics = [fmt(ids.size), fmt(latestMissing), fmt(excludedMeters), fmt(zeroMeters)];
      charts = [months.map(m => point(m, records.some(r => monthForId(r.billing_period_id) === m) ? usableByMonth.get(m) ?? 0 : null)), [...statuses].map(([status, n]) => point(status, n))];
    }
    notes.push(`Latest usable consumption unit: ${units[commodity]}.`);

  } else if (report.id === "energy-intensity") {
    source = "Saved electric and natural gas reconciliation allocations and RP floor areas";
    notes.push("Monthly allocated site energy intensity, not annual or whole-building certified EUI. Electric kWh × 3.412141633 kBtu and natural gas MMBtu × 1,000 kBtu; excludes separate plant pumping electricity. Area is the union of represented physical RP record IDs, counted once across all allocation lines and both energy sources. Missing gas/electric allocations are not assumed to mean zero energy service.", "Only buildings with valid canonical energy quantities and consistent positive area for every represented RP record are scored. Including estimated/nonmetered allocations and using only represented RP area can affect comparisons; review the energy coverage column.");
    const records = sources.records.filter(r => within(r) && r.RecordType === "ALLOCATION" && ["EL", "NG"].includes(upper(r.UtilityType)) && !excludedPump(r) && str(r.FacilityNumber));
    type Eui = { facility: string; month: string; el: number | null; ng: number | null; energy: number | null; area: number | null; eui: number | null; coverage: string; status: string };
    const entries: Eui[] = [...group(records, r => JSON.stringify([monthForId(r.billing_period_id),str(r.FacilityNumber)]))].map(([, rs]) => {
      const elRows=rs.filter(r=>upper(r.UtilityType)==="EL"), ngRows=rs.filter(r=>upper(r.UtilityType)==="NG");
      const measure = (items: Item[], unit: string) => completeSum(items.map(r => { const v = number(r.AllocatedTotalConsumption); return upper(r.ConsumptionUM) === unit && v !== null && v >= 0 ? v : null; }));
      const el=measure(elRows,"KWH"), ng=measure(ngRows,"MMBTU");
      const energy = (elRows.length && el===null || ngRows.length && ng===null) ? null : (el??0)*3.412141633+(ng??0)*1000;
      const areas = new Map<string, number>(); let validArea=true;
      for (const r of rs) { const id=rpId(r), area=number(r.AreaSF); if(!id||area===null||area<=0||areas.has(id)&&areas.get(id)!==area) { validArea=false; continue; } areas.set(id,area); }
      const area=validArea?completeSum([...areas.values()]):null;
      const eui=energy!==null&&area!==null&&area>0?energy/area:null;
      const coverage=elRows.length&&ngRows.length?"Electric + gas":elRows.length?"Electric only":"Gas only";
      return {facility:str(rs[0].FacilityNumber),month:monthForId(rs[0].billing_period_id),el,ng,energy,area,eui,coverage,status:eui===null?energy===null?"Invalid/missing energy":"Invalid/missing RP area":"Scored"};
    });
    entries.sort((a,b)=>(b.eui??-1)-(a.eui??-1));
    rows.push(...entries.map(e=>[e.month,e.facility,e.el,e.ng,e.energy===null?null:rounded(e.energy),e.area,e.eui===null?null:rounded(e.eui,4),e.coverage,e.status]));
    if(entries.length){
      const scored=entries.filter(e=>e.eui!==null), area=completeSum(scored.map(e=>e.area)), scoredEnergy=completeSum(scored.map(e=>e.energy));
      metrics=[fmt(completeSum(entries.map(e=>e.energy))),fmt(area),fmt(scoredEnergy!==null&&area!==null&&area>0?scoredEnergy/area:null,4),fmt(scored.length)];
      const utilityEnergy=(key:"el"|"ng", label:string, factor:number)=> {const relevant=entries.filter(e=>e.coverage.includes("+")||e.coverage===(key==="el"?"Electric only":"Gas only"));const v=completeSum(relevant.map(e=>e[key]));return point(label,v===null?null:rounded(v*factor));};
      charts=[top(scored.map(e=>point(e.facility,rounded(e.eui!,4)))),[utilityEnergy("el","Electric",3.412141633),utilityEnergy("ng","Natural gas",1000)]];
    }

  } else if (report.id === "budget-forecast") {
    source = "Recorded utility invoice charges; seasonal baseline estimate";
    draft = true;
    notes.push("Planning estimate only, not a budget approval or actual future invoice. The forecast repeats the recorded total from the same calendar month one year earlier for the next twelve months, with no assumed rate increase, weather adjustment or growth. All recorded invoice commodities and service charges are included.", "A baseline month with no invoice rows or any invalid/missing charge has no forecast. The presence of invoice rows does not prove all expected invoices were submitted; verify completeness before using the estimate. Annual totals and monthly average require all twelve baseline months.");
    const grouped = group(sources.records.filter(within), r => monthForId(r.billing_period_id));
    const total = (m:string) => {const v=completeSum((grouped.get(m)??[]).map(r=>number(r.charge)));return v===null?null:rounded(v);};
    const baseline=Array.from({length:12},(_,i)=>billingMonthOffset(end,i-11));
    const projection=baseline.map(m=>({month:billingMonthOffset(m,12),baseline:m,amount:total(m),count:grouped.get(m)?.length??0}));
    if (grouped.size) {
      for(const p of projection) rows.push([p.month,p.baseline,p.count,p.amount,p.amount,p.amount===null?"Unavailable":"Estimate"]);
      const total12=completeSum(projection.map(p=>p.amount)), available=projection.filter(p=>p.amount!==null).length;
      metrics=[dollars(total12),dollars(total12),dollars(total12===null?null:total12/12),fmt(available)];
      charts=[months.map(m=>point(m,total(m))),projection.map(p=>point(p.month,p.amount))];
    }
    for(const m of months) if(!grouped.has(m)&&!missingMonths.includes(m)) missingMonths.push(m);
  }

  if(missingMonths.length) notes.push(`No matching source records for ${missingMonths.sort().join(", ")}. Missing months are not zero.`);
  if(!rows.length && !metrics.some(m=>m!==unavailable)) notes.push("No matching records for the selected filters.");
  return { columns:[...view.columns], rows, metrics, charts, notes, source, draft, options:[], missingMonths };
}
