import type { ReportDefinition } from "./report-catalog";
import type { ReportResult } from "./report-data";
import { getReportView } from "./report-views";
import type { ExportTable } from "@/lib/report-file-export";

/** Keep downloads on the exact loaded result, including the scope and notes. */
export function makeReportExport(report: ReportDefinition, result: ReportResult, start: string, end: string): ExportTable {
  return {
    title: `${report.title}${result.draft ? " - DRAFT - NOT FOR OFFICIAL SUBMISSION" : ""}`,
    subtitle: `${report.period === "none" ? "Current registry" : `${start} to ${end}`} | ${result.source}`,
    headers:result.columns,
    rows:result.rows.map(row=>row.map(v=>v??"")),
    notes:result.notes,
    // Per-unit rates need their original precision, not two-decimal dollar formatting.
    currencyColumns:result.columns.flatMap((c,i)=>/\$\/unit|per sq ft/i.test(c)?[]:/cost|charge|rate|\(\$\)/i.test(c)?[i]:[]),
    pdfAnalytics:{source:result.source,draft:result.draft,charts:getReportView(report).charts.map((chart,index)=>({...chart,series:result.comparisonSeries?.length?result.comparisonSeries:[{label:chart.title,points:result.charts[index]}]}))},
  };
}
