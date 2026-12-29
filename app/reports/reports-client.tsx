"use client";

import { Activity, BarChart3, Building2, ChevronRight, DollarSign, Download, FileSpreadsheet, FileText, Layers3, LineChart, ReceiptText, Ruler, Search, Table2, TrendingUp, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import type { ChartPoint, ChartSeries, ReportResult } from "./report-data";
import { makeReportExport } from "./report-download";
import { exportCsv, exportPdf } from "@/lib/report-file-export";
import { billingMonthOffset, categories, filterReports, fiscalYearForPeriod, groupsForReport, periodCount, priorities, reportGroups, type Category, type Priority, type ReportDefinition, type ReportFormat, type ReportGroup } from "./report-catalog";

import { getReportView, type Chart, type Metric } from "./report-views";

const categoryIcons = { utility: Zap, property: Building2, customers: ReceiptText, invoices: FileText };
const commodities = ["EL", "NG", "PW", "SS"] as const;
const utilityNames = { EL: "Electric", NG: "Natural Gas", PW: "Water", SS: "Sanitary Sewer" };

function formatMonth(period: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return "";
  const [year, month] = period.split("-").map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString("en-US", { year: "numeric", month: "long" });
}

const metricIcons = { cost: DollarSign, usage: Activity, count: Layers3, area: Ruler, change: TrendingUp };

function MetricCard({ metric, result, loaded }: { metric: Metric; result?: string; loaded?: boolean }) {
  const Icon = metricIcons[metric.kind];
  return <article className={`reports-panel reports-metric reports-metric-${metric.kind}`}>
    <div className="reports-metric-head"><h3>{metric.label}</h3><span><Icon size={19} aria-hidden="true" /></span></div>
    <strong aria-label={result ?? "Not available"}>{result ?? "—"}</strong>
    <small>{loaded ? "Selected report period" : "Awaiting report data"}</small>
  </article>;
}

function periodTicks(start: string, end: string): string[] {
  const count = periodCount(start, end);
  if (!count) return [];
  const indexes = Array.from({ length: Math.min(count, 6) }, (_, i) => Math.round(i * (count - 1) / Math.max(1, Math.min(count, 6) - 1)));
  return [...new Set(indexes)].map(index => {
    const period = billingMonthOffset(start, index);
    const [year, month] = period.split("-").map(Number);
    return new Date(year, month - 1, 1).toLocaleDateString("en-US", { month: "short", year: "2-digit" });
  });
}

const chartColors=["#7b2182","#347cc4","#15976b","#c47723","#d64b6a","#5a53bb","#247d8a","#a16d25","#cf4c33","#819133","#52657b","#b74e9b"];
function ChartPreview({ chart, start, end, enabled, points, comparisons }: { chart: Chart; start: string; end: string; enabled: boolean; points?: ChartPoint[]; comparisons?: ChartSeries[] }) {
  const Icon = chart.kind === "trend" ? LineChart : BarChart3;
  const ticks = chart.kind === "trend" ? (enabled ? periodTicks(points?.[0]?.label ?? start, points?.at(-1)?.label ?? end) : []) : chart.groups ?? [];
  const series=comparisons?.length?comparisons:[{label:chart.title,points:points??[]}];
  const values=series.flatMap(s=>s.points.flatMap(p=>p.value===null?[]:[p.value]));
  const max=Math.max(0,...values),min=Math.min(0,...values),range=max-min||1;
  const y=(n:number)=>12+(max-n)/range*146;
  const fmt=(n:number)=>n.toLocaleString("en-US",{maximumFractionDigits:2});
  return <section className="reports-panel reports-chart" aria-label={chart.title}>
    <header><div><h3>{chart.title}</h3><p>{chart.axis}{chart.kind==="breakdown"&&points?.length===8?" · top 8":""}</p></div><Icon size={21} aria-hidden="true" /></header>
    {!values.length ? <><div className="reports-chart-plot"><div className="reports-chart-grid" aria-hidden="true" /><div className="reports-chart-empty"><Icon size={27} aria-hidden="true" /><span>{points?"No matching chart data":"Run report to load data"}</span></div></div>{ticks.length>0&&<div className="reports-chart-ticks">{ticks.map(tick=><span key={tick}>{tick}</span>)}</div>}</> : chart.kind==="trend" ? <>
      <div className="reports-trend-plot"><svg viewBox="0 0 340 174" preserveAspectRatio="none" role="img" aria-label={`${chart.title}, values from ${fmt(min)} to ${fmt(max)}`}>
        {[0,1,2,3,4].map(i=><line key={i} x1="12" x2="328" y1={12+i*146/4} y2={12+i*146/4} stroke="#e2e7ef" strokeDasharray="3 3" />)}
        <line x1="12" x2="328" y1={y(0)} y2={y(0)} stroke="#c2cad8" />
        {series.map((s,si)=>{const x=(i:number)=>s.points.length===1?170:12+i*316/Math.max(1,s.points.length-1);const color=chartColors[si%chartColors.length];return <g key={s.label}>{s.points.map((p,i)=>p.value===null?null:<g key={p.label}>{i>0&&s.points[i-1].value!==null&&<line x1={x(i-1)} x2={x(i)} y1={y(s.points[i-1].value!)} y2={y(p.value)} stroke={color} strokeWidth="2.5" vectorEffect="non-scaling-stroke" />}<circle cx={x(i)} cy={y(p.value)} r="2.8" fill={color}><title>{s.label} · {p.label}: {fmt(p.value)}</title></circle></g>)}</g>;})}
      </svg><div className="reports-axis-values"><span>{fmt(max)}</span><span>{fmt(min)}</span></div></div>
      <div className="reports-chart-ticks">{ticks.map(tick=><span key={tick}>{tick}</span>)}</div>
      {comparisons?.length?<div className="reports-legend">{comparisons.map((s,i)=><span key={s.label}><i style={{background:chartColors[i%chartColors.length]}}/>{s.label}</span>)}</div>:null}
    </>:<div className="reports-bar-list">{points?.map((p,i)=>p.value===null?null:<div className="reports-bar-row" key={p.label}><div><span>{p.label}</span><strong>{fmt(p.value)}</strong></div><div className="reports-bar-track"><div style={{width:`${Math.abs(p.value)/Math.max(1,Math.abs(min),Math.abs(max))*100}%`,background:chartColors[i%chartColors.length]}}/></div></div>)}</div>}
  </section>;
}
export function ReportConfiguration({ report, defaultMonth }: { report: ReportDefinition; defaultMonth: string }) {
  const [start, setStart] = useState(defaultMonth);
  const [end, setEnd] = useState(defaultMonth);
  const [history, setHistory] = useState(13);
  const [commodity, setCommodity] = useState<(typeof commodities)[number]>("EL");
    const [format, setFormat] = useState<ReportFormat>(report.formats[0]);
  const [loaded,setLoaded]=useState<{key:string; data:ReportResult}|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [selection,setSelection]=useState<string[]>([]);
  const [comparisonOptions,setComparisonOptions]=useState<{key:string;values:string[]}|null>(null);
  const [tablePage,setTablePage]=useState(0);
  const [tableSearch,setTableSearch]=useState("");
  const [exporting,setExporting]=useState(false);
  const actualStart = report.period === "trend" ? billingMonthOffset(end, 1 - history) : report.period === "month" ? end : start;
  const count = periodCount(actualStart, end);
  const validPeriod = report.period === "none" || (count !== null && count <= 60 && end <= defaultMonth && actualStart >= "1900-01");
  const Icon = categoryIcons[report.category];
  const view = getReportView(report);
    const FormatIcon = format === "CSV" ? FileSpreadsheet : FileText;
  const filters=new URLSearchParams({report:report.id,start:actualStart,end,commodity});
  const optionKey=filters.toString();
  for(const selected of selection)filters.append("selection",selected);
  const requestKey=filters.toString();
  const data=loaded?.key===requestKey?loaded.data:null;
  const options=comparisonOptions?.key===optionKey?comparisonOptions.values:[];
  const columns=data?.columns??[...view.columns];
  const filteredRows=(data?.rows??[]).filter(row=>!tableSearch.trim()||row.some(cell=>String(cell??"").toLowerCase().includes(tableSearch.trim().toLowerCase())));
  const pageCount=Math.max(1,Math.ceil(filteredRows.length/100));
  const currentPage=Math.min(tablePage,pageCount-1);
  useEffect(()=>{setTablePage(0);},[requestKey,tableSearch]);
  useEffect(()=>{setSelection([]);},[optionKey]);
  async function runReport(){
    if(!validPeriod||loading)return;setLoading(true);setError("");
    try{const response=await fetch(`/api/reports?${requestKey}`,{cache:"no-store"});const payload=await response.json();if(!response.ok)throw new Error(payload.error??"Unable to load report.");setLoaded({key:requestKey,data:payload as ReportResult});if(report.comparison){const returned=(payload as ReportResult).options;setComparisonOptions(previous=>({key:optionKey,values:[...new Set([...(previous?.key===optionKey&&selection.length?previous.values:[]),...returned])].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}))}));}}
    catch(cause){setLoaded(null);setError(cause instanceof Error?cause.message:"Unable to load report.");}finally{setLoading(false);}
  }
  async function downloadReport(){
    if(!data?.rows.length||exporting)return;setExporting(true);setError("");
    try{const table=makeReportExport(report,data,actualStart,end);const bytes=format==="CSV"?exportCsv(table):exportPdf(table);const blob=new Blob([Uint8Array.from(bytes)],{type:format==="CSV"?"text/csv;charset=utf-8":"application/pdf"});const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download=`${report.id}${data.draft?"-draft":""}-${actualStart}-${end}.${format.toLowerCase()}`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
    catch(cause){setError(cause instanceof Error?cause.message:"Export failed.");}finally{setExporting(false);}
  }

  return <section className="reports-analysis" aria-labelledby="report-config-title">
    <div className="reports-panel reports-config">
      <header className="reports-config-head">
        <div className="reports-report-icon"><Icon size={23} aria-hidden="true" /></div>
        <div className="reports-title"><p className="reports-category-label">{categories.find(category => category.id === report.category)?.label}</p>
            <h2 id="report-config-title">{report.title}</h2><p className="reports-description">{report.description}</p><div className="reports-purpose-tags" aria-label="Report groups">{reportGroups.filter(group => groupsForReport(report.id).includes(group.id)).map(group => <span key={group.id}>{group.label}</span>)}</div></div>
        <div className="reports-export-controls">
          <label className="reports-export-select"><FormatIcon size={17} aria-hidden="true" /><span className="reports-sr-only">Export format</span><select value={format} onChange={event => setFormat(event.target.value as ReportFormat)}>{report.formats.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
          <button type="button" disabled={!data?.rows.length||exporting||loading} className="reports-generate" onClick={downloadReport}><Download size={17} aria-hidden="true" /> {exporting?"Exporting…":data?.draft?"Export draft":"Export"}</button>
        </div>
      </header>
      <div className="reports-config-body">
        {report.period === "none" ? <p className="reports-help">Current meter background data; no billing period required.</p> : <>
          <div className="reports-input-grid">
            {report.period === "range" && <label className="reports-field">Start month<input type="month" value={start} max={end || defaultMonth} min="1900-01" onChange={event => setStart(event.target.value)} /></label>}
            <label className="reports-field">{report.period === "range" ? "End month" : report.period === "trend" ? "Through month" : "Billing month"}<input type="month" value={end} max={defaultMonth} min={report.period === "range" ? start || "1900-01" : "1900-01"} onChange={event => setEnd(event.target.value)} /></label>
            {report.period === "trend" && <label className="reports-field">Trend period<select value={history} onChange={event => setHistory(Number(event.target.value))}><option value={13}>Current + prior 12 months</option>{report.extendedTrend && <><option value={24}>24 months</option><option value={60}>60 months</option></>}</select></label>}
            {report.commodity && <label className="reports-field">Commodity<select value={commodity} onChange={event => setCommodity(event.target.value as typeof commodity)}>{commodities.map(utility => <option key={utility} value={utility}>{utilityNames[utility]}</option>)}</select></label>}
          </div>
          {validPeriod ? <div className="reports-period-summary"><strong>{actualStart === end ? formatMonth(end) : `${formatMonth(actualStart)} – ${formatMonth(end)}`}</strong><span>{count} {count === 1 ? "month" : "months"} · {fiscalYearForPeriod(actualStart) === fiscalYearForPeriod(end) ? `FY ${fiscalYearForPeriod(end)}` : `FY ${fiscalYearForPeriod(actualStart)}–${fiscalYearForPeriod(end)}`}</span></div> : <p className="reports-validation" role="alert">Select a valid period of up to 60 months ending no later than {formatMonth(defaultMonth)}.</p>}
        </>}
        {report.scope && <div className="reports-scope"><span>Customer scope</span><strong>{report.scope} customers only</strong></div>}
                {report.comparison && <label className="reports-field">Compare {report.comparison} (up to 12)<select multiple size={4} value={selection} disabled={loading||!options.length} onChange={event=>setSelection(Array.from(event.target.selectedOptions,option=>option.value).slice(0,12))}>{options.map(option=><option key={option} value={option}>{option}</option>)}</select><span className="reports-help">{options.length?"Hold Ctrl to select multiple; run again to compare.":"Run report to load available selections."}</span></label>}
        <div className="reports-run-row"><button className="reports-generate" type="button" onClick={runReport} disabled={!validPeriod||loading}>{loading?"Loading report…":"Run report"}</button></div>
      </div>
    </div>
        {error&&<div className="reports-error" role="alert">{error}</div>}
    <div className="reports-preview-notice" role="status"><span className="reports-preview-dot" /><p>{loading?"Reading CUBE data…":data?<><strong>{data.draft?"Draft report — not for official submission. ":"Data loaded. "}</strong>{data.source}{data.missingMonths.length?` · ${data.missingMonths.length} missing source month(s)`:""}</>:"Select your filters and run the report to load CUBE data."}</p></div>
    {!!data?.notes.length&&<details className="reports-panel reports-output-fields" open={data.draft||data.missingMonths.length>0}><summary>Report notes ({data.notes.length})</summary><ul>{data.notes.map(note=><li key={note}>{note}</li>)}</ul></details>}
    <div className="reports-metric-grid" aria-label="Report summary">{view.metrics.map((metric,index) => <MetricCard key={metric.label} metric={metric} result={data?.metrics[index]} loaded={!!data} />)}</div>
    {view.charts.length > 0 && <div className={`reports-chart-grid-layout${view.charts.length === 1 ? " reports-single-chart" : ""}`}>{view.charts.map((chart,index) => <ChartPreview key={chart.title} chart={chart} start={actualStart} end={end} enabled={validPeriod} points={data?.charts[index]} comparisons={report.comparison?data?.comparisonSeries:undefined} />)}</div>}
    <section className="reports-panel reports-detail" aria-labelledby="reports-detail-title">
      <header><div><h3 id="reports-detail-title">Detailed report</h3><p>{data?`${filteredRows.length.toLocaleString()} of ${data.rows.length.toLocaleString()} rows`:"Report columns"}</p></div><Table2 size={21} aria-hidden="true" /></header>
      {data&&<div className="reports-table-toolbar"><label className="reports-search"><Search size={17} aria-hidden="true"/><input type="search" placeholder="Search report rows" aria-label="Search report rows" value={tableSearch} onChange={event=>setTableSearch(event.target.value)}/></label><div className="reports-pagination"><button type="button" disabled={currentPage===0} onClick={()=>setTablePage(currentPage-1)}>Previous</button><span>{currentPage+1} / {pageCount}</span><button type="button" disabled={currentPage>=pageCount-1} onClick={()=>setTablePage(currentPage+1)}>Next</button></div></div>}
      <div className="reports-table-scroll" tabIndex={0} aria-label="Report table"><table><thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead><tbody>{filteredRows.length?filteredRows.slice(currentPage*100,(currentPage+1)*100).map((row,index)=><tr key={index}>{row.map((cell,i)=><td key={i}>{typeof cell==="number"?cell.toLocaleString("en-US",{maximumFractionDigits:8}):cell??"—"}</td>)}</tr>):<tr><td colSpan={columns.length}>{data?"No matching rows.":"Run report to view actual data."}</td></tr>}</tbody></table></div>      <details className="reports-output-fields"><summary>Report requirements</summary><p>{report.fields}</p></details>
    </section>
  </section>;
}
export default function ReportsClient({ defaultMonth }: { defaultMonth: string }) {
  const [category, setCategory] = useState<Category | "all">("all");
  const [purpose, setPurpose] = useState<ReportGroup | "all">("all");
  const [priority, setPriority] = useState<Priority | "all">("all");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState("afers");
  const visible = filterReports(category, priority, search, purpose);
  const selected = visible.find(report => report.id === selectedId) ?? visible[0];
  const groupCount = (group: ReportGroup | "all") => filterReports(category, priority, search, group).length;
  const categoryCount = (cat: Category | "all") => filterReports(cat, priority, search, purpose).length;

  return <div className="reports-library">
    <section className="reports-filter-panel" aria-label="Report filters">
      <div className="reports-filter-heading"><h2>Report groups</h2>{(purpose!=="all"||category!=="all"||priority!=="all"||search)&&<button type="button" className="reports-clear-filters" onClick={()=>{setPurpose("all");setCategory("all");setPriority("all");setSearch("");}}>Clear filters</button>}</div>
      <nav className="reports-purpose-nav" aria-label="Report groups">
        <button type="button" aria-pressed={purpose === "all"} onClick={() => setPurpose("all")}>All Reports <small>{groupCount("all")}</small></button>
        {reportGroups.map(group=><button type="button" key={group.id} aria-pressed={purpose===group.id} onClick={()=>setPurpose(group.id)}>{group.label}<small>{groupCount(group.id)}</small></button>)}
      </nav>
      <h2 className="reports-category-heading">Categories</h2>
      <nav className="reports-category-nav" aria-label="Report categories">
        <button type="button" aria-pressed={category === "all"} onClick={() => setCategory("all")}><BarChart3 size={19} aria-hidden="true" /><span>All Categories</span><small>{categoryCount("all")}</small></button>
        {categories.map(item => { const Icon = categoryIcons[item.id]; return <button type="button" key={item.id} aria-pressed={category === item.id} onClick={() => setCategory(item.id)}><Icon size={19} aria-hidden="true" /><span>{item.label}</span><small>{categoryCount(item.id)}</small></button>; })}
      </nav>
    </section>
    <div className="reports-columns">
      <section className="reports-panel reports-list-panel" aria-labelledby="report-list-title">
        <div className="reports-list-head"><div><h2 id="report-list-title">Report Library</h2><p>{visible.length} {visible.length === 1 ? "report" : "reports"}</p></div>
          <label className="reports-priority-filter"><span className="reports-sr-only">Filter by priority</span><select value={priority} onChange={event => setPriority(event.target.value as Priority | "all")}><option value="all">All priorities</option>{priorities.map(value => <option key={value} value={value}>{value} priority</option>)}</select></label>
        </div>
        <label className="reports-search"><Search size={18} aria-hidden="true" /><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search reports" aria-label="Search reports" /></label>
        <div className="reports-list">
          {visible.length === 0 && <p className="reports-empty">No reports match your filters.</p>}
          {categories.map(group => {
            const items = visible.filter(report => report.category === group.id).sort((a, b) => priorities.indexOf(a.priority) - priorities.indexOf(b.priority));
            if (!items.length) return null;
            const Icon = categoryIcons[group.id];
            return <section key={group.id} className="reports-list-group"><h3>{group.label}</h3>{items.map(report => <button type="button" key={report.id} className="reports-list-row" aria-pressed={selected?.id === report.id} onClick={() => setSelectedId(report.id)}>
              <span className="reports-list-icon"><Icon size={19} aria-hidden="true" /></span><span className="reports-list-name"><strong>{report.title}</strong><small>{report.formats.join(" / ")} · {report.priority} priority</small></span><ChevronRight className="reports-list-arrow" size={17} aria-hidden="true" />
            </button>)}</section>;
          })}
        </div>
      </section>
      {selected ? <ReportConfiguration key={selected.id} report={selected} defaultMonth={defaultMonth} /> : <section className="reports-panel reports-empty-config"><BarChart3 size={32} aria-hidden="true" /><h2>Select a report</h2><p>Adjust your search or filters to choose a report.</p></section>}
    </div>
  </div>;
}







