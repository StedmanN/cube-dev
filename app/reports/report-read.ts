import { BatchGetCommand, QueryCommand, ScanCommand, type QueryCommandInput, type ScanCommandInput, type BatchGetCommandInput } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@/lib/dynamo";
import { type ReportDefinition } from "./report-catalog";
import { activeBillLines, billingPeriodId, isCsagCustomer, monthForId, type Item, type Sources } from "./report-data";

const TABLE="p72-CUBE-";
const MAX_ROWS=550_000;
const BILLING=new Set(["afers","csag-afers","customer-cost-trend","customer-consumption-cost","rp-consumption-cost","building-consumption-cost","catcode-rollup","qc-rcbl"]);
const RECON=new Set(["building-usage","csag-building-usage","building-graph","metered-nonmetered","allocation-detail"]);
const METER=new Set(["meter-usage","meter-graph"]);
const text=(v:unknown)=>String(v??"").trim();
const safeKey=(v:unknown)=>text(v).replace(/[^A-Za-z0-9_.-]/g,"_")||"UNKNOWN";
const unique=(values:string[])=>[...new Set(values.filter(Boolean))];
const chunks=<T>(items:T[],size:number)=>Array.from({length:Math.ceil(items.length/size)},(_,i)=>items.slice(i*size,i*size+size));
const customerNames=["CustomerID","CustomerName","customerId","customerName"];
const billIdentity=["RCBLShortID","billing_period_id","RecordType","VersionId"];
const billPointer=["RCBLShortID","billing_period_id","RecordType","CurrentVersionId"];
const billMeta=[...billIdentity,"PreviewSummary.allocationCount","PreviewSummary.customerCount"];
const billSummary=[...billIdentity,"CustomerID","CustomerName","LineCount"];
const referenceCustomers=["CustomerID","CustomerName"];
const referenceFacilities=["FacilityID","FacilityNumber","FacilityName","facility_nbr","facility_nm"];
const referenceMeters=["meterid","utility_type_cd","facility_nbr"];
const rpFields=["billing_period_id","ReconciliationID","RecordType","CustomerID","FacilityNumber","AllocatedTotalConsumption","AreaSF","LogicalMonthlyRPID","MonthlyRPID","LegacyRPID"];

export function billProjection(report:ReportDefinition):string[]{
  const id=report.id,common=[...billIdentity,"utilityType"];
  if(id==="afers"||id==="csag-afers")return [...common,...customerNames,"CustomerType","customerType","ReportType","reportType","consumptionUM","allocatedConsumption","calculatedAmount","allocationSource","rate","amount","reportingSplit.status","reportingSplit.utility","reportingSplit.purchasedUtilityAmount","reportingSplit.components","reportingCodes"];
  if(id==="customer-cost-trend")return [...common,...customerNames,"amount"];
  if(id==="customer-consumption-cost")return [...common,...customerNames,"consumptionUM","allocatedConsumption","amount"];
  if(id==="catcode-rollup")return [...common,"categoryCode","consumptionUM","allocatedConsumption","calculatedAmount"];
  if(id==="building-consumption-cost")return [...common,"facilityNumber","facilityId","consumptionUM","allocatedConsumption","calculatedAmount"];
  if(id==="cost-per-sqft")return [...common,"CustomerID","customerId","facilityNumber","allocatedConsumption","consumptionUM","allocationSource","calculatedAmount","amount","reconciliationId"];
  return [...common,...customerNames,"facilityNumber","facilityId","categoryCode","consumptionUM","allocatedConsumption","rate","reconciliationId",id==="qc-rcbl"?"amount":"calculatedAmount"];
}
export function reconciliationProjection(report:ReportDefinition):string[]{
  const common=["billing_period_id","RecordType","FacilityNumber","FacilityID","UtilityType","ConsumptionUM","AllocatedTotalConsumption","AllocationSource","AllocatedMeteredConsumption"];
  if(report.id==="allocation-detail")return [...common,"CustomerID","CustomerName","CategoryCode","AreaSF","UtilityGroup","LogicalMonthlyRPID","MonthlyRPID","LegacyRPID","ProjectedUsage","FacilityPropQ","MeterID"];
  if(report.id==="metered-nonmetered")return [...common,"AreaSF","LogicalMonthlyRPID","MonthlyRPID","LegacyRPID","PropQID"];
  return report.scope?[...common,"CustomerID","CustomerName"]:common;
}
export function invoiceProjection(report:ReportDefinition):string[]{
  const isCost=report.id.endsWith("cost")||report.id.includes("cost-");
  return ["billing_period_id","utility_type_cd",...(isCost?["charge"]:["consumption","consumption_um"]),...(report.id.startsWith("invoice-account")?["account_nbr","primary_account_nbr"]:[])];
}
const readingFields=["billing_period_id","meterid","facility_nbr","utility_type_cd","used_in_calculation","validation_required","validation_status","validation_action","adjusted_consumption","consumption","meter_correction_rule_cd"];

