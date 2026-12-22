#!/usr/bin/env node
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here=dirname(fileURLToPath(import.meta.url));

export function installSkill(codexHome=process.env.CODEX_HOME || join(homedir(),'.codex')) {
  const destination=join(resolve(codexHome),'skills','codex-images');
  const manifestPath=join(destination,'local-server.json');
  if(existsSync(destination)) {
    let record;
    try {record=JSON.parse(readFileSync(manifestPath,'utf8'));} catch {}
    if(record?.managedBy!=='codex-images') throw Error('The skill directory already exists and is not managed by this installer: '+destination);
  }
  const skill=readFileSync(join(here,'..','skills','codex-images','SKILL.md'),'utf8');
  mkdirSync(destination,{recursive:true});
  writeFileSync(manifestPath,JSON.stringify({managedBy:'codex-images',serverPath:join(here,'mcp-server.mjs')},null,2)+'\n','utf8');
  writeFileSync(join(destination,'SKILL.md'),skill,'utf8');
  return {installed:true,skillPath:destination,note:'Restart Codex to discover the skill in new chats. Provider credentials were not read or copied.'};
}

if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  try {process.stdout.write(JSON.stringify(installSkill(),null,2)+'\n');}
  catch(error) {process.stderr.write(error.message+'\n');process.exitCode=1;}
}
