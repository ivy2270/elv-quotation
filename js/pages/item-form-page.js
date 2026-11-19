import { store, api, toast } from '../store.js';
import { copyName } from '../item-util.js';

const { ref, reactive, computed, watch, nextTick, onMounted, onBeforeUnmount } = Vue;

// 網址：#/item/new（新增）、#/item/new/12（複製 12 號品項）、#/item/12（編輯 12 號品項）
export default {
  name: 'ItemFormPage',
  props: ['id', 'from'],
  setup(props) {
    const isAdmin = computed(() => !!store.user && store.user.role === 'admin');
    const canCost = computed(() => !!store.user && !!store.user.can_see_cost);
    const isNew = computed(() => props.id === 'new');

    const form = reactive({
      category: 'equipment', subcategory: '', brand: '', model: '', name: '', spec: '', unit: '', unit_price: 0, cost_price: 0,
    });
    const meta = reactive({ subcategories: [], brands: [], units: [] });
    const dirty = ref(false);
    const saving = ref(false);
    const loading = ref(true);
    const error = ref('');
    const copiedFrom = ref('');

    watch(form, () => { dirty.value = true; }, { deep: true });

    function warnLeave(e) {
      if (dirty.value) { e.preventDefault(); e.returnValue = ''; }
    }

    function assign(item) {
      for (const k of ['category', 'subcategory', 'brand', 'model', 'name', 'spec', 'unit']) form[k] = item[k] ?? '';
      form.unit_price = item.unit_price ?? 0;
      if (item.cost_price !== undefined) form.cost_price = item.cost_price;
    }

    // 複製：名稱加上 (1)；先查品項庫裡已有的名稱，避免重複
    async function nextName(name) {
      const base = String(name).replace(/\s*\(\d+\)\s*$/, '').trim() || name;
      const p = new URLSearchParams({ q: base, active: 'all', limit: 200 });
      let names = [];
      try { names = (await api('/api/items?' + p)).items.map((i) => i.name); } catch { /* 查不到就用預設編號 */ }
      return copyName(name, names);
    }

    async function init() {
      loading.value = true;
      try { Object.assign(meta, await api('/api/items/meta')); } catch { /* 非必要 */ }
      try {
        if (!isNew.value) {
          assign((await api('/api/items/' + props.id)).item);
        } else if (props.from) {
          const src = (await api('/api/items/' + props.from)).item;
          assign(src);
          form.name = await nextName(src.name);
          copiedFrom.value = src.name;
        }
      } catch (e) { error.value = e.message; }
      loading.value = false;
      nextTick(() => { dirty.value = false; });
    }

    function payload() {
      const p = {
        category: form.category, subcategory: form.subcategory, brand: form.brand, model: form.model,
        name: form.name, spec: form.spec, unit: form.unit || '式',
        unit_price: form.unit_price === '' ? 0 : form.unit_price,
      };
      if (canCost.value) p.cost_price = form.cost_price === '' ? 0 : form.cost_price;
      return p;
    }

    async function save(next) {
      error.value = '';
      if (!form.name.trim()) { error.value = '請輸入品項名稱'; return; }
      saving.value = true;
      try {
        if (isNew.value) await api('/api/items', { method: 'POST', body: JSON.stringify(payload()) });
        else await api('/api/items/' + props.id, { method: 'PATCH', body: JSON.stringify(payload()) });
        dirty.value = false;
        toast('已儲存');
        if (next) {
          // 連續新增：保留分類、類別、品牌、單位，清掉其他欄位
          Object.assign(form, { model: '', name: '', spec: '', unit_price: 0, cost_price: 0 });
          copiedFrom.value = '';
          nextTick(() => { dirty.value = false; window.scrollTo(0, 0); });
          if (props.from) location.hash = '#/item/new';
        } else {
          location.hash = '#/items';
        }
      } catch (e) { error.value = e.message; }
      saving.value = false;
    }

    function leave() {
      if (dirty.value && !confirm('資料還沒有儲存，確定要離開嗎？')) return;
      dirty.value = false;
      location.hash = '#/items';
    }

    // 另存為新品項：以目前「已儲存」的內容為基礎，開一張新的表單
    function saveAs() {
      if (dirty.value && !confirm('目前的修改還沒有儲存，另存為新品項會以「已儲存的內容」為基礎，確定嗎？')) return;
      dirty.value = false;
      location.hash = '#/item/new/' + props.id;
    }

    onMounted(() => { window.addEventListener('beforeunload', warnLeave); init(); });
    onBeforeUnmount(() => window.removeEventListener('beforeunload', warnLeave));

    return { isAdmin, canCost, isNew, form, meta, dirty, saving, loading, error, copiedFrom, save, leave, saveAs };
  },
  template: `
  <div>
    <p v-if="!isAdmin" class="text-gray-500">只有管理者可以新增或修改品項。<a href="#/items" class="text-blue-600">回品項列表</a></p>

    <div v-else class="max-w-2xl">
      <a href="#/items" class="text-sm text-blue-600" @click.prevent="leave">← 品項列表</a>
      <div class="flex items-center justify-between mt-2 mb-1">
        <h2 class="text-lg font-bold">{{ isNew ? (copiedFrom ? '複製品項' : '新增品項') : '編輯品項' }}</h2>
        <span v-if="dirty" class="text-xs text-amber-600">尚未儲存</span>
      </div>
      <p v-if="copiedFrom" class="text-xs text-gray-500 mb-3">複製自「{{ copiedFrom }}」。名稱已自動加上編號，請修改需要不同的地方再儲存；沒有儲存就不會建立。
        品項是用「品牌＋型號」判斷是否重複，如果原品項有型號，請把型號改掉。</p>

      <p v-if="loading" class="text-gray-400 py-6">載入中…</p>
      <div v-else class="card">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          <label>分類
            <select v-model="form.category" class="inp mt-1">
              <option value="equipment">設備</option>
              <option value="labor">安裝工資</option>
            </select>
          </label>
          <label>類別（例：DVR、Camera、網路設備）
            <input v-model="form.subcategory" list="dl-sub" class="inp mt-1">
          </label>
          <label>品牌
            <input v-model="form.brand" list="dl-brand" class="inp mt-1">
          </label>
          <label>型號
            <input v-model="form.model" class="inp mt-1">
          </label>
          <label class="sm:col-span-2">名稱 *
            <input v-model="form.name" class="inp mt-1">
          </label>
          <label class="sm:col-span-2">規格說明（可多行）
            <textarea v-model="form.spec" rows="5" class="inp mt-1"></textarea>
          </label>
          <label>單位
            <input v-model="form.unit" list="dl-unit" class="inp mt-1">
          </label>
          <label>售價
            <input v-model="form.unit_price" type="number" inputmode="numeric" min="0" class="inp mt-1">
          </label>
          <label v-if="canCost">成本（內部）
            <input v-model="form.cost_price" type="number" inputmode="numeric" min="0" class="inp mt-1">
          </label>
        </div>
        <datalist id="dl-sub"><option v-for="v in meta.subcategories" :value="v"></option></datalist>
        <datalist id="dl-brand"><option v-for="v in meta.brands" :value="v"></option></datalist>
        <datalist id="dl-unit"><option v-for="v in meta.units" :value="v"></option></datalist>

        <p v-if="error" class="text-sm text-red-600 mt-3">{{ error }}</p>
        <div class="flex flex-wrap gap-2 mt-5">
          <button class="btn btn-primary" :disabled="saving" @click="save(false)">儲存</button>
          <button v-if="isNew" class="btn" :disabled="saving" @click="save(true)">儲存並新增下一筆</button>
          <button v-if="!isNew" class="btn" :disabled="saving" @click="saveAs">另存為新品項</button>
          <button class="btn md:ml-auto" :disabled="saving" @click="leave">取消</button>
        </div>
      </div>
    </div>
  </div>
  `,
};