// Alias every name, including nested attributes. No user input is interpolated
// into DynamoDB expression syntax; values are always expression parameters.
function projection(fields?:string[]){
  if(!fields)return {};
  const names:Record<string,string>={};const aliases=new Map<string,string>();
  const paths=[...new Set(fields)].map(field=>field.split(".").map(part=>{let alias=aliases.get(part);if(!alias){alias=`#p${aliases.size}`;aliases.set(part,alias);names[alias]=part;}return alias;}).join("."));
  return {ProjectionExpression:paths.join(", "),ExpressionAttributeNames:names};
}
type Filter={FilterExpression?:string;ExpressionAttributeNames?:Record<string,string>;ExpressionAttributeValues?:Record<string,unknown>};
function mergeFilter(...filters:Filter[]):Filter {
  const expression=filters.map(f=>f.FilterExpression).filter(Boolean).map(x=>`(${x})`).join(" AND ");
  return expression?{FilterExpression:expression,ExpressionAttributeNames:Object.assign({},...filters.map(f=>f.ExpressionAttributeNames??{})),ExpressionAttributeValues:Object.assign({},...filters.map(f=>f.ExpressionAttributeValues??{}))}:{};
}
function filterEq(field:string,value:unknown,tag:string):Filter{return {FilterExpression:`#${tag} = :${tag}`,ExpressionAttributeNames:{[`#${tag}`]:field},ExpressionAttributeValues:{[`:${tag}`]:value}};}
// contains (rather than strict equality) retains legacy padded and mixed-case
// codes. The existing exact normalized predicate is still applied in buildReport.
function codeFilter(field:string,code:string|string[],allowRegistryFallback=false):Filter{
  const cases=unique((Array.isArray(code)?code:[code]).flatMap(c=>[c,c.toLowerCase(),c[0]+c[1].toLowerCase(),c[0].toLowerCase()+c[1]]));
  const values:Record<string,unknown>=Object.fromEntries(cases.map((v,i)=>[`:u${i}`,v]));
  const parts=cases.map((_,i)=>`contains(#utility, :u${i})`);
  if(allowRegistryFallback){parts.push("attribute_not_exists(#utility)","#utility = :emptyUtility","attribute_type(#utility, :nullType)","#utility = :falseUtility","#utility = :zeroUtility");values[":emptyUtility"]="";values[":nullType"]="NULL";values[":falseUtility"]=false;values[":zeroUtility"]=0;}
  return {FilterExpression:parts.join(" OR "),ExpressionAttributeNames:{"#utility":field},ExpressionAttributeValues:values};
}
function selectionFilter(field:string,selection:string[]):Filter{
  if(!selection.length)return {};
  // Stored identifiers are normally canonical; contains also preserves padded
  // legacy identifiers. The exact selection remains enforced by buildReport.
  return {FilterExpression:selection.map((_,i)=>`contains(#selected, :s${i})`).join(" OR "),ExpressionAttributeNames:{"#selected":field},ExpressionAttributeValues:Object.fromEntries(selection.map((v,i)=>[`:s${i}`,v]))};
}
function csagFilter(customers:Item[]):Filter{
  // DDB cannot perform case folding or whitespace normalization. Prefix
  // candidates are a safe superset of the documented exact historical names.
  const prefixes=unique(["76","DM","TA","AF"].flatMap(s=>[s,s.toLowerCase(),s[0]+s[1].toLowerCase(),s[0].toLowerCase()+s[1]]));
  const ids=unique(customers.filter(c=>isCsagCustomer(c.CustomerName)).map(c=>text(c.CustomerID)));
  if(ids.length>80)return {}; // avoid expression limits; exact server filter remains
  const names:Record<string,string>={"#historicalName":"CustomerName"};
  const values:Record<string,unknown>=Object.fromEntries(prefixes.map((v,i)=>[`:csn${i}`,v]));
  const parts=prefixes.map((_,i)=>`contains(#historicalName, :csn${i})`);
  if(ids.length){names["#historicalId"]="CustomerID";ids.forEach((id,i)=>{values[`:csi${i}`]=id;parts.push(`contains(#historicalId, :csi${i})`);});}
  return {FilterExpression:parts.join(" OR "),ExpressionAttributeNames:names,ExpressionAttributeValues:values};
}
function withProjection(fields:string[]|undefined,filter:Filter){const p=projection(fields);return {...p,...filter,ExpressionAttributeNames:{...p.ExpressionAttributeNames,...filter.ExpressionAttributeNames}};}
async function scan(table:string,fields?:string[],filter:Filter={}):Promise<Item[]>{
  const rows:Item[]=[];let key:ScanCommandInput["ExclusiveStartKey"];
  do{const result=await ddb.send(new ScanCommand({TableName:TABLE+table,ConsistentRead:true,...(fields||filter.FilterExpression?withProjection(fields,filter):{}),ExclusiveStartKey:key}));rows.push(...(result.Items??[]));key=result.LastEvaluatedKey;if(rows.length>MAX_ROWS)throw new Error("Report source is too large");}while(key);
  return rows;
}
async function query(input:QueryCommandInput):Promise<Item[]>{
  const rows:Item[]=[];let key:QueryCommandInput["ExclusiveStartKey"];
  do{const result=await ddb.send(new QueryCommand({...input,ExclusiveStartKey:key}));rows.push(...(result.Items??[]));key=result.LastEvaluatedKey;if(rows.length>MAX_ROWS)throw new Error("Report source is too large");}while(key);
  return rows;
}
async function runBatched<T>(items:T[],fn:(item:T)=>Promise<Item[]>):Promise<Item[]>{const result:Item[]=[];for(const batch of chunks(items,4)){for(const rows of await Promise.all(batch.map(fn)))result.push(...rows);if(result.length>MAX_ROWS)throw new Error("Report source is too large");}return result;}
async function queryMonths(table:string,months:string[],fields:string[],filter:Filter={}):Promise<Item[]>{
  const p=withProjection(fields,filter);
  return runBatched(months,month=>query({TableName:TABLE+table,...(table==="MONTHLY-RECONCILIATION"?{ConsistentRead:true}:{IndexName:"billing-period-index"}),...p,KeyConditionExpression:"#bp = :bp",ExpressionAttributeNames:{...p.ExpressionAttributeNames,"#bp":"billing_period_id"},ExpressionAttributeValues:{...p.ExpressionAttributeValues,":bp":billingPeriodId(month)}}));
}
async function batchGet(table:string,keys:Item[],fields:string[]):Promise<Item[]>{
  const distinct=[...new Map(keys.map(key=>[JSON.stringify(key),key])).values()];
  if(distinct.length>MAX_ROWS)throw new Error("Report source is too large");
  const tableName=TABLE+table,p=projection(fields);
  return runBatched(chunks(distinct,100),async batch=>{
    let request:NonNullable<BatchGetCommandInput["RequestItems"]>={[tableName]:{Keys:batch,ConsistentRead:true,...p}};
    const rows:Item[]=[];
    for(let attempt=0;Object.keys(request).length;attempt++){
      if(attempt>=7)throw new Error("Incomplete report batch read");
      const result=await ddb.send(new BatchGetCommand({RequestItems:request}));rows.push(...(result.Responses?.[tableName]??[]));
      request=result.UnprocessedKeys??{};
      if(Object.keys(request).length)await new Promise(resolve=>setTimeout(resolve,25*2**attempt));
    }
    return rows;
  });
}
const bpKey=(r:Item)=>Number(r.billing_period_id);
const versionPrefix=(pointer:Item)=>`${bpKey(pointer)}#VERSION#${safeKey(pointer.CurrentVersionId)}`;
const validCount=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
function expectedCounts(meta:Item|undefined){const summary=meta?.PreviewSummary as {allocationCount?:unknown;customerCount?:unknown}|undefined;return summary&&validCount(summary.allocationCount)&&validCount(summary.customerCount)?{lines:Number(summary.allocationCount),customers:Number(summary.customerCount)}:null;}
const sameVersion=(r:Item,p:Item)=>bpKey(r)===bpKey(p)&&text(r.VersionId)===text(p.CurrentVersionId);
const keyOfBill=(RCBLShortID:string)=>({RCBLShortID});

