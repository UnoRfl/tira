// The Tira business report as an Excel workbook. Shared by the desk (Money → Export Excel) and the
// Edge Function (weekly / monthly report emails), so both files look the same.
// Pass the ExcelJS module in, so this file works in the browser (npm) and in Deno (npm: specifier).
/* eslint-disable @typescript-eslint/no-explicit-any */

export type ReportData = {
  club: { name: string; timezone: string; currency?: string };
  from: string; to: string;
  finance: any; growth: any; ledger: any[]; feedback?: any;
};

const INK = 'FF0A0B09', CREAM = 'FFF4F1E8', VOLT = 'FFC8F169', LINE = 'FFD9D5C8', SOFT = 'FFF7F5EF', MUTED = 'FF6B6D64', RED = 'FFB3261E', GREEN = 'FF1E6B47';
const PESO = '"₱"#,##0.00;[Red]-"₱"#,##0.00';
const PESO0 = '"₱"#,##0;[Red]-"₱"#,##0';
const PCT = '0%';
const FONT = 'Calibri';
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const METHOD: Record<string, string> = { cash: 'Cash', gcash: 'GCash', maya: 'Maya', bank: 'Bank transfer', card: 'Card', other: 'Other', package: 'Package hours' };
const KIND: Record<string, string> = { fee: 'Reservation fee', court: 'Court fee', refund: 'Refund', expense: 'Expense', equipment: 'Equipment', sale: 'Sale' };
const CAT: Record<string, string> = { equipment: 'Equipment', repairs: 'Repairs', utilities: 'Utilities', staff: 'Staff pay', rent: 'Rent', supplies: 'Supplies',
  marketing: 'Marketing', fees: 'Bank + app fees', other: 'Other', refunds: 'Refunds' };

const pesos = (c: number) => (c ?? 0) / 100;
const ratio = (a: number, b: number) => (b ? a / b : 0);
const monthName = (m: string, long = true) => new Date(m + '-15T00:00:00Z').toLocaleDateString('en-US', { month: long ? 'long' : 'short', year: 'numeric', timeZone: 'UTC' });
const dayName = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

export function reportFileName(d: ReportData) {
  return `${(d.club.name || 'Tira').replace(/[^\w-]+/g, '_')}_report_${d.from}_to_${d.to}.xlsx`;
}

