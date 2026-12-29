import { billingMonthOffset } from "./report-catalog";
import { getReportView } from "./report-views";
import { classifyReconciliationInvoiceRow } from "../../lib/reconciliation-invoice";
import type { Cell, ChartPoint, Item, ReportInput, ReportResult, Sources } from "./report-data";

export const operationalIds = new Set(["utility-loss","billing-variance","estimated-metered","cost-per-sqft","utility-rate-trend","invoice-completeness"]);
type Helpers = { monthForId: (id: unknown)=>string; monthRange: (start:string,end:string)=>string[]; activeBillLines: (rows:Item[])=>Item[] };
const na="\u2014";
const str=(v:unknown)=>String(v??"").trim();
const upper=(v:unknown)=>str(v).toUpperCase();
const num=(v:unknown):number|null=> (typeof v==="number"||typeof v==="string"&&v.trim()!=="")&&Number.isFinite(Number(v))?Number(v):null;
const round=(n:number,d=8)=>Math.round(n*10**d)/10**d;
const sum=(values:(number|null)[]):number|null=>values.length&&values.every(v=>v!==null)?round(values.reduce<number>((n,v)=>n+v!,0)):null;
const fmt=(v:number|null,d=2)=>v===null?na:v.toLocaleString("en-US",{maximumFractionDigits:d});
const money=(v:number|null,d=2)=>v===null?na:v.toLocaleString("en-US",{style:"currency",currency:"USD",minimumFractionDigits:2,maximumFractionDigits:d});
const pct=(v:number|null)=>v===null?na:`${fmt(v)}%`;
const divide=(n:number|null,d:number|null)=>n!==null&&d!==null&&d>0?round(n/d):null;
const percentage=(n:number|null,d:number|null)=>{const r=divide(n,d);return r===null?null:round(r*100,2);};
const difference=(a:number|null,b:number|null)=>a===null||b===null?null:round(a-b);
const variance=(a:number|null,b:number|null)=>b===null||b===0?null:percentage(difference(a,b),Math.abs(b));
const point=(label:string,value:number|null):ChartPoint=>({label,value});
const top=(points:ChartPoint[])=>points.filter(p=>p.value!==null).sort((a,b)=>Math.abs(b.value!)-Math.abs(a.value!)).slice(0,8);
function group<T>(rows:T[],key:(r:T)=>string):Map<string,T[]>{const out=new Map<string,T[]>();for(const r of rows){const k=key(r),items=out.get(k);if(items)items.push(r);else out.set(k,[r]);}return out;}
const abs=(v:number|null)=>v===null?null:Math.abs(v);
const units:Record<string,string>={EL:"KWH",NG:"MMBTU",PW:"KGAL",SS:"KGAL"};
const pumping=(r:Item)=>["PW_PUMPING","SS_PUMPING"].includes(upper(r.AllocationSource));
const rpId=(r:Item)=>str(r.LogicalMonthlyRPID)||str(r.MonthlyRPID)||str(r.LegacyRPID);
function utilityGroup(v:unknown){const key=upper(v);return ["1","WWYK","SHCZ"].includes(key)?"1":["2","TACX"].includes(key)?"2":str(v);}