// Versioned bills use deterministic keys. Enumerate customer summaries using
// the small registry, and prove completeness with frozen metadata counts before
// requesting any detail keys. Missing/deleted historical customers or legacy
// unversioned periods fall back to a projected scan, never an incomplete bill.
async function savedBills(report:ReportDefinition,months:string[],customers:Item[]):Promise<{records:Item[];present:Set<string>}>{
  const periods=months.map(billingPeriodId),fields=billProjection(report);
  const summaryOnly=report.id==="billing-variance";
  const summaryFields=summaryOnly?[...billSummary,"TotalAmount","BillingStatus"]:billSummary;
  const pointers=await batchGet("RCBL-SHORT",periods.map(p=>keyOfBill(`${p}#BILL#CURRENT`)),billPointer);
  const byPeriod=new Map(pointers.filter(p=>p.RecordType==="BILL_VERSION_POINTER"&&text(p.CurrentVersionId)).map(p=>[bpKey(p),p]));
  const active=[...byPeriod.values()];
  const metadata=await batchGet("RCBL-SHORT",active.map(p=>keyOfBill(`${versionPrefix(p)}#META`)),billMeta);
  const metaByPeriod=new Map(metadata.map(m=>[bpKey(m),m]));
  const candidateIds=unique(customers.map(c=>safeKey(c.CustomerID||c.CustomerName)));
  const eligible=active.filter(p=>{const m=metaByPeriod.get(bpKey(p));return m?.RecordType==="BILL_METADATA"&&sameVersion(m,p)&&!!expectedCounts(m);});
  const potentialKeys=eligible.length*candidateIds.length;
  const summaries=potentialKeys<=MAX_ROWS?await batchGet("RCBL-SHORT",eligible.flatMap(p=>candidateIds.map(id=>keyOfBill(`${versionPrefix(p)}#CUSTOMER#${id}#BILL`))),summaryFields):[];
  const grouped=new Map<number,Item[]>();for(const s of summaries){const list=grouped.get(bpKey(s))??[];list.push(s);grouped.set(bpKey(s),list);}
  const matchedIds=new Set(customers.filter(c=>isCsagCustomer(c.CustomerName)).map(c=>text(c.CustomerID)).filter(Boolean));
  const completed=new Set<number>(),present=new Set<string>(),records:Item[]=[];
  const lineKeys:Item[]=[];const expectedLineKeys=new Map<string,Item>();
  for(const p of eligible){const bp=bpKey(p),counts=expectedCounts(metaByPeriod.get(bp))!,s=grouped.get(bp)??[];
    if(s.length!==counts.customers||s.some(r=>r.RecordType!=="CUSTOMER_BILL"||!sameVersion(r,p)||!validCount(r.LineCount)||!text(r.RCBLShortID).endsWith("#BILL"))||s.reduce((n,r)=>n+Number(r.LineCount),0)!==counts.lines)continue;
    if(summaryOnly){completed.add(bp);if(s.length)present.add(monthForId(bp));records.push(p,...s);continue;}
    // Customer summaries are part of the immutable saved version and share
    // customer identity with its lines. CSAG need not fetch other customers.
    const selected=report.scope?s.filter(r=>isCsagCustomer(r.CustomerName)||matchedIds.has(text(r.CustomerID))):s;
    const selectedCount=selected.reduce((n,r)=>n+Number(r.LineCount),0);
    if(lineKeys.length+selectedCount>MAX_ROWS)throw new Error("Report source is too large");
    for(const customer of selected){const prefix=text(customer.RCBLShortID).slice(0,-5);for(let n=1;n<=Number(customer.LineCount);n++){const key=`${prefix}#LINE#${String(n).padStart(4,"0")}`;lineKeys.push(keyOfBill(key));expectedLineKeys.set(key,p);}}
    completed.add(bp);if(counts.lines>0)present.add(monthForId(bp));records.push(p);
  }
  const lines=await batchGet("RCBL-SHORT",lineKeys,fields);
  if(lines.length!==expectedLineKeys.size||lines.some(line=>{const p=expectedLineKeys.get(text(line.RCBLShortID));return !p||line.RecordType!=="BILLING_LINE"||!sameVersion(line,p);}))throw new Error("Incomplete saved bill detail read");
  records.push(...lines);
  // The two new decision-support reports require an active versioned snapshot.
  // A missing pointer is not evidence of a zero bill. Do not scan the entire
  // historical table simply to establish absence for these selected months.
  // Existing legacy report behavior is unchanged.
  const versionedOnly=summaryOnly||report.id==="cost-per-sqft";
  const fallback=periods.filter(bp=>!completed.has(bp)&&(!versionedOnly||byPeriod.has(bp)));
  if(fallback.length){
    const values:Record<string,unknown>={":line":summaryOnly?"CUSTOMER_BILL":"BILLING_LINE",":meta":"BILL_METADATA",":emptyVersion":"",":nullVersion":"NULL"};
    fallback.forEach((bp,i)=>values[`:bp${i}`]=bp);
    const versions=unique(fallback.flatMap(bp=>{const p=byPeriod.get(bp);return p?[text(p.CurrentVersionId)]:[];}));versions.forEach((v,i)=>values[`:v${i}`]=v);
    const clauses=["attribute_not_exists(#version)","#version = :emptyVersion","attribute_type(#version, :nullVersion)",...(versions.length?[`#version IN (${versions.map((_,i)=>`:v${i}`).join(",")})`]:[])];
    const scanned=await scan("RCBL-SHORT",unique([...(summaryOnly?summaryFields:fields),...billMeta]),{FilterExpression:`#period IN (${fallback.map((_,i)=>`:bp${i}`).join(",")}) AND #record IN (:line,:meta) AND (${clauses.join(" OR ")})`,ExpressionAttributeNames:{"#period":"billing_period_id","#record":"RecordType","#version":"VersionId"},ExpressionAttributeValues:values});
    const fallbackPointers=fallback.flatMap(bp=>byPeriod.has(bp)?[byPeriod.get(bp)!]:[]);
    const selected=summaryOnly?scanned.filter(r=>r.RecordType==="CUSTOMER_BILL"&&fallback.includes(bpKey(r))&&(byPeriod.has(bpKey(r))?sameVersion(r,byPeriod.get(bpKey(r))!):!text(r.VersionId))):activeBillLines([...scanned,...fallbackPointers]);
    const countByPeriod=new Map<number,number>();for(const r of selected)countByPeriod.set(bpKey(r),(countByPeriod.get(bpKey(r))??0)+1);
    for(const pointer of fallbackPointers){const meta=scanned.find(r=>r.RecordType==="BILL_METADATA"&&sameVersion(r,pointer));if(!meta)throw new Error("Active saved bill metadata is missing");const counts=meta.PreviewSummary as {allocationCount?:unknown;customerCount?:unknown}|undefined;const expected=summaryOnly?counts?.customerCount:counts?.allocationCount;if(summaryOnly&&!validCount(expected)||validCount(expected)&&expected!==(countByPeriod.get(bpKey(pointer))??0))throw new Error("Incomplete saved bill snapshot");}
    for(const bp of countByPeriod.keys())present.add(monthForId(bp));
    records.push(...fallbackPointers,...selected);
  }
  return {records,present};
}

