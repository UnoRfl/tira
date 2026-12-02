import { api } from './api';
import { buildWorkbook, reportFileName, type ReportData } from '../supabase/functions/_shared/workbook';

/** Owners: build the business report for [from, to] and download it as .xlsx. */
export async function downloadReport(club: { id: string; name: string; timezone: string }, from: string, to: string) {
  const [finance, growth, ledger, feedback, ExcelJS] = await Promise.all([
    api.rpc<any>('finance_overview', { p_club: club.id, p_from: from, p_to: to }),
    api.rpc<any>('growth_overview', { p_club: club.id, p_from: from, p_to: to }),
    api.rpc<any[]>('money_ledger', { p_club: club.id, p_from: from, p_to: to }),
    api.rpc<any>('feedback_summary', { p_club: club.id, p_from: from, p_to: to }),
    import('exceljs').then((m: any) => m.default ?? m),
  ]);
  const data: ReportData = { club: { name: club.name, timezone: club.timezone }, from, to, finance, growth, ledger, feedback };
  const bytes = await buildWorkbook(ExcelJS, data);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = reportFileName(data);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
