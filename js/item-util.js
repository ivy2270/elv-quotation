// 複製品項時的名稱：在名稱後加上 (1)，已經有同名就改 (2)、(3)…
// 原本名稱已經帶有 (數字) 時，先拿掉再重新編號，例如「Camera(1)」複製出來是「Camera(2)」，不會變成「Camera(1)(1)」。
// existing：目前品項庫裡的名稱清單（不分大小寫比對）
export function copyName(name, existing) {
  const original = String(name ?? '').trim();
  const base = original.replace(/\s*\(\d+\)\s*$/, '').trim() || original;
  const taken = new Set((existing || []).map((n) => String(n).trim().toLowerCase()));
  for (let i = 1; i < 1000; i++) {
    const candidate = `${base}(${i})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base}(複製)`;
}