async function lookupFacilities(records:Item[]):Promise<Item[]>{
  const numbers=unique(records.map(r=>text(r.FacilityNumber??r.facilityNumber)));
  if(!numbers.length)return [];
  const ids=unique(records.map(r=>text(r.FacilityID??r.facilityId)));
  const direct=await batchGet("FACILITIES",ids.map(FacilityID=>({FacilityID})),referenceFacilities);
  const found=new Set(direct.map(r=>text(r.FacilityNumber??r.facility_nbr)));
  const missing=numbers.filter(n=>!found.has(n));
  if(!missing.length)return direct;
  // Old records sometimes lack a facility ID. Restrict returned registry rows
  // by number when the DynamoDB expression fits; use a narrow projection for
  // large legacy result sets. No building-detail attributes are requested.
  const filter:Filter=missing.length<=40?{FilterExpression:missing.map((_,i)=>`contains(#facilityNumber, :f${i}) OR contains(#legacyNumber, :f${i})`).join(" OR "),ExpressionAttributeNames:{"#facilityNumber":"FacilityNumber","#legacyNumber":"facility_nbr"},ExpressionAttributeValues:Object.fromEntries(missing.map((n,i)=>[`:f${i}`,n]))}:{};
  const fallback=await scan("FACILITIES",referenceFacilities,filter);
  const requested=new Set(numbers);
  return [...new Map([...direct,...fallback].filter(r=>requested.has(text(r.FacilityNumber??r.facility_nbr))).map(r=>[text(r.FacilityNumber??r.facility_nbr),r])).values()];
}

