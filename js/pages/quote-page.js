import { store, api, toast, fmt, QUOTE_STATUS, QUOTE_STATUS_CLASS } from '../store.js';
import { buildQuoteWorkbook } from '../excel-util.js';
import { moveLine, stepLine } from '../line-util.js';

const { ref, reactive, computed, watch, nextTick, onMounted, onBeforeUnmount } = Vue;

const SECTIONS = [
  { key: 'equipment', label: '設備' },
  { key: 'labor', label: '安裝工資' },
];

let seq = 0;

export default {
  name: 'QuotePage',
  props: ['id'],
  setup(props) {
    const data = ref(null);
    const dirty = ref(false);
    const saving = ref(false);
    const picker = ref(null);

    const form = reactive({
      invoice_flag: false,
      valid_until: '',
      terms: '',
      note: '',
      show_discount_line: false, // 預設不顯示「優惠折讓」金額
      bank_display: 'both',      // 匯款帳戶顯示：both 兩個 / 1 帳戶一 / 2 帳戶二（只有 admin 能改）
      discount: 0,        // 折讓金額（差額），資料庫存的是這個
      finalInput: '',     // 使用者輸入的「專案價」原始字串
      typedSubtotal: 0,   // 輸入議價金額當下的明細小計，用來偵測之後小計是否變動
      items: [],
    });

    const canCost = computed(() => !!store.user.can_see_cost);
    const editable = computed(() => !!data.value && data.value.quote.status === 'draft');

    // ───── 載入 / 填入表單 ─────
    const toLine = (it) => ({
      _k: ++seq, id: it.id || null, item_id: it.item_id || null, category: it.category,
      subcategory: it.subcategory || '', name: it.name || '', spec: it.spec || '', unit: it.unit || '式',
      qty: it.qty, unit_price: it.unit_price, cost_price: it.cost_price, note: it.note || '', open: false,
    });

    function fill(d) {
      data.value = d;
      const q = d.quote;
      form.invoice_flag = !!q.invoice_flag;
      form.valid_until = q.valid_until || '';
      form.terms = q.terms_snapshot || '';
      form.note = q.note || '';
      form.show_discount_line = !!q.show_discount_line;
      form.bank_display = q.bank_display || 'both';
      form.discount = q.discount_amount;
      form.typedSubtotal = q.subtotal;
      form.finalInput = q.discount_amount > 0 ? String(q.net_amount) : '';
      form.items = d.items.map(toLine);
      nextTick(() => { dirty.value = false; initSortables(); });
    }

    async function load() {
      try { fill(await api('/api/quotes/' + props.id)); }
      catch (e) { toast(e.message); }
    }

    watch(form, () => { dirty.value = true; }, { deep: true });

    function warnLeave(e) {
      if (dirty.value && editable.value) { e.preventDefault(); e.returnValue = ''; }
    }
    // 收款帳戶的名稱（只有 admin 需要，用在「匯款帳戶顯示」的選項文字）
    const accounts = ref([]);
    async function loadAccounts() {
      if (!store.user || store.user.role !== 'admin') return;
      try { accounts.value = (await api('/api/settings')).company.accounts || []; } catch { /* 非必要 */ }
    }
    const acctText = (i) => {
      const a = accounts.value[i] || {};
      return `帳戶${i === 0 ? '一' : '二'}${a.label ? '（' + a.label + '）' : ''}${a.bank_name ? ' ' + a.bank_name : ''}`;
    };

    onMounted(() => { window.addEventListener('beforeunload', warnLeave); load(); loadAccounts(); loadMeta(); });
    onBeforeUnmount(() => { window.removeEventListener('beforeunload', warnLeave); destroySortables(); });

    // ───── 計算（與後端同一套公式） ─────
    const lineAmount = (it) => Math.round((Number(it.qty) || 0) * (Number(it.unit_price) || 0));
    const linesOf = (cat) => form.items.filter((i) => i.category === cat);

    const sumEq = computed(() => linesOf('equipment').reduce((s, i) => s + lineAmount(i), 0));
    const sumLb = computed(() => linesOf('labor').reduce((s, i) => s + lineAmount(i), 0));
    const subtotal = computed(() => sumEq.value + sumLb.value);
    const net = computed(() => subtotal.value - form.discount);
    const tax = computed(() => (form.invoice_flag ? Math.round(net.value * 0.05) : 0));
    const total = computed(() => net.value + tax.value);
    const discountInvalid = computed(() => form.discount < 0 || form.discount > subtotal.value);
    const discountPct = computed(() =>
      form.discount > 0 && subtotal.value > 0 ? ((form.discount / subtotal.value) * 100).toFixed(1) : '');
    const subtotalChanged = computed(() => form.discount > 0 && subtotal.value !== form.typedSubtotal);

    // 輸入框顯示：有折讓時顯示目前的議價後金額（明細變動時會跟著變），否則顯示使用者輸入的字
    const finalShown = computed(() => (form.discount > 0 ? String(net.value) : form.finalInput));

    function onFinal(ev) {
      form.finalInput = ev.target.value;
      const v = form.finalInput.trim();
      if (v === '') form.discount = 0;
      else {
        const n = Math.round(Number(v));
        form.discount = Number.isFinite(n) ? subtotal.value - n : 0;
      }
      form.typedSubtotal = subtotal.value;
    }

    const costTotal = computed(() =>
      form.items.reduce((s, i) => s + Math.round((Number(i.qty) || 0) * (Number(i.cost_price) || 0)), 0));

    // 顯示用：草稿用即時計算，其他狀態用資料庫的值
    const T = computed(() => {
      if (editable.value || !data.value) {
        return { eq: sumEq.value, lb: sumLb.value, sub: subtotal.value, disc: form.discount, net: net.value, tax: tax.value, total: total.value };
      }
      const q = data.value.quote;
      return { eq: q.subtotal_equipment, lb: q.subtotal_labor, sub: q.subtotal, disc: q.discount_amount, net: q.net_amount, tax: q.tax_amount, total: q.total_amount };
    });

    const margin = computed(() => {
      if (!canCost.value) return null;
      if (!editable.value && data.value && data.value.margin) {
        const m = data.value.margin;
        return { cost: m.cost_total, gross: m.gross, rate: m.rate };
      }
      const gross = net.value - costTotal.value;
      return { cost: costTotal.value, gross, rate: net.value > 0 ? gross / net.value : null };
    });

    // ───── 拖曳排序（SortableJS）─────
    // 設備、工資兩區各是一個清單，可以在區內換順序，也可以拖到另一區（自動改分類）。
    // SortableJS 會直接搬動畫面上的元素，所以放下後先把元素搬回原位，再改資料，讓 Vue 依資料重新排版，避免兩邊打架。
    const lists = {};
    const sortables = [];
    const setList = (cat, el) => { if (el) lists[cat] = el; };
    const rowsOf = (el) => Array.from(el.children).filter((c) => c.classList.contains('line-row'));

    function destroySortables() { while (sortables.length) sortables.pop().destroy(); }

    function initSortables() {
      destroySortables();
      if (!editable.value || !window.Sortable) return;
      for (const el of Object.values(lists)) {
        if (!el || !el.isConnected) continue;
        sortables.push(new window.Sortable(el, {
          group: 'lines', handle: '.drag-handle', draggable: '.line-row', animation: 120,
          ghostClass: 'opacity-40', delay: 100, delayOnTouchOnly: true, touchStartThreshold: 4,
          onEnd(evt) {
            const { from, to, item, oldIndex, newIndex } = evt;
            if (oldIndex === undefined || newIndex === undefined) return;
            to.removeChild(item);
            from.insertBefore(item, rowsOf(from)[oldIndex] || null);
            if (from === to && oldIndex === newIndex) return;
            moveLine(form.items, from.dataset.cat, oldIndex, to.dataset.cat, newIndex);
          },
        }));
      }
    }

    // 顯示密度：精簡（一列一項，只看價格數量）／詳細（每列下面多顯示規格與備註）
    const viewMode = ref('compact');

    // 電腦版每一列的欄寬：拖曳把手｜類別｜品名｜數量｜單位｜單價｜金額｜（成本）｜操作
    const GRID = 'md:grid-cols-[1.75rem_7rem_minmax(0,1fr)_4.5rem_3.5rem_6.5rem_6.5rem_5.5rem]';
    const GRID_COST = 'md:grid-cols-[1.75rem_7rem_minmax(0,1fr)_4.5rem_3.5rem_6.5rem_6.5rem_6rem_5.5rem]';
    const rowGrid = computed(() => (canCost.value ? GRID_COST : GRID));

    // 類別輸入框的建議清單（品項庫裡已有的類別）
    const metaSubs = ref([]);
    async function loadMeta() {
      try { metaSubs.value = (await api('/api/items/meta')).subcategories || []; } catch { /* 非必要 */ }
    }

    // ───── 明細操作 ─────
    function addBlank(category) {
      form.items.push(toLine({ category, qty: 1, unit_price: 0, unit: '式', cost_price: 0 }));
      form.items[form.items.length - 1].open = true;
    }

    function remove(it) { form.items.splice(form.items.indexOf(it), 1); }

    // 上下箭頭（拖曳的備援）：只在同一區內移動
    function move(it, dir) { stepLine(form.items, it, dir); }

    // ───── 把「自訂」的明細存入品項庫（admin；自訂明細預設不會進品項庫）─────
    async function createLibraryItem(it) {
      const body = {
        category: it.category, subcategory: it.subcategory, name: it.name, spec: it.spec,
        unit: it.unit || '式', unit_price: Number(it.unit_price) || 0,
      };
      if (canCost.value) body.cost_price = Number(it.cost_price) || 0;
      const r = await api('/api/items', { method: 'POST', body: JSON.stringify(body) });
      it.item_id = r.item.id; // 這一行從此連結到品項庫的品項；記得儲存報價單
    }

    async function saveToLibrary(it) {
      if (!it.name.trim()) { toast('請先填寫品名'); return; }
      if (!confirm(`把「${it.name}」存入品項庫？之後報價就可以直接搜尋使用。`)) return;
      try {
        await createLibraryItem(it);
        toast('已存入品項庫（記得儲存報價單）');
      } catch (e) { toast(e.message); }
    }

    // ───── 把這份報價單的品項存成套組（admin）─────
    // 套組只記「品項庫的品項 + 數量」，單價永遠跟品項庫一致；沒連結品項庫的自訂品項要先決定：存入品項庫，或略過。
    const bundleDlg = ref(null);
    const bundleLines = () => form.items.filter((it) => it.name.trim() && Number(it.qty) > 0);

    function openBundleDlg() {
      const lines = bundleLines();
      if (!lines.length) { toast('報價單沒有可存入套組的品項'); return; }
      const custom = lines.filter((it) => !it.item_id).map((it) => it.name);
      bundleDlg.value = {
        name: '', note: '', total: lines.length, custom,
        mode: custom.length && editable.value ? 'library' : 'skip', // library：先存入品項庫；skip：略過自訂品項
        error: '', saving: false,
      };
    }

    async function saveBundle() {
      const d = bundleDlg.value;
      d.error = '';
      if (!d.name.trim()) { d.error = '請輸入套組名稱'; return; }
      d.saving = true;
      try {
        const lines = bundleLines();
        if (d.mode === 'library') {
          for (const it of lines.filter((l) => !l.item_id)) await createLibraryItem(it);
        }
        const items = lines.filter((l) => l.item_id).map((l) => ({ item_id: l.item_id, qty: Number(l.qty) }));
        if (!items.length) { d.error = '沒有已連結品項庫的品項可以存入套組'; d.saving = false; return; }
        await api('/api/bundles', { method: 'POST', body: JSON.stringify({ name: d.name, note: d.note, items }) });
        const linkedNow = d.mode === 'library' && d.custom.length && editable.value;
        bundleDlg.value = null;
        toast(`已存成套組（${items.length} 項）` + (linkedNow ? '；自訂品項已存入品項庫，記得儲存報價單' : ''));
      } catch (e) { d.error = e.message; }
      d.saving = false;
    }

    // ───── 品項搜尋帶入 ─────
    // 記住每一區上次選的類別（同一次編輯期間）
    const lastSub = { equipment: '', labor: '' };

    function openPicker(category) {
      picker.value = {
        category, mode: 'items', q: '', sub: lastSub[category] || '', cats: [], uncat: 0,
        results: [], total: 0, mult: {}, loading: false, added: 0,
      };
      loadPickerCats();
      searchPicker();
    }

    async function loadPickerCats() {
      const p = picker.value;
      try {
        const r = await api('/api/items/categories?category=' + p.category);
        p.cats = r.categories;
        p.uncat = r.uncategorized;
        // 上次選的類別已經沒有品項了，就回到「全部類別」
        if (p.sub && p.sub !== '__none__' && !r.categories.some((c) => c.name === p.sub)) p.sub = '';
      } catch { /* 下拉不重要，失敗就只剩搜尋 */ }
    }

    function onPickerSub() {
      lastSub[picker.value.category] = picker.value.sub;
      searchPicker();
    }

    function setPickerMode(mode) {
      picker.value.mode = mode;
      picker.value.results = [];
      searchPicker();
    }

    let ptimer = null;
    function onPickerSearch() { clearTimeout(ptimer); ptimer = setTimeout(() => searchPicker(), 250); }

    // more = true：接在目前結果後面再載入一頁（「顯示更多」）
    async function searchPicker(more) {
      const p = picker.value;
      if (!p) return;
      p.loading = true;
      try {
        const qs = new URLSearchParams({ limit: 30, offset: more ? p.results.length : 0 });
        if (p.q.trim()) qs.set('q', p.q.trim());
        if (p.mode === 'bundles') {
          const r = await api('/api/bundles?' + qs);
          p.results = more ? p.results.concat(r.bundles) : r.bundles;
          p.total = r.total;
        } else {
          qs.set('category', p.category);
          if (p.sub) qs.set('subcategory', p.sub);
          const r = await api('/api/items?' + qs);
          p.results = more ? p.results.concat(r.items) : r.items;
          p.total = r.total;
        }
      } catch (e) { toast(e.message); }
      p.loading = false;
    }

    // 套組：依套數展開成一般明細行（設備與工資各自進對應的區塊），之後每一行都能照常修改
    async function addBundle(b) {
      const p = picker.value;
      const m = Number(p.mult[b.id] || 1);
      if (!(m > 0)) { toast('套數必須大於 0'); return; }
      try {
        const r = await api('/api/bundles/' + b.id + '/expand?multiplier=' + encodeURIComponent(m));
        for (const l of r.lines) form.items.push(toLine({ ...l, cost_price: l.cost_price ?? 0 }));
        p.added += r.lines.length;
        toast(`已加入「${r.bundle.name}」${r.lines.length} 項` + (r.skipped.length ? `；略過已停用：${r.skipped.join('、')}` : ''));
      } catch (e) { toast(e.message); }
    }

    function addFromItem(it) {
      // 名稱、規格、單價都是複製一份，之後品項庫調價不會影響這份報價
      form.items.push(toLine({
        category: it.category, item_id: it.id, subcategory: it.subcategory, name: it.name, spec: it.spec,
        unit: it.unit, qty: 1, unit_price: it.unit_price, cost_price: it.cost_price ?? 0,
      }));
      picker.value.added += 1;
    }

    // ───── 儲存 / 送出 ─────
    function payload() {
      return {
        invoice_flag: form.invoice_flag,
        valid_until: form.valid_until,
        terms: form.terms,
        note: form.note,
        show_discount_line: form.show_discount_line,
        bank_display: form.bank_display, // 後端只接受 admin 的設定，其他人送來的會被忽略
        discount_amount: form.discount,
        items: form.items.map((it) => ({
          id: it.id, item_id: it.item_id, category: it.category, subcategory: it.subcategory,
          name: it.name, spec: it.spec, unit: it.unit, qty: Number(it.qty) || 0,
          unit_price: Number(it.unit_price) || 0, note: it.note,
          ...(canCost.value ? { cost_price: Number(it.cost_price) || 0 } : {}),
        })),
      };
    }

    function check() {
      if (discountInvalid.value) { toast('專案價不能高於明細小計'); return false; }
      const bad = form.items.findIndex((i) => !i.name.trim());
      if (bad >= 0) { toast('有明細缺少品名，請填寫或刪除'); return false; }
      return true;
    }

    async function save(quiet) {
      if (!check()) return false;
      saving.value = true;
      try {
        fill(await api('/api/quotes/' + props.id, { method: 'PUT', body: JSON.stringify(payload()) }));
        if (!quiet) toast('已儲存');
        saving.value = false;
        return true;
      } catch (e) { toast(e.message); }
      saving.value = false;
      return false;
    }

    async function send() {
      if (!form.items.length) { toast('請先加入明細'); return; }
      if (!confirm('送出後這份報價單會鎖定，無法再修改（要修改請複製為新版本）。確定送出？')) return;
      if (!(await save(true))) return;
      try {
        fill(await api('/api/quotes/' + props.id + '/send', { method: 'POST', body: '{}' }));
        toast('已送出並鎖定');
      } catch (e) { toast(e.message); }
    }

    async function deleteDraft() {
      if (!confirm('確定刪除這份草稿？')) return;
      try {
        const r = await api('/api/quotes/' + props.id, { method: 'DELETE' });
        dirty.value = false;
        location.hash = '#/projects/' + r.project_id;
      } catch (e) { toast(e.message); }
    }

    // ───── 已送出後的操作 ─────
    async function copyNew() {
      try {
        const r = await api('/api/projects/' + data.value.quote.project_id + '/quotes', {
          method: 'POST', body: JSON.stringify({ copy_from: Number(props.id) }),
        });
        location.hash = '#/quotes/' + r.id;
      } catch (e) { toast(e.message); }
    }

    // ───── 客戶版面：預覽、列印 / PDF、分享連結 ─────
    // share.html 和主程式放在同一個資料夾，所以用目前網址推出它的位置
    function viewUrl(query) {
      return location.href.replace(/#.*$/, '').replace(/[^/]*$/, '') + 'share.html?' + query;
    }

    function openView() { window.open(viewUrl('q=' + props.id), '_blank'); }

    async function previewDraft() {
      if (dirty.value && !(await save(true))) return; // 先儲存，預覽才會是最新內容
      openView();
    }

    async function copyLink() {
      const url = viewUrl('t=' + data.value.quote.share_token);
      try {
        await navigator.clipboard.writeText(url);
        toast('已複製分享連結');
      } catch { prompt('請複製這個連結', url); }
    }

    // ───── 分享連結：停用（所有人）、設定期限與重新開啟（admin） ─────
    const SHARE_LABEL = { active: '啟用中', disabled: '已停用', expired: '已過期' };
    const SHARE_CLASS = { active: 'bg-green-100 text-green-700', disabled: 'bg-gray-100 text-gray-700', expired: 'bg-amber-100 text-amber-700' };
    const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const ymd = (d) => (d ? String(d).replace(/-/g, '/') : '');
    const isAdmin = computed(() => !!store.user && store.user.role === 'admin');
    const shareDlg = ref(null);

    const shareExpiryText = computed(() => {
      const q = data.value && data.value.quote;
      if (!q || !q.share_token) return '';
      if (!q.share_expires_at) return '期限：不限期';
      return '期限：' + ymd(q.share_expires_at) + (q.share_expiry_mode === 'valid_until' ? '（跟隨報價有效期限）' : '（自訂）') + '，當天仍可開啟';
    });

    function openShareDlg() {
      const q = data.value.quote;
      const ok = !!q.valid_until && q.valid_until >= today;
      let mode = q.share_expiry_mode === 'none' ? 'none' : q.share_expiry_mode === 'valid_until' && ok ? 'valid_until' : 'custom';
      shareDlg.value = { mode, date: q.share_expires_at && q.share_expires_at >= today ? q.share_expires_at : '', validUntilOk: ok, error: '' };
    }

    async function saveShare() {
      const d = shareDlg.value;
      d.error = '';
      const body = { mode: d.mode };
      if (d.mode === 'custom') {
        if (!d.date) { d.error = '請選擇日期'; return; }
        body.expires_at = d.date;
      }
      try {
        fill(await api('/api/quotes/' + props.id + '/share', { method: 'POST', body: JSON.stringify(body) }));
        shareDlg.value = null;
        toast('分享連結已設定並啟用');
      } catch (e) { d.error = e.message; }
    }

    async function stopShare() {
      if (!confirm('停用後，客戶用這個連結會看不到報價單。確定停用？')) return;
      try {
        fill(await api('/api/quotes/' + props.id + '/share', { method: 'POST', body: JSON.stringify({ enabled: false }) }));
        toast('分享連結已停用');
      } catch (e) { toast(e.message); }
    }

    // ───── 下載 Excel（admin）：完整資料、含公式；有成本權限者另有成本與毛利欄 ─────
    function exportExcel() {
      const q = data.value.quote;
      const toDate = (s) => (s ? new Date(String(s).replace(' ', 'T') + 'Z').toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' }) : '');
      const wb = buildQuoteWorkbook(XLSX, {
        quote_no: q.quote_no, status_label: QUOTE_STATUS[q.status], customer_name: q.customer_name, project_name: q.project_name,
        date: toDate(q.sent_at || q.created_at), valid_until: form.valid_until, invoice: form.invoice_flag, discount: form.discount,
        terms: form.terms, note: form.note, canCost: canCost.value,
        items: form.items.map((i) => ({
          category: i.category, subcategory: i.subcategory, name: i.name, spec: i.spec, qty: Number(i.qty) || 0, unit: i.unit,
          unit_price: Number(i.unit_price) || 0, cost_price: Number(i.cost_price) || 0, note: i.note,
        })),
      });
      XLSX.writeFile(wb, `${q.quote_no}_報價單.xlsx`);
    }

    async function adopt() {
      if (!confirm('採用這個版本？客戶的應收金額會以這一版的總額為準。')) return;
      try {
        await api('/api/projects/' + data.value.quote.project_id + '/adopt', {
          method: 'POST', body: JSON.stringify({ quote_id: Number(props.id) }),
        });
        toast('已採用此版本');
        await load();
      } catch (e) { toast(e.message); }
    }

    async function voidQuote() {
      if (!confirm('確定作廢這個版本？')) return;
      try {
        fill(await api('/api/quotes/' + props.id + '/void', { method: 'POST', body: '{}' }));
        toast('已作廢');
      } catch (e) { toast(e.message); }
    }

    return {
      data, form, dirty, saving, picker, editable, canCost, sections: SECTIONS,
      fmt, QUOTE_STATUS, QUOTE_STATUS_CLASS,
      lineAmount, linesOf, sumEq, sumLb, subtotal, discountInvalid, discountPct, subtotalChanged, finalShown, T, margin,
      onFinal, addBlank, remove, move, openPicker, setPickerMode, onPickerSearch, onPickerSub, searchPicker, addFromItem, addBundle,
      viewMode, rowGrid, setList, metaSubs,
      save, send, deleteDraft, copyNew, adopt, voidQuote,
      openView, previewDraft, copyLink, stopShare, openShareDlg, saveShare, exportExcel, saveToLibrary, acctText, bundleDlg, openBundleDlg, saveBundle,
      isAdmin, shareDlg, shareExpiryText, SHARE_LABEL, SHARE_CLASS, today, ymd,
    };
  },
  template: `
  <div v-if="data" class="pb-28">
    <a :href="'#/projects/' + data.quote.project_id" class="text-sm text-blue-600">← {{ data.quote.project_no }} {{ data.quote.project_name }}</a>

    <!-- 表頭 -->
    <div class="card mt-2">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="font-mono text-lg font-bold">{{ data.quote.quote_no }}</div>
          <div class="text-sm text-gray-500">{{ data.quote.customer_name }} · {{ data.quote.project_name }}</div>
        </div>
        <div class="text-right shrink-0">
          <span class="text-xs px-2 py-0.5 rounded-full" :class="QUOTE_STATUS_CLASS[data.quote.status]">{{ QUOTE_STATUS[data.quote.status] }}</span>
          <div v-if="data.quote.is_adopted" class="text-xs text-green-700 mt-1">✔ 採用中</div>
          <div v-if="editable && dirty" class="text-xs text-amber-600 mt-1">尚未儲存</div>
        </div>
      </div>
      <div v-if="!editable" class="flex flex-wrap gap-2 mt-3">
        <button class="btn" @click="openView">列印 / PDF</button>
        <button v-if="isAdmin" class="btn" @click="exportExcel">下載 Excel</button>
        <button v-if="isAdmin" class="btn" @click="openBundleDlg">存為套組</button>
        <button v-if="data.quote.share_token" class="btn" @click="copyLink">複製分享連結</button>
        <button class="btn" @click="copyNew">複製為新版本</button>
        <button v-if="(data.quote.status === 'sent' || data.quote.status === 'accepted') && !data.quote.is_adopted"
                class="btn btn-primary" @click="adopt">採用此版本</button>
        <button v-if="data.quote.status === 'sent' || data.quote.status === 'accepted'" class="btn text-red-600" @click="voidQuote">作廢</button>
      </div>
      <div v-if="!editable && data.quote.share_token" class="mt-3 border rounded-lg p-3 text-sm">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span class="font-medium">分享連結</span>
            <span class="ml-2 text-xs px-2 py-0.5 rounded-full" :class="SHARE_CLASS[data.quote.share_state]">{{ SHARE_LABEL[data.quote.share_state] }}</span>
          </div>
          <div class="flex gap-4">
            <button v-if="data.quote.share_state === 'active'" class="text-red-600 py-1" @click="stopShare">停用</button>
            <button v-if="isAdmin" class="text-blue-600 py-1" @click="openShareDlg">{{ data.quote.share_state === 'active' ? '調整期限' : '重新開啟' }}</button>
          </div>
        </div>
        <div class="text-xs text-gray-500 mt-1">{{ shareExpiryText }}</div>
        <p v-if="!isAdmin && data.quote.share_state !== 'active'" class="text-xs text-amber-600 mt-1">連結已停用或已過期，需要管理者重新開啟。</p>
      </div>
      <p v-if="!editable && data.quote.status !== 'void'" class="text-xs text-gray-400 mt-1">已鎖定，不能直接修改；需要調整請「複製為新版本」。</p>
      <div v-if="editable" class="mt-3 flex items-center gap-5">
        <button class="text-sm text-blue-600 py-1" @click="previewDraft">預覽客戶版面</button>
        <button v-if="isAdmin" class="text-sm text-blue-600 py-1" @click="exportExcel">下載 Excel</button>
        <button v-if="isAdmin" class="text-sm text-blue-600 py-1" @click="openBundleDlg">存為套組</button>
        <button class="text-sm text-red-600 py-1" @click="deleteDraft">刪除此草稿</button>
      </div>
    </div>

    <!-- 明細（左）＋ 金額與報價資訊（右，電腦版固定在畫面上） -->
    <div class="mt-4 md:grid md:grid-cols-[minmax(0,1fr)_22rem] md:gap-4 md:items-start">
      <div class="min-w-0">
        <!-- 顯示密度 -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs text-gray-400">
            <template v-if="editable">拖曳左邊的 ⋮⋮ 調整順序，也可以拖到另一區（會自動改分類）</template>
          </span>
          <div class="inline-flex rounded-lg border overflow-hidden text-xs bg-white">
            <button class="px-3 py-1.5" :class="viewMode === 'compact' ? 'bg-blue-600 text-white' : ''" @click="viewMode = 'compact'">精簡</button>
            <button class="px-3 py-1.5" :class="viewMode === 'detail' ? 'bg-blue-600 text-white' : ''" @click="viewMode = 'detail'">詳細</button>
          </div>
        </div>

        <section v-for="sec in sections" :key="sec.key" class="mt-3">
          <div class="flex flex-wrap items-center justify-between gap-2 mb-1">
            <h3 class="font-bold">{{ sec.label }}（小計 {{ fmt(sec.key === 'equipment' ? T.eq : T.lb) }}）</h3>
            <div v-if="editable" class="flex gap-2">
              <button class="btn" @click="openPicker(sec.key)">＋ 從品項庫加入</button>
              <button class="btn" @click="addBlank(sec.key)">＋ 自訂</button>
            </div>
          </div>

          <div class="bg-white rounded-lg border">
            <!-- 欄位標題（電腦版） -->
            <div v-if="editable" class="hidden md:grid gap-x-1 px-1 py-1 text-xs text-gray-500 bg-gray-50 border-b rounded-t-lg" :class="rowGrid">
              <span></span><span>類別</span><span>品名</span><span class="text-right">數量</span><span>單位</span>
              <span class="text-right">單價</span><span class="text-right">金額</span>
              <span v-if="canCost" class="text-right">成本單價</span><span></span>
            </div>

            <div class="relative">
              <div :ref="(el) => setList(sec.key, el)" :data-cat="sec.key" class="min-h-[2.5rem]">
                <div v-for="it in linesOf(sec.key)" :key="it._k" class="line-row border-b last:border-b-0">

                  <!-- 編輯：一列一項（手機會自動排成兩行） -->
                  <template v-if="editable">
                    <div class="grid grid-cols-12 gap-x-1 gap-y-0.5 items-center px-1 py-1" :class="rowGrid">
                      <span class="drag-handle order-1 col-span-1 md:order-none md:col-span-1" title="拖曳排序">⋮⋮</span>
                      <input v-model="it.subcategory" list="dl-quote-sub" placeholder="類別" class="cell hidden md:block md:order-none">
                      <input v-model="it.name" placeholder="品名" class="cell order-2 col-span-8 md:order-none md:col-span-1">
                      <input v-model="it.qty" type="number" inputmode="decimal" min="0" step="any" placeholder="數量" class="cell text-right order-4 col-span-3 md:order-none md:col-span-1">
                      <input v-model="it.unit" placeholder="單位" class="cell order-5 col-span-2 md:order-none md:col-span-1">
                      <input v-model="it.unit_price" type="number" inputmode="numeric" min="0" placeholder="單價" class="cell text-right order-6 col-span-4 md:order-none md:col-span-1">
                      <div class="text-right font-medium pr-1 order-7 col-span-3 md:order-none md:col-span-1">{{ fmt(lineAmount(it)) }}</div>
                      <input v-if="canCost" v-model="it.cost_price" type="number" inputmode="numeric" min="0" placeholder="成本" class="cell text-right text-gray-600 order-8 col-span-3 md:order-none md:col-span-1">
                      <div class="flex items-center justify-end order-3 col-span-3 md:order-none md:col-span-1">
                        <button class="px-1.5 py-1 text-gray-500 hover:text-blue-600 whitespace-nowrap" :title="it.open ? '收合' : '規格、備註與更多設定'" @click="it.open = !it.open">{{ (it.spec || it.note) ? '📝' : '' }}{{ it.open ? '▴' : '▾' }}</button>
                        <button class="px-1.5 py-1 text-red-500" aria-label="刪除" @click="remove(it)">✕</button>
                      </div>
                    </div>

                    <div v-if="it.open" class="px-2 pb-2 pt-2 bg-gray-50 border-t grid gap-2 md:grid-cols-2 text-sm">
                      <label class="md:hidden">類別
                        <input v-model="it.subcategory" list="dl-quote-sub" class="inp mt-1"></label>
                      <label>規格說明（可多行）
                        <textarea v-model="it.spec" rows="3" class="inp mt-1"></textarea></label>
                      <label>備註（可多行）
                        <textarea v-model="it.note" rows="3" class="inp mt-1"></textarea></label>
                      <div class="md:col-span-2 flex flex-wrap items-center gap-4 text-xs">
                        <button class="text-gray-600 py-1" @click="move(it, -1)">↑ 上移</button>
                        <button class="text-gray-600 py-1" @click="move(it, 1)">↓ 下移</button>
                        <button v-if="isAdmin && !it.item_id" class="text-blue-600 py-1" @click="saveToLibrary(it)">存入品項庫</button>
                        <span v-if="it.item_id" class="text-gray-400">已連結品項庫</span>
                      </div>
                    </div>
                    <div v-else-if="viewMode === 'detail' && (it.spec || it.note)" class="px-9 pb-1.5 text-xs text-gray-500 whitespace-pre-line line-clamp-2">{{ it.spec }}<span v-if="it.note" class="text-gray-400">{{ it.spec ? '　' : '' }}備註：{{ it.note }}</span></div>
                  </template>

                  <!-- 已鎖定：唯讀 -->
                  <template v-else>
                    <div class="grid grid-cols-12 md:grid-cols-[7rem_minmax(0,1fr)_6rem_6.5rem_6.5rem] gap-x-2 gap-y-0 px-2 py-1.5 text-sm items-baseline">
                      <span class="hidden md:block text-gray-500 truncate">{{ it.subcategory }}</span>
                      <span class="col-span-12 md:col-span-1 font-medium break-words">{{ it.name }}</span>
                      <span class="col-span-4 md:col-span-1 md:text-right text-gray-500">{{ Number(it.qty) }} {{ it.unit }}</span>
                      <span class="col-span-4 md:col-span-1 text-right text-gray-500">{{ fmt(it.unit_price) }}</span>
                      <span class="col-span-4 md:col-span-1 text-right font-semibold">{{ fmt(lineAmount(it)) }}</span>
                    </div>
                    <div v-if="viewMode === 'detail' && (it.spec || it.note)" class="px-2 md:pl-[7.5rem] pb-1.5 text-xs text-gray-500 whitespace-pre-line">{{ it.spec }}<template v-if="it.note"><br v-if="it.spec">備註：{{ it.note }}</template></div>
                  </template>
                </div>
              </div>
              <div v-if="!linesOf(sec.key).length" class="absolute inset-0 flex items-center justify-center text-sm text-gray-400 pointer-events-none px-2 text-center">
                尚無{{ sec.label }}項目<template v-if="editable">，可從品項庫加入，或把另一區的項目拖過來</template>
              </div>
            </div>
          </div>
        </section>
        <datalist id="dl-quote-sub"><option v-for="v in metaSubs" :value="v"></option></datalist>
      </div>

      <aside class="mt-5 md:mt-0 flex flex-col gap-4 md:sticky md:top-14 md:max-h-[calc(100vh-8rem)] md:overflow-y-auto md:overflow-x-hidden">
    <!-- 報價資訊 -->
    <div class="card space-y-3 text-sm md:order-2">
      <h3 class="font-bold">報價資訊</h3>
      <label class="block">有效期限
        <input v-model="form.valid_until" type="date" :disabled="!editable" class="inp mt-1 md:w-60"></label>
      <label class="block">條款 / 備註說明（客戶看得到）
        <textarea v-model="form.terms" rows="4" :disabled="!editable" class="inp mt-1" placeholder="例：付款方式、保固、施工時程…"></textarea></label>
      <label class="block">內部備註（客戶看不到）
        <input v-model="form.note" :disabled="!editable" class="inp mt-1"></label>
      <label v-if="isAdmin" class="block">匯款帳戶顯示（只有管理者能設定；送出後不能再改，要改請複製為新版本）
        <select v-model="form.bank_display" :disabled="!editable" class="inp mt-1 min-w-0 max-w-full">
          <option value="both">兩個帳戶都顯示</option>
          <option value="1">只顯示{{ acctText(0) }}</option>
          <option value="2">只顯示{{ acctText(1) }}</option>
        </select></label>
    </div>

    <!-- 金額 -->
    <div class="card text-sm md:order-1">
      <h3 class="font-bold mb-2">金額</h3>
      <div class="space-y-1">
        <div class="flex justify-between"><span class="text-gray-500">設備小計</span><span>{{ fmt(T.eq) }}</span></div>
        <div class="flex justify-between"><span class="text-gray-500">工資小計</span><span>{{ fmt(T.lb) }}</span></div>
        <div class="flex justify-between border-t pt-1"><span class="text-gray-500">明細小計</span><span>{{ fmt(T.sub) }}</span></div>
      </div>

      <div v-if="editable" class="mt-3">
        <label class="block">專案價（議價後、未稅；不用折讓就留空）
          <input :value="finalShown" @input="onFinal" type="number" inputmode="numeric" min="0" class="inp mt-1 md:w-60" :placeholder="String(T.sub)"></label>
        <p v-if="discountInvalid" class="text-red-600 text-xs mt-1">專案價不能高於明細小計</p>
        <p v-else-if="T.disc > 0" class="text-xs text-gray-500 mt-1">折讓 −{{ fmt(T.disc) }}（約 {{ discountPct }}%）</p>
        <p v-if="subtotalChanged && !discountInvalid" class="text-xs text-amber-600 mt-1">
          ⚠ 明細小計已變動：折讓金額固定為 {{ fmt(T.disc) }}，專案價現在是 {{ fmt(T.net) }}。若要維持原本的專案價，請重新輸入。
        </p>
        <label class="flex items-center gap-2 mt-3"><input type="checkbox" v-model="form.show_discount_line"> 報價單顯示「優惠折讓」金額（預設不顯示；客戶仍可由明細小計與專案價看出差額）</label>
        <label class="flex items-center gap-2 mt-2"><input type="checkbox" v-model="form.invoice_flag"> 開立發票（加 5% 營業稅）</label>
      </div>
      <div v-else class="mt-1 space-y-1">
        <div v-if="T.disc > 0" class="flex justify-between"><span class="text-gray-500">折讓</span><span>−{{ fmt(T.disc) }}</span></div>
      </div>

      <div class="space-y-1 mt-3 border-t pt-2">
        <div class="flex justify-between"><span class="text-gray-500">專案價（未稅）</span><span>{{ fmt(T.net) }}</span></div>
        <div v-if="(editable ? form.invoice_flag : data.quote.invoice_flag)" class="flex justify-between">
          <span class="text-gray-500">營業稅 5%</span><span>{{ fmt(T.tax) }}</span></div>
        <div v-else class="flex justify-between text-gray-400"><span>不開發票（未加稅）</span><span></span></div>
        <div class="flex justify-between text-lg font-bold pt-1"><span>總計</span><span>{{ fmt(T.total) }}</span></div>
      </div>

      <div v-if="margin" class="mt-3 border-t pt-2 text-xs text-gray-500 space-y-1">
        <div class="font-medium text-gray-600">內部：成本與毛利（客戶看不到）</div>
        <div class="flex justify-between"><span>成本合計</span><span>{{ fmt(margin.cost) }}</span></div>
        <div class="flex justify-between"><span>毛利（專案價 − 成本）</span><span>{{ fmt(margin.gross) }}</span></div>
        <div class="flex justify-between"><span>毛利率</span><span>{{ margin.rate === null ? '—' : (margin.rate * 100).toFixed(1) + '%' }}</span></div>
      </div>
    </div>

      </aside>
    </div>

    <!-- 固定在底部：總計與儲存 -->
    <div v-if="editable" class="sticky-bar bg-white border-t">
      <div class="max-w-7xl mx-auto px-3 md:px-4 py-2 flex items-center gap-2">
        <div class="mr-auto">
          <div class="text-xs text-gray-500">總計<span v-if="dirty" class="text-amber-600 ml-1">（未儲存）</span></div>
          <div class="text-lg font-bold leading-tight">{{ fmt(T.total) }}</div>
        </div>
        <button class="btn" :disabled="saving" @click="save(false)">儲存</button>
        <button class="btn btn-primary" :disabled="saving" @click="send">送出報價</button>
      </div>
    </div>

    <!-- 分享連結期限（admin） -->
    <div v-if="shareDlg" class="modal-wrap">
      <div class="modal-box">
        <h2 class="text-lg font-bold mb-1">分享連結期限</h2>
        <p class="text-xs text-gray-500 mb-4">儲存後連結會（重新）啟用。期限當天仍可開啟，隔天起客戶會看到「連結已過期」。已接受與否的報價都適用。</p>
        <div class="space-y-3 text-sm">
          <label class="flex items-start gap-2">
            <input type="radio" value="valid_until" v-model="shareDlg.mode" :disabled="!shareDlg.validUntilOk" class="mt-1">
            <span>跟隨報價有效期限
              <span class="text-gray-500">（{{ data.quote.valid_until ? ymd(data.quote.valid_until) : '這份報價沒有有效期限' }}）</span>
              <span v-if="data.quote.valid_until && !shareDlg.validUntilOk" class="text-amber-600">已過期，無法選用</span></span>
          </label>
          <label class="flex items-start gap-2">
            <input type="radio" value="custom" v-model="shareDlg.mode" class="mt-1">
            <span>自訂日期（最後有效日）
              <input type="date" v-model="shareDlg.date" :min="today" :disabled="shareDlg.mode !== 'custom'" class="inp mt-1 md:w-60"></span>
          </label>
          <label class="flex items-start gap-2">
            <input type="radio" value="none" v-model="shareDlg.mode" class="mt-1"><span>不限期</span>
          </label>
        </div>
        <p v-if="shareDlg.error" class="text-sm text-red-600 mt-3">{{ shareDlg.error }}</p>
        <div class="flex justify-end gap-2 mt-5">
          <button class="btn" @click="shareDlg = null">取消</button>
          <button class="btn btn-primary" @click="saveShare">儲存並啟用</button>
        </div>
      </div>
    </div>

    <!-- 品項搜尋（手機全螢幕） -->
    <div v-if="picker" class="modal-wrap" @click.self="picker = null">
      <div class="modal-box flex flex-col">
        <div class="flex items-center justify-between mb-3">
          <h2 class="text-lg font-bold">{{ picker.mode === 'bundles' ? '加入套組' : '加入' + (picker.category === 'equipment' ? '設備' : '安裝工資') }}</h2>
          <button class="btn btn-primary" @click="picker = null">完成{{ picker.added ? '（已加 ' + picker.added + '）' : '' }}</button>
        </div>
        <div class="flex gap-2 mb-2">
          <button class="btn flex-1" :class="{ 'btn-primary': picker.mode === 'items' }" @click="setPickerMode('items')">品項</button>
          <button class="btn flex-1" :class="{ 'btn-primary': picker.mode === 'bundles' }" @click="setPickerMode('bundles')">套組</button>
        </div>
        <input v-model="picker.q" @input="onPickerSearch" class="inp"
               :placeholder="picker.mode === 'bundles' ? '搜尋套組名稱' : '搜尋名稱、品牌、型號、類別（可輸入多個關鍵字）'">
        <select v-if="picker.mode === 'items'" v-model="picker.sub" class="inp mt-2" @change="onPickerSub">
          <option value="">全部類別</option>
          <option v-for="c in picker.cats" :key="c.name" :value="c.name">{{ c.name }}（{{ c.count }}）</option>
          <option v-if="picker.uncat" value="__none__">（未分類）（{{ picker.uncat }}）</option>
        </select>
        <div class="mt-3 flex-1 overflow-y-auto divide-y border rounded-lg">
          <template v-if="picker.mode === 'items'">
          <button v-for="it in picker.results" :key="it.id" class="block w-full text-left px-3 py-3 hover:bg-gray-50 active:bg-blue-50"
                  @click="addFromItem(it)">
            <div class="flex justify-between gap-3">
              <div class="min-w-0">
                <div class="text-xs text-gray-500">{{ it.subcategory }}<span v-if="it.brand"> · {{ it.brand }} {{ it.model }}</span></div>
                <div class="font-medium break-words">{{ it.name }}</div>
              </div>
              <div class="text-right shrink-0">
                <div class="font-semibold">{{ fmt(it.unit_price) }}</div>
                <div class="text-xs text-gray-500">/ {{ it.unit }}</div>
              </div>
            </div>
          </button>
          </template>

          <template v-else>
            <div v-for="b in picker.results" :key="b.id" class="px-3 py-3">
              <div class="flex items-center justify-between gap-3">
                <div class="min-w-0">
                  <div class="font-medium break-words">{{ b.name }}</div>
                  <div class="text-xs text-gray-500">{{ b.item_count }} 個品項 · 成員合計 {{ fmt(b.price_sum) }}<span v-if="b.note"> · {{ b.note }}</span></div>
                </div>
                <div class="flex items-end gap-2 shrink-0">
                  <label class="text-xs text-gray-500">套數
                    <input v-model="picker.mult[b.id]" type="number" inputmode="decimal" min="0" step="any" placeholder="1" class="inp w-16 px-2 py-1"></label>
                  <button class="btn btn-primary" @click="addBundle(b)">加入</button>
                </div>
              </div>
            </div>
          </template>

          <button v-if="picker.results.length < picker.total" class="block w-full py-3 text-center text-blue-600" :disabled="picker.loading" @click="searchPicker(true)">顯示更多（還有 {{ picker.total - picker.results.length }} 項）</button>
          <p v-if="!picker.results.length && !picker.loading" class="px-3 py-6 text-center text-gray-400">{{ picker.mode === 'bundles' ? '沒有符合的套組' : '沒有符合的品項' }}</p>
        </div>
        <p class="text-xs text-gray-400 mt-2">品項：點一下就加入一項。套組：先填套數（預設 1），再按「加入」。可連續加入，加完按「完成」。</p>
      </div>
    </div>

    <!-- 存為套組 -->
    <div v-if="bundleDlg" class="modal-wrap" @click.self="bundleDlg = null">
      <div class="modal-box">
        <h2 class="text-lg font-bold mb-4">存為套組</h2>
        <div class="grid gap-3 text-sm">
          <label>套組名稱 *<input v-model="bundleDlg.name" class="inp mt-1" placeholder="例：單支攝影機含線與安裝"></label>
          <label>備註<input v-model="bundleDlg.note" class="inp mt-1"></label>
          <p class="text-gray-600">共 {{ bundleDlg.total }} 項明細會依目前畫面的數量存入（數量為 0 或沒填品名的會略過）。套組不記價格，加入報價時一律用品項庫當下的價格。</p>

          <div v-if="bundleDlg.custom.length" class="border border-amber-300 bg-amber-50 rounded-lg p-3">
            <div class="font-medium text-amber-800">有 {{ bundleDlg.custom.length }} 項是自訂品項，還沒存入品項庫</div>
            <div class="text-xs text-amber-800 mt-1 break-words">{{ bundleDlg.custom.join('、') }}</div>
            <label class="flex items-start gap-2 mt-2">
              <input type="radio" value="library" v-model="bundleDlg.mode" :disabled="!editable" class="mt-1">
              <span>一併存入品項庫（用目前的名稱、規格、單價建立新品項），再放進套組<span v-if="!editable" class="text-gray-500">（已鎖定的報價單不能選，避免品項庫出現重複品項）</span></span>
            </label>
            <label class="flex items-start gap-2 mt-1">
              <input type="radio" value="skip" v-model="bundleDlg.mode" class="mt-1">
              <span>略過這些自訂品項，只存已連結品項庫的</span>
            </label>
            <p class="text-xs text-gray-500 mt-2">想先調整再決定，可以取消，回到明細用各行的「存入品項庫」。</p>
          </div>
        </div>
        <p v-if="bundleDlg.error" class="text-sm text-red-600 mt-3">{{ bundleDlg.error }}</p>
        <div class="flex justify-end gap-2 mt-5">
          <button class="btn" @click="bundleDlg = null">取消</button>
          <button class="btn btn-primary" :disabled="bundleDlg.saving" @click="saveBundle">存成套組</button>
        </div>
      </div>
    </div>
  </div>
  `,
};
