import { getAppSession } from "@/lib/app-session";
import { billingMonthOffset, periodCount, previousBillingMonth, reports } from "@/app/reports/report-catalog";
import { billingPeriodId, buildReport, monthRange } from "@/app/reports/report-data";
import { loadReportSources } from "@/app/reports/report-read";
import { makeReportExport } from "@/app/reports/report-download";
import { exportCsv, exportPdf } from "@/lib/report-file-export";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";
function error(message:string,status:number) {return Response.json({error:message},{status,headers:{"Cache-Control":"no-store"}});}
export async function GET(request:Request) {
  const session=await getAppSession();
  if(!session?.user)return error("Unauthorized",401);
  const params=new URL(request.url).searchParams, report=reports.find(r=>r.id===params.get("report"));
  if(!report)return error("Unknown report.",400);
  const end=params.get("end")??previousBillingMonth(),start=report.period==="none"?end:params.get("start")??end,commodity=params.get("commodity")??"EL";
  const months=monthRange(start,end),count=periodCount(start,end),format=params.get("format"),selection=params.getAll("selection");
  if(!months.length||count===null||end>previousBillingMonth()||start<"1900-01"||billingPeriodId(start)<1||(!["EL","NG","PW","SS"].includes(commodity))||selection.length>12||selection.some(s=>s.length>100)||(!report.comparison&&selection.length)|| (format!==null&&!report.formats.includes(format as "CSV"|"PDF")) || (report.period==="month"&&count!==1) || (report.period==="trend"&&!(count===13||(report.extendedTrend&&[24,60].includes(count)))))return error("Invalid report filters. Select an available period of up to 60 months.",400);
  const id=report.id;
  try {
    const needPrior=["building-usage","csag-building-usage","building-graph","meter-usage","meter-graph","customer-cost-trend"].includes(id);
    const priorCount=id==="utility-anomaly"?3:id==="billing-variance"?1:id==="invoice-completeness"?6:needPrior?12:0;
    const historyStart=billingMonthOffset(start,-priorCount);
    const history=priorCount?[...Array.from({length:priorCount},(_,i)=>billingMonthOffset(historyStart,i)).filter(m=>billingPeriodId(m)>0),...months]:months;
    const source=await loadReportSources(report,months,history,commodity,[...new Set(selection)]);
    const result=buildReport({report,start,end,commodity,selection},source);
    if(format){
      if(!result.rows.length)return error("No matching data to export.",422);
      const table=makeReportExport(report,result,start,end);
      const data=format==="CSV"?exportCsv(table):exportPdf(table);
      return new Response(data as BodyInit,{headers:{"Content-Type":format==="CSV"?"text/csv; charset=utf-8":"application/pdf","Content-Disposition":`attachment; filename="${id}${result.draft?"-draft":""}-${start}-${end}.${format.toLowerCase()}"`,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
    }
    return Response.json(result,{headers:{"Cache-Control":"no-store"}});
  }catch(cause){console.error("Report read failed",id,cause instanceof Error?cause.name:"unknown");return error("Unable to read report data. Check that DynamoDB Local is running, or try a shorter billing period.",503);}
}