export function buildOperationalReport(input:ReportInput,sources:Sources,h:Helpers):ReportResult{
  const {report,start,end,commodity}=input,view=getReportView(report),months=h.monthRange(start,end);
  const month=(r:Item)=>h.monthForId(r.billing_period_id),within=(r:Item)=>month(r)>=start&&month(r)<=end;
  const rows:Cell[][]=[],notes:string[]=[],missingMonths=(sources.missingMonths??[]).filter(m=>m>=start&&m<=end);
  let metrics=view.metrics.map(()=>na),charts:ChartPoint[][]=view.charts.map(()=>[]),source="";
  const markMissing=(m:string)=>{if(!missingMonths.includes(m))missingMonths.push(m);};

  if(report.id==="utility-loss"){
    source="Saved monthly reconciliation utility-group summaries";
    notes.push("Accounting difference = recorded supply minus accounted consumption, including explicitly unallocated quantities. Allocation gap = recorded supply minus customer allocations. Summed absolute gaps avoid offsetting one group's exception against another's.","These are reconciliation exceptions and potential loss indicators, not measured physical distribution losses. Non-metered and sewer-derived allocations can balance the supply even where physical loss has not been independently measured. Water supply includes applicable saved plant production; invalid invoice rows may make the recorded supply incomplete.");
    const data=sources.records.filter(r=>within(r)&&r.RecordType==="SUMMARY"&&upper(r.UtilityType)===commodity&&str(r.UtilityGroup));
    const measure=(r:Item,key:string)=>upper(r.ConsumptionUM)===units[commodity]?num(r[key]):null;
    const total=(rs:Item[],key:string,absolute=false)=>sum(rs.map(r=>absolute?abs(measure(r,key)):measure(r,key)));
    data.sort((a,b)=>month(a).localeCompare(month(b))||str(a.UtilityGroup).localeCompare(str(b.UtilityGroup)));
    for(const r of data){const supply=measure(r,"SourceConsumption"),gap=measure(r,"AccountingDifference");const invalid=num(r.InvalidInvoiceRows??r.ExcludedInvoiceRows);rows.push([month(r),str(r.UtilityGroup),commodity,upper(r.ConsumptionUM),measure(r,"InvoiceConsumption"),measure(r,"PlantUnitProduction"),supply,measure(r,"MeteredConsumption"),measure(r,"AllocatedTotalConsumption"),measure(r,"AccountedConsumption"),gap,measure(r,"Difference"),percentage(gap,supply),upper(r.ConsumptionUM)!==units[commodity]?"Incompatible unit":invalid!==null&&invalid>0?"Invalid invoice rows":str(r.ReconciliationStatus)||"Status unavailable"]);}
    if(data.length){metrics=[fmt(total(data,"SourceConsumption")),fmt(total(data,"AccountedConsumption")),fmt(total(data,"AccountingDifference",true)),fmt(total(data,"Difference",true))];const byMonth=group(data,month);charts=[months.map(m=>point(m,total(byMonth.get(m)??[],"AccountingDifference",true))),top([...group(data,r=>str(r.UtilityGroup))].map(([g,rs])=>point(`Group ${g}`,total(rs,"Difference",true))))];}
    for(const m of months)if(!data.some(r=>month(r)===m))markMissing(m);
    notes.push("Totals include available saved summary periods only. Missing summary months are not inferred from current invoice or meter data.");

  }else if(report.id==="billing-variance"){
    source="Active versioned customer-bill summaries (current and previous month)";
    notes.push("Compares saved customer charges, not payments or live billing previews. Review threshold: absolute change of at least $100 AND at least 25% from the previous positive or negative nonzero charge. A nonzero charge following a recorded zero is separately flagged. New or missing customer records are not assigned a zero charge.","Only active versioned saved bills are eligible. Months without a current bill pointer are unavailable; legacy unversioned records are not scanned. A missing prior or current saved period cannot establish a billing variance. Saved billing status may indicate a review is still required before finalization.");
    const prior=billingMonthOffset(end,-1),pointers=new Map(sources.records.filter(r=>r.RecordType==="BILL_VERSION_POINTER").map(r=>[month(r),str(r.CurrentVersionId)]));
    const saved=sources.records.filter(r=>r.RecordType==="CUSTOMER_BILL"&&[prior,end].includes(month(r))&&(pointers.has(month(r))?!!pointers.get(month(r))&&str(r.VersionId)===pointers.get(month(r)):!str(r.VersionId))&&str(r.CustomerID));
    const current=saved.filter(r=>month(r)===end),previous=saved.filter(r=>month(r)===prior);
    if(!current.length)markMissing(end);
    if(!previous.length)notes.push(`No saved customer summaries available for prior month ${prior}; comparison values are unavailable.`);
    const currentBy=group(current,r=>str(r.CustomerID)),priorBy=group(previous,r=>str(r.CustomerID));
    const ids=new Set([...currentBy.keys(),...priorBy.keys()]);
    const statuses=new Map<string,number>();const changes:ChartPoint[]=[];let flagged=0,unavailable=0;
    const total=(rs:Item[])=>sum(rs.map(r=>num(r.TotalAmount)));
    for(const id of ids){const cs=currentBy.get(id)??[],ps=priorBy.get(id)??[],c=cs.length===1?cs[0]:undefined,p=ps.length===1?ps[0]:undefined,a=num(c?.TotalAmount),b=num(p?.TotalAmount),delta=difference(a,b),change=variance(a,b);
      const name=str(c?.CustomerName??p?.CustomerName)||id;
      const status=cs.length>1||ps.length>1?"Ambiguous customer summary":!c?"No current saved customer":!p?"No prior saved customer":a===null||b===null?"Charge unavailable":b===0&&a!==0?"Review: charge from zero":change!==null&&Math.abs(change)>=25&&delta!==null&&Math.abs(delta)>=100?"Review: large variance":"Within threshold";
      if(status.startsWith("Review:"))flagged++;if(delta===null)unavailable++;
      statuses.set(status,(statuses.get(status)??0)+1);changes.push(point(`${name} (${id})`,abs(delta)));
      rows.push([id,name,end,prior,a,b,delta,change,str(c?.BillingStatus)||"Unavailable",status]);
    }
    rows.sort((a,b)=>Number(String(b[9]).startsWith("Review:"))-Number(String(a[9]).startsWith("Review:"))||Math.abs(Number(b[6]??0))-Math.abs(Number(a[6]??0)));
    if(ids.size){const uniqueTotal=(rs:Item[],by:Map<string,Item[]>)=>rs.length===by.size?total(rs):null;metrics=[money(uniqueTotal(current,currentBy)),money(uniqueTotal(previous,priorBy)),fmt(flagged),fmt(unavailable)];charts=[top(changes),[...statuses].map(([s,n])=>point(s,n))];}

  }else if(report.id==="estimated-metered"){
    source="Saved facility reconciliation allocations";
    notes.push("Amounts are drawn from the stored allocation components: metered, non-metered (estimated or residual) and derived. Derived sewer allocations remain separate; this is not a claim that all non-metered usage is an independent estimate or that derived usage is directly metered. Separate plant pumping electricity is excluded.","Missing or inconsistent component quantities with incompatible units are not forced to zero. A legacy missing derived amount is treated as zero only when both other components exactly reconcile to the stored total within rounding tolerance.");
    const data=sources.records.filter(r=>within(r)&&r.RecordType==="ALLOCATION"&&upper(r.UtilityType)===commodity&&!pumping(r)&&str(r.FacilityNumber));
    type Mix={facility:string;metered:number|null;estimated:number|null;derived:number|null;total:number|null;valid:boolean};
    const component=(r:Item)=>{const m=num(r.AllocatedMeteredConsumption),e=num(r.AllocatedNonMeteredConsumption),t=num(r.AllocatedTotalConsumption);let d=num(r.AllocatedDerivedConsumption);if(d===null&&m!==null&&e!==null&&t!==null&&Math.abs(m+e-t)<=.000001)d=0;const s=sum([m,e,d]);return {m,e,d,t,valid:upper(r.ConsumptionUM)===units[commodity]&&s!==null&&t!==null&&Math.abs(s-t)<=.000001&&[m,e,d,t].every(v=>v!==null&&v>=0)};};
    const mixes:Mix[]=[...group(data,r=>str(r.FacilityNumber))].map(([facility,rs])=>{const parts=rs.map(component),valid=parts.every(p=>p.valid);return {facility,metered:valid?sum(parts.map(p=>p.m)):null,estimated:valid?sum(parts.map(p=>p.e)):null,derived:valid?sum(parts.map(p=>p.d)):null,total:rs.every(r=>upper(r.ConsumptionUM)===units[commodity])?sum(parts.map(p=>p.t)):null,valid};});
    mixes.sort((a,b)=>(b.estimated??-1)-(a.estimated??-1));
    for(const m of mixes)rows.push([end,m.facility,commodity,units[commodity],m.metered,m.estimated,m.derived,m.total,percentage(m.metered,m.total),m.valid?"Available":"Incomplete / inconsistent components"]);
    if(mixes.length){const m=sum(mixes.map(r=>r.metered)),e=sum(mixes.map(r=>r.estimated)),d=sum(mixes.map(r=>r.derived)),t=sum(mixes.map(r=>r.total));metrics=[fmt(m),fmt(e),fmt(d),pct(percentage(m,t))];charts=[[point("Metered",m),point("Estimated / non-metered",e),point("Derived",d)],top(mixes.map(r=>point(r.facility,r.estimated)))];}
    else markMissing(end);

  }else if(report.id==="cost-per-sqft"){
    source="Active versioned bill lines and matching stored reconciliation RP area";
    notes.push("Calculated utility costs (before reimbursement disposition) and customer charges are taken from the active saved billing version. Months without a current bill pointer are unavailable; legacy unversioned records are not scanned. Square footage is represented RP area in the matching stored reconciliation allocation; it is not guaranteed to be a frozen billing-time or whole-building area. A reconciliation regenerated with unchanged identity and consumption may have updated RP area.","Each RP identity is counted only once per facility across utility lines, including allocated plant costs when matched. Rows with missing or inconsistent area, or unmatched billing allocations, are not scored; weighted cost per square foot covers scored facilities only.");
    const saved=h.activeBillLines(sources.records).filter(r=>within(r)&&str(r.facilityNumber));
    const recs=group((sources.reconciliation??[]).filter(r=>r.RecordType==="ALLOCATION"),r=>JSON.stringify([month(r),str(r.ReconciliationID)]));
    type Facility={facility:string;gross:number|null;charge:number|null;area:number|null;rate:number|null;status:string};
    const result:Facility[]=[...group(saved,r=>str(r.facilityNumber))].map(([facility,rs])=>{
      const gross=sum(rs.map(r=>num(r.calculatedAmount))),charge=sum(rs.map(r=>num(r.amount)));const areas=new Map<string,number>();let matched=true;
      for(const line of rs){const matches=recs.get(JSON.stringify([month(line),str(line.reconciliationId)]))??[],r=matches.length===1?matches[0]:undefined;
        const identityValid=r&&str(line.reconciliationId)&&str(r.CustomerID)&&str(r.CustomerID)===(str(line.CustomerID)||str(line.customerId))&&str(r.FacilityNumber)===facility&&upper(r.UtilityType)===upper(line.utilityType)&&upper(r.ConsumptionUM)===upper(line.consumptionUM)&&str(r.AllocationSource)===str(line.allocationSource)&&num(r.AllocatedTotalConsumption)!==null&&num(r.AllocatedTotalConsumption)===num(line.allocatedConsumption);
        if(!identityValid||!r){matched=false;continue;}const id=rpId(r),area=num(r.AreaSF);if(!id||area===null||area<=0||areas.has(id)&&areas.get(id)!==area){matched=false;continue;}areas.set(id,area);
      }
      const area=matched?sum([...areas.values()]):null,rate=divide(gross,area);
      return {facility,gross,charge,area,rate,status:!matched?"RP match / area unavailable":gross===null?"Cost unavailable":rate===null?"Area unavailable":"Scored"};
    });
    result.sort((a,b)=>(b.rate??-1)-(a.rate??-1));for(const r of result)rows.push([end,r.facility,r.gross,r.charge,r.area,r.rate,r.status]);
    if(result.length){const scored=result.filter(r=>r.rate!==null),area=sum(scored.map(r=>r.area));metrics=[money(sum(result.map(r=>r.gross))),fmt(area),money(divide(sum(scored.map(r=>r.gross)),area),4),fmt(scored.length)];charts=[top(scored.map(r=>point(r.facility,r.rate))),top(result.map(r=>point(r.facility,r.gross)))];}else markMissing(end);

  }else if(report.id==="utility-rate-trend"){
    source="Monthly invoice charges and normalized invoice consumption";
    notes.push("Effective invoiced unit cost = all recorded charges divided by standardized consumption, using CUBE's reconciliation invoice unit conversions. Charge-only service fees remain included. This is a blended effective cost, not the published tariff or the rate used to bill a customer. IW is not combined with SS in this raw commodity report.","A month with an unsupported or malformed consumption row, missing charge, or nonpositive denominator has no effective rate. Zero consumption is not fabricated for missing invoices. Aggregate rate uses only fully comparable months; the monthly charge chart retains actual available charges.");
    const data=sources.records.filter(r=>within(r)&&upper(r.utility_type_cd)===commodity),grouped=group(data,month);
    type Rate={month:string;cost:number|null;quantity:number|null;rate:number|null;count:number;status:string};
    const rates:Rate[]=months.map(m=>{const rs=grouped.get(m)??[],cost=sum(rs.map(r=>num(r.charge))),classified=rs.map(r=>classifyReconciliationInvoiceRow({utilityType:commodity,consumption:r.consumption,consumptionUnit:r.consumption_um,charge:r.charge}));
      const quantity=classified.some(r=>r.kind==="INVALID")?null:sum(classified.map(r=>r.kind==="CONSUMPTION"?r.normalizedConsumption:r.kind==="CHARGE_ONLY"?0:null));const rate=divide(cost,quantity);return {month:m,cost,quantity,rate,count:rs.length,status:!rs.length?"No invoice rows":cost===null?"Charge unavailable":quantity===null?"Invalid consumption or unit":rate===null?"No positive consumption":"Available"};});
    const byMonth=new Map(rates.map(r=>[r.month,r]));
    for(const r of rates){if(!r.count){markMissing(r.month);continue;}rows.push([r.month,commodity,units[commodity],r.cost,r.quantity,r.rate,variance(r.rate,byMonth.get(billingMonthOffset(r.month,-1))?.rate??null),r.count,r.status]);}
    if(data.length){const available=rates.filter(r=>r.rate!==null),latest=byMonth.get(end),previous=byMonth.get(billingMonthOffset(end,-1));metrics=[money(sum(rates.filter(r=>r.count).map(r=>r.cost))),fmt(sum(rates.filter(r=>r.count).map(r=>r.quantity))),money(divide(sum(available.map(r=>r.cost)),sum(available.map(r=>r.quantity))),6),pct(variance(latest?.rate??null,previous?.rate??null))];charts=[rates.map(r=>point(r.month,r.rate)),rates.map(r=>point(r.month,r.cost))];}

  }else if(report.id==="invoice-completeness"){
    source="Selected-month invoice account records and prior six calendar months";
    notes.push("An account is considered historically recurring if it appears in at least four of the prior six calendar months. Missing flags require all six months to have at least one recorded invoice for the selected commodity. This is historical screening, not a verified expected-invoice schedule; closed, seasonal, renamed, or transferred accounts may legitimately be absent.","Counts are distinct monthly appearances, not invoice line totals. Month-to-month matching uses utility group and account number; rows lacking a group or account number cannot establish a reliable missing-account flag. A recorded row does not prove all invoices or charges for that account are complete.");
    const prior=Array.from({length:6},(_,i)=>billingMonthOffset(end,i-6)),window=[...prior,end];
    const data=sources.records.filter(r=>window.includes(month(r))&&upper(r.utility_type_cd)===commodity),observed=new Set(data.map(month)),historyComplete=prior.every(m=>observed.has(m));
    if(!historyComplete)notes.push(`Only ${prior.filter(m=>observed.has(m)).length} of 6 prior commodity months contain records; missing-account flags are suppressed.`);
    if(!observed.has(end))markMissing(end);
    const identity=(r:Item)=>JSON.stringify([utilityGroup(r.utility_group_id),str(r.account_nbr),str(r.account_nbr)?"":str(r.primary_account_nbr)]);
    const accountGroups=group(data,identity);let recurring=0,missing=0,recorded=0;const statuses=new Map<string,number>();
    for(const [key,rs] of accountGroups){const [g,account,primaryOnly]=JSON.parse(key) as string[],historical=prior.filter(m=>rs.some(r=>month(r)===m)),selected=rs.filter(r=>month(r)===end),isRecurring=historical.length>=4,valid=!!g&&!!account;
      if(valid&&isRecurring)recurring++;if(selected.length)recorded++;
      const status=!valid?"Incomplete account identity":selected.length?"Recorded":!historyComplete?"Incomplete history":isRecurring?"Review: recurring account missing":"Not recurring";
      if(status.startsWith("Review:"))missing++;statuses.set(status,(statuses.get(status)??0)+1);
      const latest=selected[0]??rs.find(r=>month(r)===historical.at(-1));rows.push([g||"Unspecified",commodity,account||"Unspecified",str(latest?.primary_account_nbr)||primaryOnly,historical.length,selected.length,historical.at(-1)??"",status]);
    }
    rows.sort((a,b)=>Number(String(b[7]).startsWith("Review:"))-Number(String(a[7]).startsWith("Review:"))||String(a[2]).localeCompare(String(b[2])));
    if(accountGroups.size){metrics=[fmt(accountGroups.size),fmt(recurring),historyComplete?fmt(missing):na,fmt(recorded)];charts=[[...statuses].map(([s,n])=>point(s,n)),window.map(m=>point(m,observed.has(m)?new Set(data.filter(r=>month(r)===m).map(identity)).size:null))];}
  }

  if(missingMonths.length)notes.push(`No matching source records for ${missingMonths.sort().join(", ")}. Missing source months are not zero.`);
  if(!rows.length)notes.push("No matching records for the selected report filters.");
  return {columns:[...view.columns],rows,metrics,charts,notes,source,draft:false,options:[],missingMonths};
}
