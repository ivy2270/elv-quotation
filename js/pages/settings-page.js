import { store, api, toast } from '../store.js';
import { buildSql, buildJson, twStamp } from '../backup-util.js';

const { ref, reactive, computed, onMounted } = Vue;

const FIELDS = ['name', 'tax_id', 'owner', 'contact', 'phone', 'email', 'line_id', 'wechat_id', 'address'];
const ACCOUNT_FIELDS = ['label', 'bank_name', 'bank_branch', 'bank_account', 'bank_holder'];
const emptyAccount = () => Object.fromEntries(ACCOUNT_FIELDS.map((f) => [f, '']));

export default {
  name: 'SettingsPage',
  setup() {
    const isAdmin = computed(() => store.user && store.user.role === 'admin');
    const form = reactive({
      company: Object.fromEntries(FIELDS.map((f) => [f, ''])),
      accounts: [emptyAccount(), emptyAccount()],
      stamp: '',
      stampChanged: false,
      default_terms: '',
      validity_days: 30,
    });
    const saving = ref(false);
    const error = ref('');

    async function load() {
      try {
        const s = await api('/api/settings');
        for (const f of FIELDS) form.company[f] = (s.company && s.company[f]) || '';
        // 後端一律回傳兩個收款帳戶（舊的單一帳戶資料會自動變成帳戶一）
        form.accounts = [0, 1].map((i) => ({ ...emptyAccount(), ...((s.company && s.company.accounts && s.company.accounts[i]) || {}) }));
        form.stamp = (s.company && s.company.stamp) || '';
        form.stampChanged = false;
        form.default_terms = s.default_terms || '';
        form.validity_days = s.validity_days;
      } catch (e) { toast(e.message); }
    }

    // 印章圖片：在瀏覽器先縮小成不超過 300px 的 PNG，檔案才不會太大
    async function onStamp(ev) {
      const file = ev.target.files[0];
      ev.target.value = '';
      if (!file) return;
      error.value = '';
      try {
        const bmp = await createImageBitmap(file);
        for (const max of [300, 220, 160, 120, 90]) {
          const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(bmp.width * scale));
          c.height = Math.max(1, Math.round(bmp.height * scale));
          c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
          const url = c.toDataURL('image/png');
          if (url.length <= 55000) { form.stamp = url; form.stampChanged = true; return; }
        }
        error.value = '這張圖片太複雜，縮小後仍然太大，請換一張（建議去背的簡單印章圖）';
      } catch { error.value = '無法讀取這個圖片檔'; }
    }

    function clearStamp() { form.stamp = ''; form.stampChanged = true; }

    async function save() {
      error.value = '';
      saving.value = true;
      try {
        const company = { ...form.company, accounts: form.accounts };
        if (form.stampChanged) company.stamp = form.stamp; // 沒更換印章就不傳，沿用原本的
        await api('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({
            company,
            default_terms: form.default_terms,
            validity_days: Number(form.validity_days) || 0,
          }),
        });
        toast('設定已儲存');
        await load();
      } catch (e) { error.value = e.message; }
      saving.value = false;
    }

    // ───── 資料備份（admin）─────
    const backup = reactive({ last: null, days: null, overdue: false, busy: false, progress: '' });

    async function loadBackupStatus() {
      try {
        const b = await api('/api/admin/backup/status');
        backup.last = b.last_backup_at;
        backup.days = b.days_since;
        backup.overdue = b.overdue;
      } catch { /* 非 admin 或網路問題，略過 */ }
    }

    const lastBackupText = computed(() => {
      if (!backup.last) return '尚未備份過';
      const d = new Date(backup.last).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
      return `${d}（${backup.days === 0 ? '今天' : backup.days + ' 天前'}）`;
    });

    function download(filename, content, mime) {
      const url = URL.createObjectURL(new Blob([content], { type: mime + ';charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    // 逐張資料表、逐頁讀取，在瀏覽器組成檔案下載（避免 Worker 一次處理太多資料而逾時）
    async function runBackup(formats) {
      if (backup.busy) return;
      backup.busy = true;
      try {
        backup.progress = '讀取資料表清單…';
        const meta = await api('/api/admin/backup/tables');
        const data = {};
        for (const t of meta.tables) {
          let offset = 0;
          const rows = [];
          let columns = [];
          while (offset !== null) {
            backup.progress = `讀取 ${t.name}（${rows.length} / ${t.count}）`;
            const page = await api('/api/admin/backup/table?name=' + encodeURIComponent(t.name) + '&offset=' + offset);
            columns = page.columns;
            rows.push(...page.rows);
            offset = page.next_offset;
          }
          data[t.name] = { columns, rows };
        }
        const names = meta.tables.map((t) => t.name);
        const exportedAt = new Date().toISOString();
        const stamp = twStamp();
        backup.progress = '產生檔案…';
        if (formats.includes('sql')) download(`quotation-backup-${stamp}.sql`, buildSql(names, data, exportedAt), 'text/plain');
        if (formats.includes('json')) download(`quotation-backup-${stamp}.json`, buildJson(meta.schema, data, exportedAt), 'application/json');
        await api('/api/admin/backup/done', { method: 'POST', body: '{}' });
        toast('備份已下載，請把檔案存放到安全的地方');
        await loadBackupStatus();
      } catch (e) { toast(e.message); }
      backup.busy = false;
      backup.progress = '';
    }

    onMounted(() => { load(); loadBackupStatus(); });
    return { isAdmin, form, saving, error, onStamp, clearStamp, save, backup, lastBackupText, runBackup };
  },
  template: `
  <div>
    <h2 class="text-lg font-bold mb-3">設定</h2>
    <p v-if="!isAdmin" class="text-gray-500">只有管理者可以修改設定。</p>
    <div v-else class="space-y-4">
      <div class="card">
        <h3 class="font-bold mb-3">公司資訊（會印在報價單上）</h3>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          <label class="sm:col-span-2">公司抬頭<input v-model="form.company.name" class="inp mt-1"></label>
          <label>統編（8 碼）<input v-model="form.company.tax_id" inputmode="numeric" maxlength="8" class="inp mt-1"></label>
          <label>負責人<input v-model="form.company.owner" class="inp mt-1"></label>
          <label>聯絡人<input v-model="form.company.contact" class="inp mt-1"></label>
          <label>電話<input v-model="form.company.phone" type="tel" class="inp mt-1"></label>
          <label>Email<input v-model="form.company.email" type="email" class="inp mt-1"></label>
          <label>LINE ID<input v-model="form.company.line_id" class="inp mt-1" placeholder="例：@abc123"></label>
          <label>WeChat ID<input v-model="form.company.wechat_id" class="inp mt-1"></label>
          <label class="sm:col-span-2">地址<input v-model="form.company.address" class="inp mt-1"></label>
        </div>
      </div>

      <div v-for="(acc, i) in form.accounts" :key="i" class="card">
        <h3 class="font-bold mb-1">收款帳戶{{ i === 0 ? '一' : '二' }}</h3>
        <p v-if="i === 0" class="text-xs text-gray-500 mb-3">報價單與請款單預設兩個帳戶都顯示；admin 可在每一份報價單、請款單上選擇只顯示帳戶一或帳戶二。沒有填的帳戶不會顯示。</p>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm" :class="{ 'mt-3': i !== 0 }">
          <label class="sm:col-span-2">帳戶名稱（選填，例：公司帳戶）<input v-model="acc.label" class="inp mt-1"></label>
          <label>銀行<input v-model="acc.bank_name" class="inp mt-1"></label>
          <label>分行<input v-model="acc.bank_branch" class="inp mt-1"></label>
          <label>帳號<input v-model="acc.bank_account" inputmode="numeric" class="inp mt-1"></label>
          <label>戶名<input v-model="acc.bank_holder" class="inp mt-1"></label>
        </div>
      </div>

      <div class="card">
        <h3 class="font-bold mb-3">公司印章</h3>
        <div class="flex items-center gap-4">
          <div class="w-28 h-28 border rounded-lg flex items-center justify-center bg-gray-50 overflow-hidden">
            <img v-if="form.stamp" :src="form.stamp" class="max-w-full max-h-full object-contain" alt="">
            <span v-else class="text-xs text-gray-400">尚未設定</span>
          </div>
          <div class="text-sm space-y-2">
            <input type="file" accept="image/png,image/jpeg,image/webp" @change="onStamp">
            <div><button v-if="form.stamp" class="text-red-600" @click="clearStamp">移除印章</button></div>
            <p class="text-xs text-gray-500">建議使用去背的 PNG（圖案簡單、顏色少的檔案會比較小）。系統會自動縮小。更換印章只影響之後送出的報價單與開立的收據，已送出的版本維持當時的印章。</p>
          </div>
        </div>
      </div>

      <div class="card">
        <h3 class="font-bold mb-3">新報價單的預設值</h3>
        <div class="grid gap-3 text-sm">
          <label>預設有效天數（0 = 不預設）
            <input v-model="form.validity_days" type="number" inputmode="numeric" min="0" max="365" class="inp mt-1 md:w-40"></label>
          <label>預設條款 / 說明事項
            <textarea v-model="form.default_terms" rows="6" class="inp mt-1" placeholder="例：1. 付款方式：簽約付 50% 訂金，完工驗收後付尾款&#10;2. 保固：…"></textarea></label>
        </div>
        <p class="text-xs text-gray-500 mt-2">只影響「新增的空白報價」；複製出來的新版本沿用原本內容。</p>
      </div>

      <p v-if="error" class="text-sm text-red-600">{{ error }}</p>
      <button class="btn btn-primary" :disabled="saving" @click="save">儲存設定</button>

      <div class="card mt-6">
        <h3 class="font-bold mb-2">資料備份</h3>
        <p class="text-sm">上次備份：{{ lastBackupText }}</p>
        <p v-if="backup.overdue" class="text-sm text-amber-600 mt-1">⚠ 超過 30 天沒有備份，建議現在備份一份。</p>
        <div class="flex flex-wrap gap-2 mt-3">
          <button class="btn btn-primary" :disabled="backup.busy" @click="runBackup(['sql', 'json'])">下載備份（SQL ＋ JSON）</button>
          <button class="btn" :disabled="backup.busy" @click="runBackup(['sql'])">只下載 SQL</button>
          <button class="btn" :disabled="backup.busy" @click="runBackup(['json'])">只下載 JSON</button>
        </div>
        <p v-if="backup.progress" class="text-xs text-gray-500 mt-2">{{ backup.progress }}</p>
        <ul class="text-xs text-gray-500 mt-3 space-y-1 list-disc pl-4">
          <li><b>SQL</b>：可以直接還原（先用 schema.sql 建立空資料表，再執行這個檔案，步驟見 README）。<b>JSON</b>：方便閱讀與檢查。</li>
          <li>一次下載兩個檔案時，瀏覽器可能會詢問是否允許下載多個檔案，請選允許。</li>
          <li>備份檔含有全部客戶資料、成本、使用者 email 與分享連結代碼，請存放在自己的雲端硬碟或外接硬碟，不要傳給不相關的人。</li>
          <li>還原功能不放在畫面上，避免誤按覆蓋資料，需要時用指令操作。</li>
        </ul>
      </div>
    </div>
  </div>
  `,
};
