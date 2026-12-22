/**
 * The gallery: every image the tool generated, newest last, in one JSON index
 * beside the image files. Callers await flush; cross-process writes are merged
 * under a lock and committed through an atomic rename.
 *
 * @module @kadaliao/dsh-images/lib/store
 */

import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync, renameSync } from 'node:fs';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import { join, resolve, dirname } from 'node:path';

/** Images kept; past this the oldest leave, files included. */
export const KEEP = 2000;

/** A short, sortable, unique id for one image. */
export function newId(now = Date.now()) {
  const rand = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  return `${now.toString(36)}-${rand}`;
}

/**
 * The gallery under `dir`: `index.json` and `files/<id>.<ext>`.
 * @param {string} dir
 * @param {{keep?: number}} [options]
 */
export function createStore(dir, options = {}) {
  const keep = options.keep ?? KEEP;
  const file = join(dir, 'index.json');
  const filesDir = join(dir, 'files');
  let items = [];
  let seenMtime = -1;
  let timer = null;
  let writing;
  const pending = new Map();

  /** The index as the file holds it, or null when there is none to read. */
  function readFile() {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (parsed && Array.isArray(parsed.items)) return parsed.items.filter((it) => it && typeof it.id === 'string');
      throw Error('图库索引格式错误');
    } catch (err) {
      if (err.code !== 'ENOENT') throw Error('图库索引读取失败，原文件已保留：' + err.message);
    }
    return null;
  }
  function mtime() {
    try {
      return statSync(file).mtimeMs;
    } catch {
      return -1;
    }
  }
  /**
   * Another process with the same home (a second profile, the headless CLI) may
   * have written the index since; take its rows in, keeping ours, by time.
   */
  function reload() {
    const now = mtime();
    if (now === seenMtime) return;
    const onDisk = readFile();
    seenMtime = now;
    if (onDisk === null) return;
    const byId = new Map(onDisk.map((it) => [it.id, it]));
    for (const [id,it] of pending) it ? byId.set(id,it) : byId.delete(id);
    items = [...byId.values()].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || (a.id < b.id ? -1 : 1));
  }
  reload();

  /** An item's files: the image, and an animation's sprite sheet. */
  function removeFiles(item) {
    for (const path of [item?.file, item?.sheetFile]) {
      if (!path || dirname(resolve(path)) !== resolve(filesDir)) continue;
      try {
        rmSync(path, { force: true });
      } catch {
        // Already gone.
      }
    }
  }

  async function write() {
    timer = null;
    mkdirSync(dir, {recursive:true});
    const lock = join(dir, 'index.lock');
    const deadline = Date.now() + 5000;
    while (true) {
      try { mkdirSync(lock); break; } catch(err) {
        if (err.code !== 'EEXIST') throw err;
        if (Date.now() >= deadline) throw Error('图库写入锁等待超时；请确认无其他写入进程后检查 index.lock');
        await delay(25);
      }
    }
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      const previous=readFile() || [];
      const byId = new Map(previous.map(row => [row.id,row]));
      for (const [id,row] of pending) row ? byId.set(id,row) : byId.delete(id);
      const next = [...byId.values()].sort((a,b) => (a.createdAt??0)-(b.createdAt??0) || a.id.localeCompare(b.id));
      const removed = previous.filter(row=>pending.get(row.id)===null);
      removed.push(...next.splice(0, Math.max(0, next.length-keep)));
      writeFileSync(temp, JSON.stringify({items:next}), {encoding:'utf8',flag:'wx',flush:true});
      renameSync(temp, file);
      pending.clear();
      items = next;
      seenMtime = mtime();
      for (const row of removed) removeFiles(row);
    } catch(err) {
      timer = true;
      throw err;
    } finally {
      rmSync(temp, {force:true});
      rmSync(lock, {recursive:true});
    }
  }
  function save() {
    // Callers await flush so failures can be reported alongside saved images.
    timer = true;
  }

  return {
    dir,
    filesDir,
    /** The path a new image file takes. */
    pathFor(id, ext) {
      mkdirSync(filesDir, { recursive: true });
      return join(filesDir, `${id}.${ext}`);
    },
    add(item) {
      reload();
      items=items.filter(row=>row.id!==item.id);
      items.push(item);
      pending.set(item.id,item);
      save();
      return item;
    },
    get(id) {
      reload();
      return items.find((it) => it.id === id);
    },
    /** Newest first; `before` is an id to page past. */
    list({ limit = 60, before = '' } = {}) {
      reload();
      let end = items.length;
      if (before !== '') {
        const at = items.findIndex((it) => it.id === before);
        if (at !== -1) end = at;
      }
      const start = Math.max(0, end - limit);
      return { items: items.slice(start, end).reverse(), hasMore: start > 0, total: items.length };
    },
    remove(id) {
      reload();
      const at = items.findIndex((it) => it.id === id);
      if (at === -1) return false;
      items.splice(at, 1);
      pending.set(id,null);
      save();
      return true;
    },
    size() {
      reload();
      return items.length;
    },
    async flush() {
      if (writing) await writing;
      if (pending.size) {
        writing = write();
        try { await writing; } finally { writing = undefined; }
      }
    },
  };
}
