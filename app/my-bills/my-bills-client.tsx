"use client";

import { useRef, useState } from "react";


type Bill = { period: number; account: string; name: string; label: string; amount: number | null };
type Details = { lines: string[] } | { summary: { name: string; amount: number | null; billingMonth: string; fiscalYear: string } };
const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (value: number | null) => value == null ? "—" : currency.format(value);
const url = (bill: Bill) => "/api/my-bills?" + new URLSearchParams({ period: String(bill.period), account: bill.account });

export default function MyBillsClient({ bills, canDownload }: { bills: Bill[]; canDownload: boolean }) {
  const [account, setAccount] = useState("");
  const [details, setDetails] = useState<Details | null>(null);
  const [message, setMessage] = useState("");
  const requestId = useRef(0);
  const options = new Map(bills.map(bill => [bill.account, bill.name]));
  async function view(bill: Bill) {
    const id = ++requestId.current;
    setDetails(null);
    setMessage("Loading bill…");
    try {
      const response = await fetch(url(bill), { cache: "no-store" });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (id === requestId.current) { setDetails(result); setMessage(""); }
    } catch { if (id === requestId.current) setMessage("Unable to open this bill. Refresh and try again."); }
  }
  if (!bills.length) return <p>No released bills are available for your linked accounts yet.</p>;
  return <>
    {options.size > 1 && <label className="flex flex-wrap items-center gap-2 print:hidden">Billing account
      <select className="rounded border bg-white p-2 text-gray-900" value={account} onChange={e => {
        requestId.current++; setAccount(e.target.value); setDetails(null); setMessage("");
      }}><option value="">All linked accounts</option>
        {[...options].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>}
    <ul className="space-y-3 print:hidden">{bills.filter(bill => !account || bill.account === account).map(bill =>
      <li key={`${bill.period}:${bill.account}`} className="flex flex-wrap items-center justify-between gap-4 rounded-lg border p-4">
        <div><strong>{bill.label}</strong><p>{bill.name}</p></div>
        <p>Amount due <strong>{money(bill.amount)}</strong></p>
        <div className="flex gap-3"><button className="underline" onClick={() => void view(bill)}>View</button>
                    {canDownload && <>
            <a className="underline" href={url(bill) + "&download=1"}>Download PDF</a>
            <a className="underline" href={url(bill) + "&print=1"} target="_blank" rel="noopener">Print</a>
          </>}</div>
      </li>)}</ul>
    {message && <p role="status">{message}</p>}
    {details && <section className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <h2 className="text-xl font-semibold">Released bill</h2>

      </div>
            {"lines" in details
        ? <div className="overflow-x-auto"><pre className="whitespace-pre text-sm">{details.lines.join("\n")}</pre></div>
        : <p>{details.summary.name} · {details.summary.billingMonth} FY {details.summary.fiscalYear} · Amount due <strong>{money(details.summary.amount)}</strong></p>}
    </section>}
  </>;
}
