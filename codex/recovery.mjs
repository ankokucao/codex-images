import {mkdirSync, readFileSync, writeFileSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

// Kept locally: signed download URLs never appear in tool results.
export function recoveryStore(home) {
  const dir=join(home,'recovery');
  function path(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('无效恢复编号');
    return join(dir,id+'.json');
  }
  function save(record) {
    mkdirSync(dir,{recursive:true});
    const target=path(record.id), temp=target+'.'+randomUUID()+'.tmp';
    writeFileSync(temp,JSON.stringify(record),{encoding:'utf8',mode:0o600,flag:'wx',flush:true});
    renameSync(temp,target);
    return record;
  }
  return {
    create(record) { return save({...record,id:randomUUID(),createdAt:Date.now(),completed:{}}); },
    load(id) { const record=JSON.parse(readFileSync(path(id),'utf8')); if(record.id!==id) throw Error('恢复记录编号不匹配'); return record; },
    save
  };
}