// Cost recovery is frozen in the active saved bill metadata; there is no need
// to read customer summaries, billing lines, or today's invoice records.
async function savedRecovery(months:string[]):Promise<Item[]>{
  const fields=[...billIdentity,"CostRecovery"];
  const periods=months.map(billingPeriodId);
  const pointers=await batchGet("RCBL-SHORT",periods.map(p=>keyOfBill(`${p}#BILL#CURRENT`)),billPointer);
  const active=pointers.filter(p=>p.RecordType==="BILL_VERSION_POINTER"&&text(p.CurrentVersionId));
  const metadata=await batchGet("RCBL-SHORT",active.map(p=>keyOfBill(`${versionPrefix(p)}#META`)),fields);
  const matched=metadata.filter(m=>m.RecordType==="BILL_METADATA"&&active.some(p=>sameVersion(m,p)));
  // Older unversioned bills are never mixed with active versioned bills.
  const legacy=periods.filter(bp=>!pointers.some(p=>bpKey(p)===bp));
  if(legacy.length){
    const rows=await scan("RCBL-SHORT",fields,{FilterExpression:`#bp IN (${legacy.map((_,i)=>`:b${i}`).join(",")}) AND #rt = :meta AND (attribute_not_exists(#version) OR #version = :empty OR attribute_type(#version, :nullType))`,ExpressionAttributeNames:{"#bp":"billing_period_id","#rt":"RecordType","#version":"VersionId"},ExpressionAttributeValues:{...Object.fromEntries(legacy.map((bp,i)=>[`:b${i}`,bp])),":meta":"BILL_METADATA",":empty":"",":nullType":"NULL"}});
    // Ambiguous historical metadata is not treated as current.
    for(const bp of legacy){const candidates=rows.filter(r=>bpKey(r)===bp&&r.RecordType==="BILL_METADATA"&&!text(r.VersionId));if(candidates.length===1)matched.push(candidates[0]);}
  }
  return matched;
}

