// 品項搜尋視窗（全螢幕 / 桌面置中），給套組編輯用；介面與報價單的「從品項庫加入」一致：
// 設備／工資切換 + 關鍵字搜尋 + 類別下拉 + 顯示更多，可連續加入，按「完成」關閉。
// 用法：<item-picker :added="n" @pick="(item) => ..." @close="..."/>
import { api, toast, fmt } from './store.js';

const { ref, onMounted } = Vue;

export default {
  name: 'ItemPicker',
  props: ['added'],
  emits: ['pick', 'close'],
  setup(props, { emit }) {
    const category = ref('equipment');
    const q = ref('');
    const sub = ref('');
    const cats = ref([]);
    const uncat = ref(0);
    const results = ref([]);
    const total = ref(0);
    const loading = ref(false);

    async function loadCats() {
      try {
        const r = await api('/api/items/categories?category=' + category.value);
        cats.value = r.categories;
        uncat.value = r.uncategorized;
      } catch { /* 下拉不重要，失敗就只剩搜尋 */ }
    }

    async function search(more) {
      loading.value = true;
      try {
        const qs = new URLSearchParams({ limit: 30, offset: more ? results.value.length : 0, category: category.value });
        if (q.value.trim()) qs.set('q', q.value.trim());
        if (sub.value) qs.set('subcategory', sub.value);
        const r = await api('/api/items?' + qs);
        results.value = more ? results.value.concat(r.items) : r.items;
        total.value = r.total;
      } catch (e) { toast(e.message); }
      loading.value = false;
    }

    let timer = null;
    function onSearch() { clearTimeout(timer); timer = setTimeout(() => search(), 250); }

    function setCategory(c) {
      category.value = c;
      sub.value = '';
      results.value = [];
      loadCats();
      search();
    }

    onMounted(() => { loadCats(); search(); });

    return { category, q, sub, cats, uncat, results, total, loading, fmt, search, onSearch, setCategory, emit };
  },
  template: `
  <div class="modal-wrap" @click.self="emit('close')">
    <div class="modal-box flex flex-col">
      <div class="flex items-center justify-between mb-3">
        <h2 class="text-lg font-bold">加入品項</h2>
        <button class="btn btn-primary" @click="emit('close')">完成{{ added ? '（已加 ' + added + '）' : '' }}</button>
      </div>
      <div class="flex gap-2 mb-2">
        <button class="btn flex-1" :class="{ 'btn-primary': category === 'equipment' }" @click="setCategory('equipment')">設備</button>
        <button class="btn flex-1" :class="{ 'btn-primary': category === 'labor' }" @click="setCategory('labor')">安裝工資</button>
      </div>
      <input v-model="q" @input="onSearch" class="inp" placeholder="搜尋名稱、品牌、型號、類別（可輸入多個關鍵字）">
      <select v-model="sub" class="inp mt-2" @change="search()">
        <option value="">全部類別</option>
        <option v-for="c in cats" :key="c.name" :value="c.name">{{ c.name }}（{{ c.count }}）</option>
        <option v-if="uncat" value="__none__">（未分類）（{{ uncat }}）</option>
      </select>
      <div class="mt-3 flex-1 overflow-y-auto divide-y border rounded-lg">
        <button v-for="it in results" :key="it.id" class="block w-full text-left px-3 py-3 hover:bg-gray-50 active:bg-blue-50"
                @click="emit('pick', it)">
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
        <button v-if="results.length < total" class="block w-full py-3 text-center text-blue-600" :disabled="loading" @click="search(true)">顯示更多（還有 {{ total - results.length }} 項）</button>
        <p v-if="!results.length && !loading" class="px-3 py-6 text-center text-gray-400">沒有符合的品項</p>
      </div>
      <p class="text-xs text-gray-400 mt-2">點一下就加入一項；已在套組裡的品項再點一次，數量會 +1。可連續加入，加完按「完成」。</p>
    </div>
  </div>
  `,
};