export async function buildWorkbook(ExcelJS: any, d: ReportData): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = d.club.name || 'Tira';
  wb.created = new Date();
  wb.title = `${d.club.name} business report`;
  const f = d.finance, g = d.growth, tz = d.club.timezone || 'Asia/Manila';
  const period = `${dayName(d.from)} – ${dayName(d.to)}`;
  const generated = new Date().toLocaleString('en-US', { timeZone: tz, dateStyle: 'long', timeStyle: 'short' });

  // ── helpers ──
  const sheet = (name: string, widths: number[], landscape = false) => {
    const ws = wb.addWorksheet(name, {
      views: [{ showGridLines: false }],
      pageSetup: { paperSize: 9, orientation: landscape ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
                   margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 } },
      headerFooter: { oddFooter: `&L&8${d.club.name} · ${period}&R&8Page &P of &N` },
    });
    ws.columns = widths.map((w) => ({ width: w }));
    return ws;
  };
  const title = (ws: any, text: string, sub: string, cols: number) => {
    ws.mergeCells(1, 1, 1, cols);
    const t = ws.getCell(1, 1);
    t.value = text; t.font = { name: FONT, size: 18, bold: true, color: { argb: CREAM } };
    t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INK } };
    t.alignment = { vertical: 'middle', indent: 1 };
    ws.getRow(1).height = 34;
    ws.mergeCells(2, 1, 2, cols);
    const s = ws.getCell(2, 1);
    s.value = sub; s.font = { name: FONT, size: 10, color: { argb: INK } };
    s.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: VOLT } };
    s.alignment = { vertical: 'middle', indent: 1 };
    ws.getRow(2).height = 20;
    return 4;
  };
  const section = (ws: any, r: number, text: string, cols: number) => {
    ws.mergeCells(r, 1, r, cols);
    const c = ws.getCell(r, 1);
    c.value = text.toUpperCase(); c.font = { name: FONT, size: 11, bold: true, color: { argb: INK } };
    c.border = { bottom: { style: 'medium', color: { argb: INK } } };
    ws.getRow(r).height = 22;
    return r + 1;
  };
  const header = (ws: any, r: number, labels: string[], align: ('left' | 'right' | 'center')[] = []) => {
    labels.forEach((l, i) => {
      const c = ws.getCell(r, i + 1);
      c.value = l; c.font = { name: FONT, size: 10, bold: true, color: { argb: CREAM } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INK } };
      c.alignment = { vertical: 'middle', horizontal: align[i] ?? (i === 0 ? 'left' : 'right'), wrapText: true, indent: i === 0 ? 1 : 0 };
    });
    ws.getRow(r).height = 30;
    return r + 1;
  };
  const row = (ws: any, r: number, values: any[], fmts: (string | null)[] = [], opts: { zebra?: boolean; bold?: boolean; total?: boolean } = {}) => {
    values.forEach((v, i) => {
      const c = ws.getCell(r, i + 1);
      c.value = v;
      c.font = { name: FONT, size: 10, bold: !!(opts.bold || opts.total), color: { argb: INK } };
      if (fmts[i]) c.numFmt = fmts[i];
      c.alignment = { vertical: 'middle', horizontal: i === 0 ? 'left' : typeof v === 'string' && !fmts[i] ? 'left' : 'right', indent: i === 0 ? 1 : 0 };
      c.border = opts.total ? { top: { style: 'thin', color: { argb: INK } }, bottom: { style: 'double', color: { argb: INK } } }
                            : { bottom: { style: 'hair', color: { argb: LINE } } };
      if (opts.zebra) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SOFT } };
    });
    ws.getRow(r).height = 18;
    return r + 1;
  };
  const note = (ws: any, r: number, text: string, cols: number) => {
    ws.mergeCells(r, 1, r, cols);
    const c = ws.getCell(r, 1);
    c.value = text; c.font = { name: FONT, size: 9, italic: true, color: { argb: MUTED } };
    c.alignment = { wrapText: true, vertical: 'top', indent: 1 };
    ws.getRow(r).height = Math.max(15, Math.ceil(text.length / 110) * 13);
    return r + 1;
  };

  // ── 1. Summary ──
  {
    const ws = sheet('Summary', [36, 18, 18, 14, 4]);
    let r = title(ws, `${d.club.name} · Business report`, `${period}   ·   Prepared ${generated}`, 4);
    const prevIn = f.prev?.in ?? 0, prevOut = f.prev?.out ?? 0, prevNet = f.prev?.net ?? 0;
    const chg = (a: number, b: number) => (b ? (a - b) / Math.abs(b) : null);
    r = section(ws, r, 'Money', 4);
    r = header(ws, r, ['Measure', 'This period', 'Period before', 'Change']);
    const moneyRows: [string, number, number | null][] = [
      ['Money in', f.totals.in, prevIn], ['Money out', f.totals.out, prevOut], ['Net (in − out)', f.totals.net, prevNet],
    ];
    moneyRows.forEach(([k, v, p], i) => { r = row(ws, r, [k, pesos(v), p === null ? '' : pesos(p), p === null ? '' : chg(v, p)], [null, PESO, PESO, PCT], { zebra: i % 2 === 1, bold: k.startsWith('Net') }); });
    r = row(ws, r, ['Margin', ratio(f.totals.net, f.totals.in), '', ''], [null, PCT], {});
    r = row(ws, r, ['Refunds sent', pesos(f.totals.refunds), '', ''], [null, PESO], { zebra: true });
    r = row(ws, r, ['Still to collect (played, unpaid)', pesos(f.open.to_collect), '', ''], [null, PESO], {});
    r = row(ws, r, ['Booked ahead (confirmed, not played yet)', pesos(f.open.ahead), '', ''], [null, PESO], { zebra: true });
    r = row(ws, r, ['Lost to no-shows', pesos(f.open.no_show_lost), '', ''], [null, PESO], {});
    r += 1;
    r = section(ws, r, 'Courts', 4);
    r = header(ws, r, ['Measure', 'Value', '', '']);
    const courtIn = (f.by_court ?? []).reduce((s: number, x: any) => s + x.cents, 0);
    r = row(ws, r, ['Court-hours played', f.play.hours, '', ''], [null, '#,##0.0']);
    r = row(ws, r, ['Court-hours open', f.play.open_hours, '', ''], [null, '#,##0.0'], { zebra: true });
    r = row(ws, r, ['Courts used', ratio(f.play.hours, f.play.open_hours), '', ''], [null, PCT]);
    r = row(ws, r, ['Earned per court-hour played', f.play.hours ? pesos(courtIn) / f.play.hours : 0, '', ''], [null, PESO], { zebra: true });
    r = row(ws, r, ['Games played', f.play.bookings, '', ''], [null, '#,##0']);
    r += 1;
    r = section(ws, r, 'Players', 4);
    r = header(ws, r, ['Measure', 'Value', '', '']);
    const p = g.players, fr = g.range;
    r = row(ws, r, ['Players who played', p.active, '', ''], [null, '#,##0']);
    r = row(ws, r, ['New players (first game)', p.new, '', ''], [null, '#,##0'], { zebra: true });
    r = row(ws, r, ['Played 2 or more times', ratio(p.repeat, p.active), '', ''], [null, PCT]);
    r = row(ws, r, ['New players back within 30 days', p.back30_base ? ratio(p.back30, p.back30_base) : 'not enough data yet', '', ''], [null, p.back30_base ? PCT : '@'], { zebra: true });
    r = row(ws, r, ['Average games per player', p.avg_games, '', ''], [null, '0.0']);
    r = row(ws, r, ['Players, all time', p.lifetime, '', ''], [null, '#,##0'], { zebra: true });
    r = row(ws, r, ['No-show rate (online bookings)', ratio(fr.no_show, fr.confirmed), '', ''], [null, PCT]);
    r = row(ws, r, ['Cancel rate (online bookings)', ratio(fr.cancelled, fr.confirmed), '', ''], [null, PCT], { zebra: true });
    if (d.feedback?.count) r = row(ws, r, [`Average rating (${d.feedback.count} ratings)`, Number(d.feedback.avg), '', ''], [null, '0.00" / 5"']);
    r += 1;
    r = note(ws, r, 'Money is counted on the day it was received (cash basis): reservation fees when the desk confirmed them, the rest when paid at the desk, sales when sold. Court time paid from a prepaid package is not counted again; the package was counted when sold. "Players" counts people with a name on file; walk-ins without one count as games only.', 4);
    ws.getColumn(4).numFmt = PCT;
  }

  // ── 2. Monthly ──
  {
    const ws = sheet('Monthly', [18, 14, 14, 14, 11, 11, 9, 9, 9, 10, 10, 10, 10, 10], true);
    let r = title(ws, 'Month by month', 'The last 12 months, whatever the period above', 14);
    const head = ['Month', 'Money in', 'Money out', 'Net', 'Courts used', 'Hours played', 'Games', 'Players', 'New', 'Returning', 'Booked online', 'No-show', 'Cancelled', 'Sign-ups'];
    const hr = r;
    r = header(ws, r, head);
    const money = new Map<string, any>((f.months ?? []).map((m: any) => [m.m, m]));
    const first = r;
    (g.months ?? []).forEach((m: any, i: number) => {
      const mm = money.get(m.m) ?? { in: 0, out: 0 };
      r = row(ws, r, [monthName(m.m), pesos(mm.in), pesos(mm.out), pesos(mm.in - mm.out), ratio(m.played_hours, m.open_hours), Number(m.played_hours), m.games,
        m.players, m.new_players, m.players - m.new_players, ratio(m.online, m.games), ratio(m.no_shows, m.bookings), ratio(m.cancels, m.bookings), m.signups],
        [null, PESO0, PESO0, PESO0, PCT, '#,##0.0', '#,##0', '#,##0', '#,##0', '#,##0', PCT, PCT, PCT, '#,##0'], { zebra: i % 2 === 1 });
    });
    const last = r - 1;
    const sum = (col: string) => ({ formula: `SUM(${col}${first}:${col}${last})` });
    r = row(ws, r, ['12-month total', sum('B'), sum('C'), sum('D'), '', sum('F'), sum('G'), '', sum('I'), '', '', '', '', sum('N')],
      [null, PESO0, PESO0, PESO0, null, '#,##0.0', '#,##0', null, '#,##0', null, null, null, null, '#,##0'], { total: true });
    ws.views = [{ state: 'frozen', xSplit: 1, ySplit: hr, showGridLines: false }];
    ws.addConditionalFormatting({ ref: `E${first}:E${last}`, rules: [{ type: 'dataBar', priority: 1, cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: 1 }], color: { argb: 'FF5BE38A' } }] });
    ws.addConditionalFormatting({ ref: `B${first}:B${last}`, rules: [{ type: 'dataBar', priority: 2, cfvo: [{ type: 'min' }, { type: 'max' }], color: { argb: 'FFC8F169' } }] });
    r += 1;
    note(ws, r, 'Courts used = hours played ÷ hours the courts were open. Returning = played this month and had played before. No-show and cancelled are shares of that month\'s bookings.', 14);
  }

  // ── 3. Retention ──
  {
    const ws = sheet('Retention', [22, 12, 16, 16, 16]);
    let r = title(ws, 'Who comes back', 'Of the players whose first game was in a month, the share who played again later', 5);
    const hr = r;
    r = header(ws, r, ['First game in', 'Players', '1 month later', '2 months later', '3 months later']);
    const first = r;
    const cohorts = [...(g.cohorts ?? [])].reverse();
    cohorts.forEach((c: any, i: number) => {
      r = row(ws, r, [monthName(c.m), c.size, ...c.r.map((n: number | null) => (n === null ? '—' : ratio(n, c.size)))],
        [null, '#,##0', PCT, PCT, PCT], { zebra: i % 2 === 1 });
    });
    if (cohorts.length) {
      ws.addConditionalFormatting({ ref: `C${first}:E${r - 1}`, rules: [{ type: 'colorScale', priority: 1,
        cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: 0.6 }], color: [{ argb: 'FFFFFFFF' }, { argb: 'FF9BD86A' }] }] });
    } else r = note(ws, r, 'Not enough history yet.', 5);
    ws.views = [{ state: 'frozen', ySplit: hr, showGridLines: false }];
    r += 1;
    note(ws, r, '"—" means that month has not happened yet. The current month is still filling in, so its numbers will rise.', 5);
  }

  // ── 4. Breakdown ──
  {
    const ws = sheet('Breakdown', [30, 16, 12, 4]);
    let r = title(ws, 'Where the money came from', period, 3);
    const block = (name: string, rows: [string, number][], out = false) => {
      r = section(ws, r, name, 3);
      r = header(ws, r, ['', out ? 'Amount out' : 'Amount in', 'Share']);
      const total = rows.reduce((s, x) => s + x[1], 0);
      if (!rows.length || !total) { r = note(ws, r, 'Nothing in this period.', 3); r += 1; return; }
      rows.forEach(([k, v], i) => { r = row(ws, r, [k, pesos(v), ratio(v, total)], [null, PESO, PCT], { zebra: i % 2 === 1 }); });
      r = row(ws, r, ['Total', pesos(total), 1], [null, PESO, PCT], { total: true });
      r += 1;
    };
    block('By court', (f.by_court ?? []).map((x: any) => [x.court, x.cents]));
    block('By payment method', (f.by_method ?? []).map((x: any) => [METHOD[x.method] ?? x.method, x.cents]));
    block('Online vs desk', (f.by_channel ?? []).map((x: any) => [x.source === 'desk' ? 'Walk-in + phone (desk)' : 'Online', x.cents]));
    block('By weekday (when the game was)', [1, 2, 3, 4, 5, 6, 0].map((w) => [DOW[w], (f.by_weekday ?? []).find((x: any) => x.dow === w)?.cents ?? 0]));
    block('By start hour', (f.by_hour ?? []).map((x: any) => [`${((x.h + 11) % 12) + 1}:00 ${x.h < 12 ? 'AM' : 'PM'}`, x.cents]));
    block('Costs by category', (f.costs ?? []).map((x: any) => [CAT[x.category] ?? x.category, x.cents]), true);
    block('Top players', (f.top ?? []).map((x: any) => [`${x.who} (${x.visits} ${x.visits === 1 ? 'game' : 'games'})`, x.cents]));
  }

  // ── 5. Ledger ──
  {
    const ws = sheet('Ledger', [13, 10, 17, 38, 22, 11, 14, 14], true);
    let r = title(ws, 'Every peso in and out', `${period} · ${d.ledger.length} entries`, 8);
    const hr = r;
    r = header(ws, r, ['Date', 'Time', 'Type', 'Description', 'Customer', 'Court', 'Method', 'Amount'], ['left', 'left', 'left', 'left', 'left', 'left', 'left', 'right']);
    const first = r;
    d.ledger.slice().reverse().forEach((x: any, i: number) => {
      const at = new Date(x.at);
      const local = new Date(at.toLocaleString('en-US', { timeZone: tz }));
      const day = new Date(Date.UTC(local.getFullYear(), local.getMonth(), local.getDate()));
      const desc = x.kind === 'sale' || x.kind === 'expense' || x.kind === 'equipment'
        ? (x.label || '').replace(/^(\w+): /, (_: string, k: string) => (CAT[k] ?? k.charAt(0).toUpperCase() + k.slice(1)) + ': ')
        : x.ref_code ? `Booking ${x.ref_code}` : '';
      r = row(ws, r, [day, at.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }), KIND[x.kind] ?? x.kind, desc,
        x.who || '', x.court || '', METHOD[x.method] ?? x.method ?? '', pesos(x.cents)],
        ['mmm d, yyyy', null, null, null, null, null, null, PESO], { zebra: i % 2 === 1 });
      if (x.cents < 0) ws.getCell(r - 1, 8).font = { name: FONT, size: 10, color: { argb: RED } };
    });
    const last = r - 1;
    if (last >= first) {
      r = row(ws, r, ['Money in', '', '', '', '', '', '', { formula: `SUMIF(H${first}:H${last},">0")` }], [null, null, null, null, null, null, null, PESO], { bold: true });
      r = row(ws, r, ['Money out', '', '', '', '', '', '', { formula: `-SUMIF(H${first}:H${last},"<0")` }], [null, null, null, null, null, null, null, PESO], { bold: true });
      r = row(ws, r, ['Net', '', '', '', '', '', '', { formula: `SUM(H${first}:H${last})` }], [null, null, null, null, null, null, null, PESO], { total: true });
      ws.getCell(r - 1, 8).font = { name: FONT, size: 10, bold: true, color: { argb: GREEN } };
      ws.autoFilter = { from: { row: hr, column: 1 }, to: { row: last, column: 8 } };
    } else note(ws, r, 'No money moved in this period.', 8);
    ws.views = [{ state: 'frozen', ySplit: hr, showGridLines: false }];
  }

  // ── 6. Ratings ──
  if (d.feedback?.count) {
    const ws = sheet('Ratings', [14, 22, 10, 60]);
    let r = title(ws, 'What players said', `${d.feedback.count} ratings · average ${Number(d.feedback.avg).toFixed(2)} of 5`, 4);
    r = header(ws, r, ['Date', 'Player', 'Stars', 'Comment']);
    (d.feedback.recent ?? []).forEach((x: any, i: number) => {
      r = row(ws, r, [new Date(x.at).toLocaleDateString('en-US', { timeZone: tz, month: 'short', day: 'numeric', year: 'numeric' }), x.who || '',
        '★'.repeat(x.stars) + '☆'.repeat(5 - x.stars), x.comment || ''], [], { zebra: i % 2 === 1 });
      ws.getCell(r - 1, 4).alignment = { wrapText: true, vertical: 'middle' };
      ws.getCell(r - 1, 3).font = { name: FONT, size: 11, color: { argb: 'FFB8860B' } };
    });
  }

  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}
