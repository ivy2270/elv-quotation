// 報價明細的拖曳排序規則
//
// 明細存成一個平面陣列，每一筆有 category（equipment 設備 / labor 安裝工資）。
// 畫面上的「設備」「安裝工資」兩區，是依 category 從這個陣列篩出來的，所以兩區各自的順序＝陣列裡同分類項目的相對順序。
//
// moveLine(items, fromCat, oldIndex, toCat, newIndex)
//   fromCat / oldIndex：被拖的項目，在原來那一區裡的第幾個（從 0 開始）
//   toCat / newIndex  ：放下之後，在目標那一區裡的第幾個（Sortable 回報的 newIndex）
//   拖到另一區時，項目的 category 會自動改成目標分類。
//   回傳被移動的項目；找不到要移動的項目時回傳 null（陣列不變）。
export function moveLine(items, fromCat, oldIndex, toCat, newIndex) {
  const fromList = items.filter((i) => i.category === fromCat);
  const item = fromList[oldIndex];
  if (!item) return null;

  items.splice(items.indexOf(item), 1);
  item.category = toCat;

  const toList = items.filter((i) => i.category === toCat); // 已不含被拖的項目
  const before = toList[newIndex];
  if (before) {
    items.splice(items.indexOf(before), 0, item); // 放在原本占這個位置的項目前面
  } else if (toList.length) {
    items.splice(items.indexOf(toList[toList.length - 1]) + 1, 0, item); // 放到最後
  } else {
    items.push(item); // 目標那一區原本是空的
  }
  return item;
}

// 上下箭頭（備援）：只在同一區內移動
export function stepLine(items, item, dir) {
  const same = items.filter((i) => i.category === item.category);
  const j = same.indexOf(item) + dir;
  if (j < 0 || j >= same.length) return false;
  const a = items.indexOf(item);
  const b = items.indexOf(same[j]);
  [items[a], items[b]] = [items[b], items[a]];
  return true;
}
