import { billingMonthOffset, fiscalYearForPeriod, periodCount, type ReportDefinition } from "./report-catalog";
import { getReportView } from "./report-views";
import { buildInsightReport, insightIds } from "./report-insights";
import { buildOperationalReport, operationalIds } from "./report-operations";

export type Item = Record<string, unknown>;
export type Cell = string | number | null;
export type Row = Record<string, Cell>;
export type ChartPoint = { label: string; value: number | null };
export type ChartSeries = { label: string; points: ChartPoint[] };
export type ReportResult = { comparisonSeries?: ChartSeries[]; columns: string[]; rows: Cell[][]; metrics: string[]; charts: ChartPoint[][]; notes: string[]; source: string; draft: boolean; options: string[]; missingMonths: string[] };
export type ReportInput = { report: ReportDefinition; start: string; end: string; commodity: string; selection?: string[] };
export type Sources = { records: Item[]; customers?: Item[]; facilities?: Item[]; meters?: Item[]; reconciliation?: Item[]; missingMonths?: string[] };
const CSAG = new Set(["76 AMXG", "AFSC SOFTWARE DIRECTORATE", "DMAG", "DMAG-FM", "DMAG-KC46", "TACX-DMAG", "TACX-DMAG-FM", "TACX-SWEG"]);
const text = (v: unknown): string => v == null ? "" : String(v).trim();
const num = (v: unknown): number | null => v == null || text(v) === "" || !Number.isFinite(Number(v)) ? null : Number(v);
const upper = (v: unknown) => text(v).toUpperCase();
const round = (n: number) => Math.round(n * 1e8) / 1e8;
const currency = (n: number) => Math.round(n * 100) / 100;
const value = (r: Item, ...keys: string[]) => keys.map(k => text(r[k])).find(Boolean) ?? "";
const sum = (arr: (number | null)[]) => arr.some(v => v !== null) ? round(arr.reduce<number>((s, v) => s + (v ?? 0), 0)) : null;
const money = (n: number | null) => n === null ? null : currency(n);
const unitByUtility: Record<string,string> = {EL:"KWH", NG:"MMBTU", PW:"KGAL", SS:"KGAL"};
export function isCsagCustomer(name: unknown) { return CSAG.has(upper(name).replace(/\s*-\s*/g,"-")); }
// FY26 October is BP171; this is the same established calendar sequence used by reconciliation.
export function billingPeriodId(month: string) { const [y,m] = month.split("-").map(Number); return 171 + (y - 2025) * 12 + m - 10; }
export function monthForId(id: unknown) { const n = num(id); return n !== null && Number.isInteger(n) ? billingMonthOffset("2025-10", n - 171) : ""; }
export function monthRange(start: string, end: string) { const count = periodCount(start,end); return count === null || count > 60 ? [] : Array.from({length: count}, (_,i)=>billingMonthOffset(start,i)); }
export function activeBillLines(rows: Item[]): Item[] {
  const pointers = new Map(rows.filter(r=>r.RecordType === "BILL_VERSION_POINTER").map(r=>[r.billing_period_id,text(r.CurrentVersionId)]));
  return rows.filter(r=>r.RecordType === "BILLING_LINE" && (pointers.has(r.billing_period_id) ? Boolean(pointers.get(r.billing_period_id)) && text(r.VersionId) === pointers.get(r.billing_period_id) : !text(r.VersionId)));
}
export function meterReading(row: Item): number | null {
  if (num(row.used_in_calculation) !== 1 || ["1","TRUE","YES","Y"].includes(upper(row.validation_required)) || upper(row.validation_status)==="PENDING" || /QUARANTINED|INSUFFICIENT_HISTORY|POSSIBLE_METER_RESET/.test(upper(row.validation_action))) return null;
  return num(row.adjusted_consumption) ?? num(row.consumption);
}
export function canonicalInvoice(utility: string, amount: number | null, rawUnit: unknown): { amount: number | null; unit: string } {
  const unit = upper(rawUnit).replace(/\s+/g, "");
  const factor: Record<string,Record<string,number>> = { EL:{KWH:1,MWH:1000},NG:{MMBTU:1,MBTU:1,CF:.001031,MCF:1.031,THERM:.1,THERMS:.1},PW:{KGAL:1,GAL:.001,GALLON:.001,GALLONS:.001},SS:{KGAL:1,GAL:.001,GALLON:.001,GALLONS:.001} };
  const f = factor[utility]?.[unit];
  return f !== undefined ? {amount: amount === null ? null : round(amount*f),unit:unitByUtility[utility]} : {amount,unit:unit || "UNKNOWN"};
}
type Fact = { month:string; facility:string; name:string; customer:string; customerId:string; utility:string; unit:string; amount:number|null; usage:number|null; source:string; area:number|null; category:string; meter:string; account:string; raw:Item; rec?:Item };
const blank = (raw:Item): Fact => ({month:monthForId(raw.billing_period_id),facility:"",name:"",customer:"",customerId:"",utility:"",unit:"",amount:null,usage:null,source:"",area:null,category:"",meter:"",account:"",raw});
function group<T>(facts: Fact[], key: (f: Fact)=>string, build: (items:Fact[])=>T): T[] { const map = new Map<string,Fact[]>(); for(const f of facts){ const k=key(f); const list=map.get(k); if(list)list.push(f); else map.set(k,[f]); } return Array.from(map.values(),build); }
const stringify = (...arr:unknown[])=>JSON.stringify(arr);
const distinct = (arr:string[])=>new Set(arr.filter(Boolean)).size;
const monthLabel = (m:string)=>m ? new Date(`${m}-01T12:00:00Z`).toLocaleDateString("en-US",{timeZone:"UTC",month:"long"}) : "";
const isPumping = (f:Fact)=>["PW_PUMPING","SS_PUMPING"].includes(f.source);
const metered = (f:Fact)=>f.source==="METER" || num(f.raw.AllocatedMeteredConsumption)!==null && Number(f.raw.AllocatedMeteredConsumption)>0;
const ratio = (now:number|null, prior:number|null) => now===null || prior===null || prior===0 ? null : round((now-prior)/Math.abs(prior)*100);
function makeVariance(facts:Fact[], key:(f:Fact)=>string, measure:(f:Fact)=>number|null) {
  const totals = new Map<string,number|null>();
  for (const f of facts) { const k=stringify(f.month,key(f)), v=measure(f); if(v!==null)totals.set(k,(totals.get(k)??0)+v); }
  return (f:Fact,offset:number)=>ratio(totals.get(stringify(f.month,key(f)))??null,totals.get(stringify(billingMonthOffset(f.month,offset),key(f)))??null);
}
export function buildReport(input:ReportInput, sources:Sources):ReportResult {
  if(operationalIds.has(input.report.id))return buildOperationalReport(input,sources,{monthForId,monthRange,activeBillLines});
  if(insightIds.has(input.report.id))return buildInsightReport(input,sources,{monthForId,monthRange,meterReading});
  const {report,commodity,start,end}=input, id=report.id, view=getReportView(report);
  const notes:string[]=[]; let source="",draft=false;
  const facilities=new Map((sources.facilities??[]).map(r=>[value(r,"FacilityNumber","facility_nbr"),value(r,"FacilityName","facility_nm")]));
  const meters=new Map((sources.meters??[]).map(r=>[text(r.meterid),r]));
  const allocations=new Map((sources.reconciliation??[]).filter(r=>r.RecordType==="ALLOCATION").map(r=>[stringify(r.billing_period_id,r.ReconciliationID),r]));
  const billing = ["afers","csag-afers","customer-cost-trend","customer-consumption-cost","rp-consumption-cost","building-consumption-cost","catcode-rollup","qc-rcbl"].includes(id);
  const building = ["building-usage","csag-building-usage","building-graph","metered-nonmetered","allocation-detail"].includes(id);
  const meter = ["meter-usage","meter-graph"].includes(id);
  let facts:Fact[]=[];
  if(billing){
    source="Active saved RCBL bill versions";
    notes.push("Costs come from the saved bill, not current rates. Customer billing reports use actual customer charges; facility and AFERS reports use calculated cost before reimbursement disposition. Missing costs remain blank; totals include available values only.");
    facts=activeBillLines(sources.records).map(r=>{
      const rec=allocations.get(stringify(r.billing_period_id,r.reconciliationId));
      // Only enrich a saved line with reconciliation detail if identity and quantity match.
      const matched=rec && text(rec.CustomerID)===value(r,"CustomerID","customerId") && text(rec.FacilityNumber)===text(r.facilityNumber) && num(rec.AllocatedTotalConsumption)===num(r.allocatedConsumption) ? rec : undefined;
      const f={...blank(r),rec:matched,facility:text(r.facilityNumber),customer:value(r,"CustomerName","customerName"),customerId:value(r,"CustomerID","customerId"),utility:upper(r.utilityType),unit:text(r.consumptionUM),usage:num(r.allocatedConsumption),amount:num(id.startsWith("customer-")||id==="qc-rcbl"?r.amount:r.calculatedAmount),source:text(r.allocationSource),category:text(r.categoryCode),area:matched?num(matched.AreaSF):null,meter:text(r.meterId)};
      return {...f,name:facilities.get(f.facility)??""};
    });
  } else if(building){
    source="Saved monthly reconciliation allocations";
    notes.push("Building consumption excludes separately allocated plant pumping electricity; allocation detail retains those lines. No live recalculation is performed.");
    facts=sources.records.filter(r=>r.RecordType==="ALLOCATION").map(r=>{const facility=text(r.FacilityNumber);return {...blank(r),facility,name:facilities.get(facility)??"",customer:text(r.CustomerName),customerId:text(r.CustomerID),utility:upper(r.UtilityType),unit:text(r.ConsumptionUM),usage:num(r.AllocatedTotalConsumption),source:text(r.AllocationSource),area:num(r.AreaSF),category:text(r.CategoryCode),meter:text(r.MeterID)};});
    if(id!=="allocation-detail")facts=facts.filter(f=>!isPumping(f));
  } else if(id==="meter-background"){
    source="Current meter registry";
    facts=sources.records.map(r=>({...blank(r),facility:text(r.facility_nbr),utility:upper(r.utility_type_cd),meter:text(r.meterid)}));
  } else if(meter){
    source="Monthly meter readings and current meter registry";
    notes.push("Only usable, non-quarantined readings contribute to consumption; adjusted consumption takes precedence. Missing or excluded readings are not treated as zero.");
    facts=sources.records.map(r=>{const m=meters.get(text(r.meterid))??{},utility=upper(r.utility_type_cd||m.utility_type_cd),reading=meterReading(r);return {...blank(r),facility:value(r,"facility_nbr")||text(m.facility_nbr),utility,meter:text(r.meterid),usage:reading===null?null:utility==="NG"?round(reading*.001031):reading,unit:unitByUtility[utility]??""};});
  } else if(id==="pumped-water"){
    source="WWYK plant unit production";
    facts=sources.records.filter(r=>upper(r.produced_utility_type_cd)==="PW" && text(r.utility_group_id)==="1").map(r=>({...blank(r),usage:upper(r.unit_capacity_um)==="KGAL"?num(r.total_production):null,unit:"KGAL",utility:"PW"}));
  } else {
    source="Monthly utility invoices";
    facts=sources.records.map(r=>{const utility=upper(r.utility_type_cd),normalized=canonicalInvoice(utility,num(r.consumption),r.consumption_um);return {...blank(r),utility,unit:normalized.unit,usage:normalized.amount,amount:num(r.charge),account:value(r,"account_nbr","primary_account_nbr")};});
  }
  if(report.commodity)facts=facts.filter(f=>f.utility===commodity);
    if(report.scope){
    const matchedCustomers=(sources.customers??[]).filter(c=>isCsagCustomer(c.CustomerName));
    const matchedIds=new Set(matchedCustomers.map(c=>text(c.CustomerID)).filter(Boolean));
    const matchedNames=new Set(matchedCustomers.map(c=>upper(c.CustomerName).replace(/\s*-\s*/g,"-")));
    facts=facts.filter(f=>isCsagCustomer(f.customer)||matchedIds.has(f.customerId));
    notes.push("CSAG scope uses the eight customer names in the report requirements, including the two flagged for possible future removal. Membership matches current customer IDs and exact historical names.");
    const unmatched=[...CSAG].filter(name=>!matchedNames.has(name));
    if(unmatched.length)notes.push(`CSAG names not matched in the current customer registry: ${unmatched.join(", ")}. Review these before relying on the scope.`);
  }
  const options=report.comparison?[...new Set(facts.map(f=>report.comparison==="facilities"?f.facility:f.meter).filter(Boolean))].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true})):[];
  if(report.comparison&&input.selection?.length)facts=facts.filter(f=>input.selection!.includes(report.comparison==="facilities"?f.facility:f.meter));
  const visible=facts.filter(f=>report.period==="none" || f.month>=start&&f.month<=end);
  const grouped=(key:(f:Fact)=>string, build:(items:Fact[])=>Row)=>group(visible,key,build);
  const usage=(fs:Fact[])=>new Set(fs.filter(f=>f.usage!==null).map(f=>f.unit)).size>1?null:sum(fs.map(f=>f.usage));
  const cost=(fs:Fact[])=>money(sum(fs.map(f=>f.amount)));
  const period=(f:Fact)=>f.month;
  const customer=(f:Fact)=>f.customerId||f.customer;
  const base=(f:Fact):Row=>({"Billing period":f.month,"Billing month":f.month,"Fiscal year":fiscalYearForPeriod(f.month),"Facility":f.facility,"Facility number":f.facility,"Facility name":f.name,"Utility":f.utility,"Unit":f.unit,"Billing customer":f.customer,"Customer":f.customer,"CATCODE":f.category});
  let rows:Row[]=[]; let columns=[...view.columns];
  if(id==="afers"||id==="csag-afers"){
    draft=true; source="Active saved RCBL bill versions (AFERS draft)";
    notes.push("This AFERS draft uses only frozen saved billing data and accounting codes. CUBE accounting classifications remain provisional; this is not approved for official submission. Unresolved splits are not assigned inferred codes.");
    columns=["Fiscal year","Billing month","Customer type","Reportability","Customer code","Utility","Unit","Consumption","Rate","Calculated cost","Customer charge","Plant EL usage","Plant EL cost","Saved accounting breakdown"];
    rows=grouped(f=>stringify(f.month,customer(f),f.utility,f.unit,f.raw.rate),fs=>{const f=fs[0],plant=fs.filter(isPumping),normal=fs.filter(x=>!isPumping(x)),codeAmounts=new Map<string,number>();let unresolved=false;
      for(const x of fs){ const split=x.raw.reportingSplit as {status?:string;utility?:string;purchasedUtilityAmount?:number;components?:Record<string,number>}|undefined;const codes=x.raw.reportingCodes as Record<string,{eeic?:string;status?:string}>|undefined; if(!split||split.status==="REVIEW"||split.purchasedUtilityAmount==null){unresolved=true;continue;} for(const [component,amount] of [[split.utility??"",split.purchasedUtilityAmount],...Object.entries(split.components??{})] as [string,number][]){if(!amount)continue;const c=codes?.[component];if(!c?.eeic){unresolved=true;continue;}const key=`${c.eeic} (${c.status??"unverified"})`;codeAmounts.set(key,currency((codeAmounts.get(key)??0)+amount));}}
      return {...base(f),"Billing month":monthLabel(f.month),"Customer type":value(f.raw,"CustomerType","customerType"),Reportability:value(f.raw,"ReportType","reportType"),"Customer code":f.customer,"Consumption":usage(normal),Rate:num(f.raw.rate),"Calculated cost":cost(fs),"Customer charge":money(sum(fs.map(x=>num(x.raw.amount)))),"Plant EL usage":usage(plant),"Plant EL cost":cost(plant),"Saved accounting breakdown":[...Array.from(codeAmounts,([k,v])=>`${k}: ${v.toFixed(2)}`),...(unresolved?["UNRESOLVED"]:[])].join("; ")};});
  } else if(id==="building-usage"||id==="csag-building-usage"||id==="building-graph"){
    columns=["Facility number","Facility name","Billing month","Unit","Usage","Metered / estimated","Previous month variance (%)","3-month variance (%)","12-month variance (%)"];
    const variance=makeVariance(facts,x=>stringify(x.facility,x.unit),x=>x.usage); rows=grouped(f=>stringify(f.month,f.facility,f.unit),fs=>{const f=fs[0];return {...base(f),Usage:usage(fs),"Metered / estimated":fs.every(metered)?"Metered":fs.some(metered)?"Mixed":"Estimated / derived","Previous month variance (%)":variance(f,-1),"3-month variance (%)":variance(f,-3),"12-month variance (%)":variance(f,-12)};});
    notes.push("Variances compare matching facility and unit to the specified prior month. Missing history or a zero baseline is blank.");
  } else if(id==="meter-usage"||id==="meter-graph"){
    columns=["Facility","Meter ID","Billing month","Unit","Usable status","Consumption","Correction rule","Previous month variance (%)","12-month variance (%)"];
    const variance=makeVariance(facts,x=>x.meter,x=>x.usage); rows=visible.map(f=>({...base(f),"Meter ID":f.meter,"Usable status":f.usage===null?"Excluded / missing":"Used",Consumption:f.usage,"Correction rule":value(f.raw,"meter_correction_rule_cd","validation_action"),"Previous month variance (%)":variance(f,-1),"12-month variance (%)":variance(f,-12)}));
  } else if(id==="meter-background"){
    columns=["meterid","facility_nbr","utility_type_cd",...Array.from(new Set(visible.flatMap(f=>Object.keys(f.raw)))).filter(k=>!["meterid","facility_nbr","utility_type_cd"].includes(k)).sort()];
    rows=visible.map(f=>Object.fromEntries(columns.map(k=>[k,typeof f.raw[k]==="number"?f.raw[k]:f.raw[k]!==null&&typeof f.raw[k]==="object"?JSON.stringify(f.raw[k]):text(f.raw[k])])) as Row);
  } else if(id.startsWith("invoice-")){
    const account=id.startsWith("invoice-account"),isCost=id.endsWith("cost")||id.includes("cost-");
    columns=[...(account?["Invoice account"]:[]),"Utility","Billing period",...(isCost?["Invoice cost"]:["Unit","Consumption"])];
    rows=grouped(f=>stringify(f.month,account?f.account:"",f.utility,isCost?"":f.unit),fs=>({...base(fs[0]),"Invoice account":fs[0].account,"Invoice cost":cost(fs),Consumption:usage(fs)}));
  } else if(id==="pumped-water"){
    columns=["Billing period","Unit","Pumped water consumption"];rows=grouped(period,fs=>({...base(fs[0]),"Pumped water consumption":usage(fs)}));
  } else if(id==="customer-cost-trend"){
    columns=["Billing customer","Billing month","Cost","Previous month variance (%)","3-month variance (%)","12-month variance (%)"];
    const variance=makeVariance(facts,customer,x=>x.amount); rows=grouped(f=>stringify(f.month,customer(f)),fs=>{const f=fs[0];return {...base(f),Cost:cost(fs),"Previous month variance (%)":variance(f,-1),"3-month variance (%)":variance(f,-3),"12-month variance (%)":variance(f,-12)};});
  } else if(id==="customer-consumption-cost"||id==="building-consumption-cost"||id==="catcode-rollup"){
    const groupKey=id==="customer-consumption-cost"?customer:id==="catcode-rollup"?(f:Fact)=>f.category:(f:Fact)=>f.facility;
    columns=id==="customer-consumption-cost"?["Fiscal year","Billing month","Billing customer","Utility","Unit","Consumption","Cost"]:id==="catcode-rollup"?["CATCODE","Utility","Billing period","Unit","Consumption","Cost"]:["Billing period","Facility","Facility name","Utility","Unit","Consumption","Cost"];
    rows=grouped(f=>stringify(f.month,groupKey(f),f.utility,f.unit),fs=>({...base(fs[0]),Consumption:usage(fs),Cost:cost(fs)}));
  } else if(id==="metered-nonmetered"){
    columns=["Facility","Facility name","Utility","Metering status","Square footage"];
    rows=grouped(f=>stringify(f.facility,f.utility),fs=>{const unique=new Map<string,number>();for(const f of fs){const key=value(f.raw,"LogicalMonthlyRPID","MonthlyRPID","LegacyRPID","PropQID");if(key&&f.area!==null)unique.set(key,f.area);}return {...base(fs[0]),"Metering status":fs.every(metered)?"Metered":fs.some(metered)?"Mixed":"Non-metered","Square footage":unique.size?sum([...unique.values()]):null};});
  } else if(id==="allocation-detail"){
    columns=["Billing period","Utility","Facility","Utility group","Customer","CATCODE","RP record","Square footage","Projected usage","PropQ","Meter ID","Allocation detail","Unit","Consumption"];
    rows=visible.map(f=>({...base(f),"Utility group":text(f.raw.UtilityGroup),"RP record":value(f.raw,"LogicalMonthlyRPID","MonthlyRPID","LegacyRPID"),"Square footage":f.area,"Projected usage":num(f.raw.ProjectedUsage),PropQ:num(f.raw.FacilityPropQ),"Meter ID":f.meter,"Allocation detail":f.source,Consumption:f.usage}));
  } else {
    // RP/QC details are tied to the saved bill line, not a live cost recalculation.
    columns=["Billing period","Facility","Facility name","Customer","CATCODE","RP record","Square footage","Utility","Unit","Consumption","Rate","Cost"];
    rows=visible.map(f=>({...base(f),"RP record":f.rec?value(f.rec,"LogicalMonthlyRPID","MonthlyRPID","LegacyRPID"):"","Square footage":f.area,Consumption:f.usage,Rate:num(f.raw.rate),Cost:f.amount}));
    notes.push("RP identity and area are blank when the current reconciliation record cannot be matched to the saved bill. OAC is not present in the saved line; do not infer it from a current customer record.");
    if(id==="qc-rcbl"){draft=true;notes.push("QC draft shows saved customer billing and matching RP detail; the full QC packet is not yet implemented.");}
  }
  rows.sort((a,b)=>String(a["Billing period"]??a["Billing month"]??"").localeCompare(String(b["Billing period"]??b["Billing month"]??"")));
  const moneyFmt=(n:number|null)=>n===null?"—":n.toLocaleString("en-US",{style:"currency",currency:"USD"});
  const numFmt=(n:number|null)=>n===null?"—":n.toLocaleString("en-US",{maximumFractionDigits:2});
  const selectedMeasure=(fs:Fact[])=>id.includes("cost")||id==="qc-rcbl"||id.includes("afers")?cost(fs):usage(fs);
  const areaRows=rows.filter(r=>typeof r["Square footage"]==="number");
  const metrics=view.metrics.map(m=>{if(!visible.length)return "—";if(m.kind==="cost")return moneyFmt(cost(visible));if(m.kind==="usage")return numFmt(usage(visible));if(m.kind==="change"){const delta=ratio(selectedMeasure(facts.filter(f=>f.month===end)),selectedMeasure(facts.filter(f=>f.month===billingMonthOffset(end,m.label.includes("Year")?-12:-1))));return delta===null?"—":`${numFmt(delta)}%`;}if(m.kind==="area"){if(id==="metered-nonmetered")return numFmt(sum(areaRows.map(r=>num(r["Square footage"]))));const rpAreas=new Map<string,number>();for(const f of visible.filter(f=>f.month===end)){const key=f.rec?value(f.rec,"LogicalMonthlyRPID","MonthlyRPID","LegacyRPID"):"";if(key&&f.area!==null)rpAreas.set(key,f.area);}return numFmt(rpAreas.size?sum([...rpAreas.values()]):null);}if(m.label==="Accounting codes")return String(distinct(visible.flatMap(f=>Object.values((f.raw.reportingCodes??{}) as Record<string,{eeic?:string}>).map(c=>text(c?.eeic)))));if(m.label==="Metered buildings"||m.label==="Non-metered buildings")return String(rows.filter(r=>r["Metering status"]===(m.label==="Metered buildings"?"Metered":"Non-metered")).length);if(/customers/i.test(m.label))return String(distinct(visible.map(customer)));if(/facilit|buildings/i.test(m.label))return String(distinct(visible.map(f=>f.facility)));if(m.label==="Meters")return String(distinct(visible.map(f=>f.meter)));if(m.label==="Corrected readings")return String(visible.filter(f=>text(f.raw.meter_correction_rule_cd)||num(f.raw.adjusted_consumption)!==null).length);if(m.label==="Utility types")return String(distinct(visible.map(f=>f.utility)));if(m.label==="Category codes")return String(distinct(visible.map(f=>f.category)));if(m.label==="Real Property records")return String(distinct(visible.map(f=>f.rec?value(f.rec,"LogicalMonthlyRPID","MonthlyRPID","LegacyRPID"):"")));return String(visible.length);});
  const utilityLabel:Record<string,string>={EL:"Electric",NG:"Natural gas",PW:"Water",SS:"Sanitary sewer"};
  const charts=view.charts.map(chart=>{const measure=(fs:Fact[])=>chart.axis.includes("$")?cost(fs):chart.axis==="Meters"?fs.length:usage(fs);if(chart.kind==="trend")return monthRange(start,end).map(m=>({label:m,value:measure(visible.filter(f=>f.month===m))}));if(chart.title.includes("metering" )||chart.title.includes("metering status"))return ["Metered","Non-metered","Mixed"].map(label=>({label,value:chart.axis==="Buildings"?rows.filter(r=>r["Metering status"]===label).length:sum(rows.filter(r=>r["Metering status"]===label).map(r=>num(r["Square footage"])))}));const key=(f:Fact)=>chart.title.includes("utility")||chart.title.includes("Utility")?utilityLabel[f.utility]??f.utility:chart.title.includes("classification")?value(f.raw,"CustomerType","customerType"):chart.title.includes("customer")?f.customer:chart.title.includes("category code")?f.category:chart.title.includes("account")?f.account:chart.title.includes("meter")?f.meter:f.facility;return group(visible,key,fs=>({label:key(fs[0])||"Unspecified",value:measure(fs)})).filter(p=>p.value!==null).sort((a,b)=>Math.abs(b.value??0)-Math.abs(a.value??0)).slice(0,8);});
  const missingMonths=(sources.missingMonths??[]).filter(m=>m>=start&&m<=end);if(missingMonths.length)notes.push(`No matching source records for ${missingMonths.join(", ")}. Missing months are not zero.`);
  if(!rows.length)notes.push("No matching records for the selected report filters.");
    const comparisonSeries=report.comparison&&input.selection?.length?input.selection.slice(0,12).map(label=>({label,points:monthRange(start,end).map(m=>({label:m,value:usage(visible.filter(f=>f.month===m&&(report.comparison==="facilities"?f.facility:f.meter)===label))}))})):undefined;
  return {comparisonSeries,columns,rows:rows.map(row=>columns.map(col=>row[col]??null)),metrics,charts,notes,source,draft,options,missingMonths};
}





