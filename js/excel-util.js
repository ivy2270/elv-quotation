// 報價單 Excel 產生工具（純函式；XLSX 由呼叫端傳入，方便測試）
//
// 版面：上方報價資訊 → 明細表（設備在前、工資在後）→ 合計 → （有成本權限者）成本與毛利 → 條款與內部備註
// 公式：金額、各項小計、專案價、營業稅、總計、成本、毛利都是 Excel 公式，
//       修改數量、單價、折讓或「開立發票」欄位，合計會自動重算。
//       「折讓」是輸入值（專案價 ＝ 明細小計 − 折讓）。
// 公式的算法與系統一致：金額 ＝ 四捨五入（數量 × 單價）、稅額 ＝ 四捨五入（專案價 × 5%）

const CAT = { equipment: '設備', labor: '安裝工資' };

export function buildQuoteWorkbook(XLSX, q) {
  const items = [
    ...q.items.filter((i) => i.category === 'equipment'),
    ...q.items.filter((i) => i.category === 'labor'),
  ];
  const n = items.length;
  const canCost = !!q.canCost;
  const lastCol = canCost ? 11 : 8;

  const ws = {};
  const put = (r, c, cell) => { ws[XLSX.utils.encode_cell({ r, c })] = cell; };
  const str = (v) => ({ t: 's', v: String(v ?? '') });
  const num = (v, f, z = '#,##0') => ({ t: 'n', v, z, ...(f ? { f } : {}) });

  // ── 報價資訊（第 1～7 列；「開立發票」在 B7，稅額公式會引用它）
  const info = [
    ['報價單編號', q.quote_no], ['狀態', q.status_label], ['客戶', q.customer_name], ['案件', q.project_name],
    ['報價日期', q.date || ''], ['有效期限', q.valid_until || ''], ['開立發票', q.invoice ? '是' : '否'],
  ];
  info.forEach(([k, v], i) => { put(i, 0, str(k)); put(i, 1, str(v)); });

  // ── 明細表頭（第 9 列）與明細（第 10 列起）
  const headers = ['分類', '類別', '品名', '規格', '數量', '單位', '單價', '金額', '備註'];
  if (canCost) headers.push('成本單價', '成本小計', '毛利');
  headers.forEach((h, c) => put(8, c, str(h)));

  const first = 10; // 明細第一列的 Excel 列號
  const last = Math.max(first, 9 + n); // 明細最後一列（沒有明細時也保留一列，公式範圍才有效）
  let eq = 0, lb = 0, cost = 0;
  items.forEach((it, i) => {
    const r = 9 + i;
    const x = r + 1; // Excel 列號
    const qty = Number(it.qty) || 0;
    const price = Number(it.unit_price) || 0;
    const amount = Math.round(qty * price);
    if (it.category === 'equipment') eq += amount; else lb += amount;

    put(r, 0, str(CAT[it.category]));
    put(r, 1, str(it.subcategory));
    put(r, 2, str(it.name));
    put(r, 3, str(it.spec));
    put(r, 4, { t: 'n', v: qty });
    put(r, 5, str(it.unit));
    put(r, 6, num(price));
    put(r, 7, num(amount, `ROUND(E${x}*G${x},0)`));
    put(r, 8, str(it.note));
    if (canCost) {
      const c = Number(it.cost_price) || 0;
      const sub = Math.round(qty * c);
      cost += sub;
      put(r, 9, num(c));
      put(r, 10, num(sub, `ROUND(E${x}*J${x},0)`));
      put(r, 11, num(amount - sub, `H${x}-K${x}`));
    }
  });

  // ── 合計（明細後空一列）
  const t0 = 9 + n + 1;
  const row = (k) => t0 + k + 1; // 第 k 個合計列的 Excel 列號
  const [eqR, lbR, subR, discR, netR, taxR, totR] = [0, 1, 2, 3, 4, 5, 6].map(row);

  const disc = Number(q.discount) || 0;
  const sub = eq + lb;
  const net = sub - disc;
  const tax = q.invoice ? Math.round(net * 0.05) : 0;

  const label = (k, text) => put(t0 + k, 6, str(text));
  label(0, '設備小計');
  put(t0, 7, num(eq, `SUMIF($A$${first}:$A$${last},"設備",$H$${first}:$H$${last})`));
  label(1, '工資小計');
  put(t0 + 1, 7, num(lb, `SUMIF($A$${first}:$A$${last},"安裝工資",$H$${first}:$H$${last})`));
  label(2, '明細小計');
  put(t0 + 2, 7, num(sub, `H${eqR}+H${lbR}`));
  label(3, '折讓（可修改）');
  put(t0 + 3, 7, num(disc));
  label(4, '專案價');
  put(t0 + 4, 7, num(net, `H${subR}-H${discR}`));
  label(5, '營業稅 5%');
  put(t0 + 5, 7, num(tax, `IF($B$7="是",ROUND(H${netR}*0.05,0),0)`));
  label(6, '總計');
  put(t0 + 6, 7, num(net + tax, `H${netR}+H${taxR}`));

  let end = t0 + 6;
  if (canCost) {
    const c0 = t0 + 8;
    const costR = c0 + 1;
    const marR = c0 + 2;
    const gross = net - cost;
    put(c0, 6, str('成本合計（內部）'));
    put(c0, 7, num(cost, `SUM(K${first}:K${last})`));
    put(c0 + 1, 6, str('毛利（專案價 − 成本）'));
    put(c0 + 1, 7, num(gross, `H${netR}-H${costR}`));
    put(c0 + 2, 6, str('毛利率'));
    put(c0 + 2, 7, num(net > 0 ? gross / net : 0, `IF(H${netR}>0,H${marR}/H${netR},0)`, '0.0%'));
    end = c0 + 2;
  }

  // ── 條款與內部備註
  let r = end + 2;
  put(r, 0, str('條款／備註說明')); put(r, 1, str(q.terms)); r += 1;
  put(r, 0, str('內部備註')); put(r, 1, str(q.note));
  end = r;

  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: end, c: lastCol } });
  ws['!cols'] = [
    { wch: 10 }, { wch: 12 }, { wch: 30 }, { wch: 40 }, { wch: 8 }, { wch: 6 },
    { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 12 }, { wch: 12 }, { wch: 12 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '報價明細');
  return wb;
}