async function insightMeterSources(history:string[],commodity:string,includeRegistry:boolean):Promise<{records:Item[];meters:Item[]}>{
  const records=await queryMonths("METER-READINGS",history,readingFields,codeFilter("utility_type_cd",commodity,true));
  const registry=includeRegistry?await scan("METERS",referenceMeters,codeFilter("utility_type_cd",commodity)):[];
  const found=new Set(registry.map(r=>text(r.meterid)));
  const missing=unique(records.filter(r=>includeRegistry||!text(r.facility_nbr)||!r.utility_type_cd).map(r=>text(r.meterid))).filter(id=>!found.has(id));
  const additional=await batchGet("METERS",missing.map(meterid=>({meterid})),referenceMeters);
  return {records,meters:[...registry,...additional]};
}

export async function loadReportSources(report:ReportDefinition,months:string[],history:string[],commodity:string,selection:string[]):Promise<Sources>{
  const id=report.id,source:Sources={records:[]};
  let present:Set<string>|undefined;
  if(id==="utility-loss"){
    const p=withProjection(["billing_period_id","RecordType","UtilityGroup","UtilityType","ConsumptionUM","InvoiceConsumption","PlantUnitProduction","SourceConsumption","MeteredConsumption","AllocatedTotalConsumption","AccountedConsumption","AccountingDifference","Difference","ReconciliationStatus","InvalidInvoiceRows","ExcludedInvoiceRows"],mergeFilter(filterEq("RecordType","SUMMARY","summary"),codeFilter("UtilityType",commodity)));
    source.records=await runBatched(months,m=>query({TableName:TABLE+"MONTHLY-RECONCILIATION",ConsistentRead:true,...p,KeyConditionExpression:"#bp = :bp AND begins_with(#rk, :prefix)",ExpressionAttributeNames:{...p.ExpressionAttributeNames,"#bp":"billing_period_id","#rk":"ReconciliationID"},ExpressionAttributeValues:{...p.ExpressionAttributeValues,":bp":billingPeriodId(m),":prefix":"SUMMARY#"}}));
  }else if(id==="estimated-metered"){
    source.records=await queryMonths("MONTHLY-RECONCILIATION",months,["billing_period_id","RecordType","UtilityType","FacilityNumber","ConsumptionUM","AllocationSource","AllocatedMeteredConsumption","AllocatedNonMeteredConsumption","AllocatedDerivedConsumption","AllocatedTotalConsumption"],mergeFilter(filterEq("RecordType","ALLOCATION","allocation"),codeFilter("UtilityType",commodity)));
  }else if(id==="billing-variance"||id==="cost-per-sqft"){
    const customers=await scan("CUSTOMERS",referenceCustomers);
    const bills=await savedBills(report,history,customers);source.records=bills.records;present=bills.present;
    if(id==="cost-per-sqft"){
      const keys=activeBillLines(source.records).filter(r=>text(r.reconciliationId)&&text(r.facilityNumber)).map(r=>({billing_period_id:r.billing_period_id,ReconciliationID:r.reconciliationId}));
      source.reconciliation=await batchGet("MONTHLY-RECONCILIATION",keys,[...rpFields,"UtilityType","ConsumptionUM","AllocationSource"]);
    }
  }else if(id==="utility-rate-trend"){
    source.records=await queryMonths("INVOICES",months,["billing_period_id","utility_type_cd","consumption","consumption_um","charge"],codeFilter("utility_type_cd",commodity));
  }else if(id==="invoice-completeness"){
    source.records=await queryMonths("INVOICES",history,["billing_period_id","utility_type_cd","utility_group_id","account_nbr","primary_account_nbr"],codeFilter("utility_type_cd",commodity));
  }else if(id==="cost-recovery"){
    source.records=await savedRecovery(months);
    present=new Set(source.records.filter(r=>Array.isArray(r.CostRecovery)&&(r.CostRecovery as unknown[]).length>0).map(r=>monthForId(r.billing_period_id)));
  }else if(id==="budget-forecast"){
    // Dollar totals across all invoice commodities, including service charges.
    source.records=await queryMonths("INVOICES",months,["billing_period_id","charge"]);
  }else if(id==="energy-intensity"){
    source.records=await queryMonths("MONTHLY-RECONCILIATION",months,["billing_period_id","RecordType","FacilityNumber","UtilityType","ConsumptionUM","AllocatedTotalConsumption","AllocationSource","AreaSF","LogicalMonthlyRPID","MonthlyRPID","LegacyRPID"],mergeFilter(filterEq("RecordType","ALLOCATION","allocation"),codeFilter("UtilityType",["EL","NG"])));
  }else if(id==="utility-anomaly"){
    const [meters,reconciliation]=await Promise.all([insightMeterSources(history,commodity,false),queryMonths("MONTHLY-RECONCILIATION",history,["billing_period_id","RecordType","FacilityNumber","UtilityType","ConsumptionUM","AllocatedTotalConsumption","AllocationSource"],mergeFilter(filterEq("RecordType","ALLOCATION","allocation"),codeFilter("UtilityType",commodity)))]);
    source.records=meters.records;source.meters=meters.meters;source.reconciliation=reconciliation;
    present=new Set([...source.records,...reconciliation].map(r=>monthForId(r.billing_period_id)));
  }else if(id==="meter-health"){
    const meters=await insightMeterSources(history,commodity,true);source.records=meters.records;source.meters=meters.meters;
  }else if(BILLING.has(id)){
    const customers=await scan("CUSTOMERS",referenceCustomers);
    if(report.scope)source.customers=customers;
    const bills=await savedBills(report,history,customers);source.records=bills.records;present=bills.present;
    if(report.commodity)source.records=source.records.filter(r=>r.RecordType!=="BILLING_LINE"||text(r.utilityType).toUpperCase()===commodity);
    if(["rp-consumption-cost","qc-rcbl"].includes(id)){
      const keys=activeBillLines(source.records).filter(r=>text(r.reconciliationId)).map(r=>({billing_period_id:r.billing_period_id,ReconciliationID:r.reconciliationId}));
      source.reconciliation=await batchGet("MONTHLY-RECONCILIATION",keys,rpFields);
    }
    if(["rp-consumption-cost","building-consumption-cost","qc-rcbl"].includes(id))source.facilities=await lookupFacilities(source.records);
  }else if(RECON.has(id)){
    if(report.scope)source.customers=await scan("CUSTOMERS",referenceCustomers);
    const filter=mergeFilter(filterEq("RecordType","ALLOCATION","allocation"),report.commodity?codeFilter("UtilityType",commodity):{},selectionFilter("FacilityNumber",selection),report.scope?csagFilter(source.customers??[]):{});
    source.records=await queryMonths("MONTHLY-RECONCILIATION",history,reconciliationProjection(report),filter);
    if(id!=="allocation-detail")source.facilities=await lookupFacilities(source.records);
  }else if(id==="meter-background")source.records=await scan("METERS"); // all registry fields are explicitly exported
  else if(METER.has(id)){
    const filter=codeFilter("utility_type_cd",commodity,true);
    if(selection.length){
      const p=withProjection(readingFields,filter);
      source.records=await runBatched(selection,meterid=>query({TableName:TABLE+"METER-READINGS",ConsistentRead:true,...p,KeyConditionExpression:"#meter = :meter AND #bp BETWEEN :first AND :last",ExpressionAttributeNames:{...p.ExpressionAttributeNames,"#meter":"meterid","#bp":"billing_period_id"},ExpressionAttributeValues:{...p.ExpressionAttributeValues,":meter":meterid,":first":billingPeriodId(history[0]),":last":billingPeriodId(history.at(-1)!)}}));
    }else source.records=await queryMonths("METER-READINGS",history,readingFields,filter);
      const missing=unique(source.records.filter(r=>!text(r.facility_nbr)||!r.utility_type_cd).map(r=>text(r.meterid)));
    source.meters=await batchGet("METERS",missing.map(meterid=>({meterid})),referenceMeters);
  }else if(id==="pumped-water")source.records=await queryMonths("PLANT-UNIT",months,["billing_period_id","produced_utility_type_cd","utility_group_id","unit_capacity_um","total_production"],mergeFilter(codeFilter("produced_utility_type_cd","PW"),{FilterExpression:"contains(#group, :groupString) OR #group = :groupNumber",ExpressionAttributeNames:{"#group":"utility_group_id"},ExpressionAttributeValues:{":groupString":"1",":groupNumber":1}}));
  else source.records=await queryMonths("INVOICES",months,invoiceProjection(report),codeFilter("utility_type_cd",commodity));
  if(report.period!=="none"){
    present??=new Set(source.records.map(r=>monthForId(r.billing_period_id)));
    source.missingMonths=months.filter(m=>!present!.has(m));
  }
  return source;
}


