'use strict';

// 侧栏、搜索和键盘导航共用同一组会话。排序与过滤只影响显示，保留旧群和归档私聊的身份。
const SidebarState = (() => {
  const timestamp = value => Number(value) || 0;
  const newest = (a, b) => b.ts - a.ts;
  const strings = value => Array.isArray(value) ? [...new Set(value.filter(id => typeof id === 'string'))] : [];
  function stored(raw) {
    try { return JSON.parse(raw); } catch { return null; }
  }
  function savedOrder(raw) {
    const old = stored(raw) || {};
    const lists = map => Object.fromEntries(Object.entries(map || {}).map(([id, list]) => [id, strings(list)]));
    return { top: strings(old.top), folders: lists(old.folders), dms: lists(old.dms) };
  }
  function ordered(items, key, saved) {
    if (!saved?.length) return items;
    const remaining = new Map(items.map(item => [key(item), item]));
    const fixed = [];
    for (const id of saved) {
      if (!remaining.has(id)) continue;
      fixed.push(remaining.get(id));
      remaining.delete(id);
    }
    return [...remaining.values(), ...fixed];
  }
  function groups(rooms, opened, archived = false) {
    const result = [];
    for (const room of rooms) {
      if (archived !== null && !!room.archivedAt !== archived) continue;
      const group = { room, key: 'g:' + room.id, dm: null, last: room.last, ts: timestamp(room.last?.ts || room.createdAt) };
      const members = room.archivedJoint ? Object.keys(room.dmLast || {}) : room.members?.length > 1 ? room.members : [];
      const dms = [];
      for (const dm of members) {
        const key = 'd:' + room.id + ':' + dm;
        const last = room.dmLast?.[dm];
        if (last || opened.has(key)) dms.push({ key, room, dm, last, ts: timestamp(last?.ts || opened.get(key)) });
      }
      dms.sort(newest);
      result.push({ group, dms, ts: Math.max(group.ts, dms[0]?.ts || 0) });
    }
    return result.sort(newest);
  }
  function layout(entries, folders, order, archived) {
    if (archived) return [...entries].sort((a, b) => b.group.room.archivedAt - a.group.room.archivedAt).map(entry => ({ type: 'room', entry }));
    const boxes = new Map(folders.map(folder => [folder.id, { type: 'folder', folder, list: [], ts: 0 }]));
    const pinned = [];
    const rest = [];
    for (const entry of entries) {
      const room = entry.group.room;
      const item = { type: 'room', entry, ts: entry.ts };
      if (room.pinnedAt) pinned.push(item);
      else if (boxes.has(room.folder)) {
        const box = boxes.get(room.folder);
        box.list.push(entry);
        box.ts = Math.max(box.ts, entry.ts);
      } else rest.push(item);
    }
    for (const box of boxes.values()) {
      box.list = ordered(box.list, e => e.group.room.id, order.folders[box.folder.id]);
      box.ts ||= timestamp(box.folder.createdAt);
      rest.push(box);
    }
    const key = item => item.type === 'room' ? 'r:' + item.entry.group.room.id : 'f:' + item.folder.id;
    pinned.sort((a, b) => b.entry.group.room.pinnedAt - a.entry.group.room.pinnedAt);
    return pinned.concat(ordered(rest.sort(newest), key, order.top));
  }
  function folderActivity(entries, runs, unread, runInConv) {
    const rows = entries.flatMap(e => [e.group, ...e.dms]);
    const byRoom = new Map(entries.map(e => [e.group.room.id, [e.group, ...e.dms]]));
    const busy = [];
    for (const run of runs) {
      const conv = byRoom.get(run.roomId)?.find(c => runInConv(run, c));
      if (conv) busy.push({ run, conv });
    }
    const latest = rows.reduce((best, c) => c.last && (!best || c.last.ts > best.last.ts) ? c : best, null);
    return { busy, latest: latest && { conv: latest, last: latest.last }, unread: rows.reduce((sum, c) => sum + (unread.get(c.key) || 0), 0) };
  }
  function prune(rooms, ...maps) {
    const keys = new Set();
    for (const room of rooms) {
      keys.add('g:' + room.id);
      const members = room.archivedJoint ? Object.keys(room.dmLast || {}) : room.members?.length > 1 ? room.members : [];
      for (const id of members) keys.add('d:' + room.id + ':' + id);
    }
    for (const map of maps) for (const key of map.keys()) if (!keys.has(key)) map.delete(key);
  }
  return { groups, layout, ordered, folderActivity, prune, savedOrder, expanded: raw => new Set(strings(stored(raw))) };
})();

if (typeof module !== 'undefined') module.exports = SidebarState;
