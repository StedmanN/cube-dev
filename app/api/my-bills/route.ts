import { getAuthenticatedSession } from "@/lib/app-session";
import { isLocalAuth } from "@/lib/auth-mode";
import { readRbac, resolveCubeAccess } from "@/lib/cube-rbac";
import { customerBillRows, customerReleasedBills, releaseKey, type ReleasedBill } from "@/lib/cube-bill-release";
import { savedCustomerExportData } from "@/lib/rcbl-saved-customer-export";
import { buildCustomerBillPdfLines } from "@/lib/rcbl-customer-pdf";
import { buildSimpleCustomerPdf } from "@/lib/customer-bill-pdf-engine";

export async function GET(request: Request) {
  const session = isLocalAuth ? await getAuthenticatedSession() : null;
  if (!session?.user) return new Response("Sign in to continue.", { status: 401 });
  const access = await resolveCubeAccess(session.user.id);
  if (!access?.permissions.includes("bill.view")) return new Response("Bill access is required.", { status: 403 });
  const params = new URL(request.url).searchParams;
  const customer = params.get("account") ?? "";
  const period = Number(params.get("period"));
  const print = params.get("print") === "1";
  const download = print || params.get("download") === "1";
  if (!Number.isSafeInteger(period) || period <= 0 || !access.customerIds.includes(customer)) {
    return new Response("Bill not found.", { status: 404 });
  }
  if (download && !access.permissions.includes("bill.download")) return new Response("Bill download permission is required.", { status: 403 });
  if (!access.permissions.includes("bill.history")) {
    const bills = await customerReleasedBills([customer]);
    if (bills[0]?.period !== period) return new Response("Bill not found.", { status: 404 });
  }
  const released = await readRbac<ReleasedBill>(releaseKey(period));
  if (!released) return new Response("Bill not found.", { status: 404 });
  const rows = await customerBillRows([customer], released);
  const snapshot = savedCustomerExportData(rows, period, customer);
  if (!snapshot) return new Response("Bill not found.", { status: 404 });
  // A view-only permission serves structured data, rather than a printable PDF.
  if (!download && !access.permissions.includes("bill.details")) {
    const bill = snapshot.customers[0];
    return Response.json({ summary: { name: bill.customerName, amount: bill.totalAmount, ...snapshot.period } },
      { headers: { "Cache-Control": "private, no-store" } });
  }
  const pages = snapshot.customers.map(bill => buildCustomerBillPdfLines(snapshot.period, bill));
  if (!download) return Response.json({ lines: pages[0] }, { headers: { "Cache-Control": "private, no-store" } });
  const bytes = buildSimpleCustomerPdf(pages);
  return new Response(bytes as BodyInit, { headers: {
    "Content-Type": "application/pdf", "Content-Disposition": `${print ? "inline" : "attachment"}; filename="CUBE-Bill-${period}.pdf"`,
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
  } });
}
