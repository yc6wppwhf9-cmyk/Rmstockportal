import ExcelJS from "exceljs";
import { writeClient } from "@/lib/supabase";
import { isAdmin } from "@/lib/admin";
import { fetchAudit, parseFilters, fmtWhen } from "@/lib/audit-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The admin page's change log, with the same filters, as an Excel file. */
export async function GET(req: Request) {
  if (!(await isAdmin())) return new Response("Admin login required.", { status: 401 });
  const f = parseFilters(Object.fromEntries(new URL(req.url).searchParams));
  const rows = await fetchAudit(writeClient(), f, 20000);

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Audit log", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = [
    { header: "When (IST)", width: 22 }, { header: "Person", width: 18 }, { header: "Department", width: 16 },
    { header: "Group", width: 8 }, { header: "SR", width: 7 }, { header: "Item", width: 40 }, { header: "Change", width: 14 },
    { header: "Before", width: 11 }, { header: "After", width: 11 }, { header: "Difference", width: 11 },
    { header: "Device", width: 18 }, { header: "IP", width: 16 },
  ];
  ws.getRow(1).font = { bold: true };
  for (const r of rows) {
    const diff = r.old_inventory != null && r.new_inventory != null ? Number(r.new_inventory) - Number(r.old_inventory) : null;
    ws.addRow([fmtWhen(r.changed_at), r.changed_by ?? "", r.department, r.thaily, r.sr, r.name ?? "", r.action,
      r.old_inventory, r.new_inventory, diff, r.device ?? "", r.ip ?? ""]);
  }
  if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows.length + 1, column: 12 } };
  const body = await wb.xlsx.writeBuffer();
  return new Response(body, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="audit-log${f.from ? "-" + f.from : ""}${f.to ? "-to-" + f.to : ""}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
