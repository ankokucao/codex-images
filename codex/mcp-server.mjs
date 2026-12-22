#!/usr/bin/env node
/**
 * Codex half of @kadaliao/dsh-images.
 *
 * The DSH bundle registers `generate_image` and `image_recipes` on the Harness
 * host and ships an Images panel for the web client. Codex has neither a
 * Harness host nor a web panel, so this file exposes the same two tools over the
 * Model Context Protocol (stdio), reusing `lib/` unchanged.
 *
 * Run it as an MCP server:
 *   node codex/mcp-server.mjs
 *   node codex/mcp-server.mjs --config path/to/config.json
 *   node codex/mcp-server.mjs --check      # print the settings in force and exit
 *
 * Settings come from `<dataDir>/config.json` (see config.example.json) and are
 * overridden by DSH_IMAGES_* environment variables. Generated images and the
 * recipe library live in `<dataDir>`; by default `~/.codex/dsh-images`.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { createLibrary } from '../lib/library.mjs';
import { createStore, newId } from './store.mjs';
import {readLimited, resultBytes, MAX_RESPONSE_BYTES, MAX_IMAGE_BYTES, MAX_PIXELS} from './network.mjs';
import {recoveryStore} from './recovery.mjs';
import {validate} from './validate.mjs';
import {
  INPUT_TYPES,
  MAX_INPUT_IMAGES,
  buildEditForm,
  buildInlineImageBody,
  buildRequest,
  dimensionsOf,
  editsEndpoint,
  errorMessage,
  extensionOf,
  imagesEndpoint,
  parseReply,
  prefersInlineImages,
  sniffMediaType,
} from '../lib/provider.mjs';
import { frameDelay, gifCapable, layoutFor, sheetPrompt, sheetToGif } from '../lib/animate.mjs';
import { CATEGORIES, encodeRecipe, parseRecipeText, pick, renderPrompt, searchRecipes } from '../lib/recipes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const SERVER_NAME = 'dsh-images';
const SERVER_VERSION = '0.2.1';
const CONFIGURATION_GUIDANCE =
  'Image provider settings are already saved locally and loaded automatically on every call, across new chats and restarts. ' +
  'For image requests, call generate_image with the prompt and image options; do not ask the user for the API URL, model or API key before trying the configured tool. ' +
  'API URLs and keys are not tool arguments. Placeholder credentials in conversation examples do not mean the saved configuration is missing. ' +
  'If configuration is uncertain, call images_status first. When configured is true, proceed with the saved provider without asking for setup again. ' +
  'Only if status or a tool error actually reports missing or invalid settings, explain which local configuration needs attention. ' +
  'Never ask the user to paste an API key into chat; direct them to the local configuration file or environment variable. ' +
  'Do not automatically retry paid generation requests.';
const DEFAULT_TIMEOUT_MS = 180_000;
const MAX_N = 4;
/** An image above this is not inlined as MCP image content (the file stays on disk). */
const MAX_INLINE_BYTES = 16 * 1024 * 1024;

// --- settings ------------------------------------------------------------------

function argValue(flag) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf(flag);
  if (at === -1) return '';
  const next = argv[at + 1];
  return next && !next.startsWith('--') ? next : '';
}

function expandHome(path) {
  const s = String(path ?? '').trim();
  if (s === '') return '';
  if (s === '~') return homedir();
  return s.startsWith('~/') || s.startsWith('~\\') ? join(homedir(), s.slice(2)) : s;
}

function isDir(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function readConfigFile(file) {
  if (!existsSync(file)) return { config: {}, error: '' };
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return { config: {}, error: `cannot read ${file}: ${error?.message ?? error}` };
  }
  try {
    const parsed = JSON.parse(text.replace(/^\uFEFF/,''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('configuration must be an object');
    return { config: parsed, error: '' };
  } catch (error) {
    return { config: {}, error: `${file} is not a valid JSON configuration object; check the file locally` };
  }
}

/**
 * The settings in force: the config file, overridden by environment variables.
 */
function loadSettings() {
  const dataDir =
    expandHome(argValue('--dir')) ||
    expandHome(process.env.DSH_IMAGES_DIR) ||
    join(homedir(), '.codex', 'dsh-images');
  const configFile =
    expandHome(argValue('--config')) || expandHome(process.env.DSH_IMAGES_CONFIG) || join(dataDir, 'config.json');
  const { config: file, error: configError } = readConfigFile(configFile);
  const env = process.env;
  const str = (value) => (typeof value === 'string' ? value.trim() : '');
  const num = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };

  const apiKeyEnv = str(file.apiKeyEnv) || 'OPENAI_API_KEY';
  const timeout = num(env.DSH_IMAGES_TIMEOUT_MS ?? file.timeoutMs, DEFAULT_TIMEOUT_MS);
  const headers =
    file.headers && typeof file.headers === 'object' && !Array.isArray(file.headers) ? { ...file.headers } : {};

  return {
    dataDir,
    configFile,
    configError,
    // `auto` keeps the model/provider defaults the DSH row had.
    baseURL: (str(env.DSH_IMAGES_BASE_URL) || str(file.baseURL)).replace(/\/+$/, ''),
    model: str(env.DSH_IMAGES_MODEL) || str(file.model),
    apiKey: str(env.DSH_IMAGES_API_KEY) || str(file.apiKey) || str(env[apiKeyEnv]),
    apiKeyEnv,
    headers,
    size: str(env.DSH_IMAGES_SIZE) || str(file.size) || '1024x1024',
    quality: str(env.DSH_IMAGES_QUALITY) || str(file.quality) || 'auto',
    editTransport: str(env.DSH_IMAGES_EDIT_TRANSPORT) || str(file.editTransport) || 'auto',
    timeoutMs: Math.min(timeout, 600_000),
    lang: str(env.DSH_IMAGES_LANG) || str(file.lang) || 'en',
  };
}

/** A readable error when the provider is not configured yet. */
function targetOf(settings) {
  if(settings.configError) throw Error(settings.configError);
  const missing = [];
  if (settings.model === '') missing.push('model');
  if (settings.baseURL === '') missing.push('baseURL');
  if (missing.length > 0) {
    throw new Error(
      `the image provider is not configured (missing ${missing.join(', ')}). Set it in ${settings.configFile} ` +
        `(see codex/config.example.json) or with DSH_IMAGES_MODEL / DSH_IMAGES_BASE_URL, restart the MCP server, and try again.`,
    );
  }
  const headers = { ...settings.headers };
  const url=new URL(settings.baseURL);
  if(!['https:','http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('baseURL must use HTTP or HTTPS, without credentials, query or fragment');
  if(url.pathname.endsWith('/images/generations') || url.pathname.endsWith('/images/edits')) throw Error('baseURL must be the API base, optionally ending in /v1');
  if (settings.apiKey !== '') headers.authorization = `Bearer ${settings.apiKey}`;
  return { baseURL: settings.baseURL, model: settings.model, apiKey: settings.apiKey, headers };
}

// --- helpers -------------------------------------------------------------------

function objectArg(value) {
  if (typeof value !== 'string') return value && typeof value === 'object' ? value : {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function textOf(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Read a file as bytes, with a readable label in the error. */
function readBytes(file, label) {
  try {
    const stat=statSync(file);
    if(!stat.isFile() || stat.size>MAX_IMAGE_BYTES) throw Error('input image must be a file no larger than 50 MiB');
    return new Uint8Array(readFileSync(file));
  } catch (error) {
    throw new Error(`cannot read the input image "${label}": ${error?.code === 'ENOENT' ? 'no such file' : error?.message ?? error}`);
  }
}

/**
 * Input images as `{bytes, mediaType, name}`: a gallery id from an earlier call,
 * or a file path (absolute, `~/…`, or relative to the server's working directory).
 */
function resolveInputs(store, refs) {
  const list = Array.isArray(refs) ? refs : typeof refs === 'string' && refs.trim() !== '' ? [refs] : [];
  if (list.length > MAX_INPUT_IMAGES) throw new Error(`at most ${MAX_INPUT_IMAGES} input images are supported`);
  return list.map((raw, index) => {
    const ref = textOf(raw);
    if (ref === '') throw new Error(`images[${index}] is empty`);
    const earlier = store.get(ref);
    if (earlier) {
      const file = earlier.mediaType === 'image/gif' && earlier.sheetFile ? earlier.sheetFile : earlier.file;
      const bytes = readBytes(file, ref);
      const mediaType = sniffMediaType(bytes);
      if (!mediaType || !INPUT_TYPES.includes(mediaType)) {
        throw new Error(`the image "${ref}" is ${mediaType ?? 'not a PNG, JPEG or WebP'}; image models take PNG, JPEG or WebP input`);
      }
      return { bytes, mediaType, name: `${earlier.id}.${extensionOf(mediaType)}` };
    }
    const expanded = expandHome(ref);
    const path = isAbsolute(expanded) ? expanded : join(process.cwd(), expanded);
    const bytes = readBytes(path, ref);
    const mediaType = sniffMediaType(bytes);
    if (!mediaType || !INPUT_TYPES.includes(mediaType)) {
      throw new Error(
        `the input image "${ref}" is ${mediaType ?? 'not a PNG, JPEG or WebP image'}; image models take PNG, JPEG or WebP input` +
          (mediaType === 'image/gif' ? ' (an earlier GIF works by its gallery id)' : ''),
      );
    }
    const name = basename(path) || `input-${index + 1}`;
    const ext = extensionOf(mediaType);
    return { bytes, mediaType, name: name.toLowerCase().endsWith(`.${ext}`) ? name : `${name}.${ext}` };
  });
}

/** How input images travel: the provider's multipart edit, or its generation body. */
function transportOf(settings, baseURL) {
  const asked = textOf(settings.editTransport);
  if (asked === 'edits' || asked === 'inline') return asked;
  return prefersInlineImages(baseURL) ? 'inline' : 'edits';
}

function assertDir(dir) {
  try {
    mkdirSync(dir, { recursive: true });
    if (!isDir(dir)) throw new Error('not a directory');
  } catch (error) {
    throw new Error(`cannot use the images folder ${dir}: ${error?.message ?? error}`);
  }
}

// --- generation ----------------------------------------------------------------

/**
 * Draw the images one call asks for, save them in the gallery, and describe them.
 * Mirrors `generate()` in index.js, minus the Harness attachments and pricing.
 */
export async function generateImage(args, cancel=new AbortController().signal) {
  const settings = loadSettings();
  assertDir(settings.dataDir);
  const store = createStore(settings.dataDir);
  const library = createLibrary({ dir: settings.dataDir, builtinDir: join(REPO, 'recipes'), store });
  const target = targetOf(settings);
  validate(args,TOOLS.find(tool=>tool.name==='generate_image').inputSchema);
  cancel.throwIfAborted();

  const askedRecipe = textOf(args.recipe);
  let recipe;
  if (askedRecipe !== '') {
    try {
      await library.ensure(4_000);
    } catch {
      // Community sources are optional; the builtin and saved recipes are local.
    }
    recipe = library.get(askedRecipe);
    if (!recipe) {
      throw new Error(
        `there is no recipe "${askedRecipe}". Find one with the image_recipes tool (action "search"), or leave recipe out and write the prompt yourself.`,
      );
    }
  }

  const extra = textOf(args.prompt);
  const prompt = recipe ? renderPrompt(recipe, objectArg(args.slots), extra) : extra;
  if (prompt === '') throw new Error('prompt must be a non-empty description of the image');

  const rp = recipe?.params ?? {};
  const layout = layoutFor(args.frames ?? rp.frames);
  const delayMs = layout ? frameDelay(args.frameMs ?? rp.frameMs) : 0;
  const gifUnverified = Boolean(layout) && !gifCapable(target.model);

  const n = Number(args.n);
  const body = buildRequest({
    model: target.model,
    prompt: layout ? sheetPrompt(prompt, layout) : prompt,
    n: Number.isInteger(n) ? Math.min(MAX_N, Math.max(1, n)) : 1,
    size: textOf(args.size) || (layout ? layout.size : textOf(rp.size) || settings.size),
    quality: textOf(args.quality) || textOf(rp.quality) || settings.quality,
  });

  // Reference images turn the request into an edit: same fields, multipart, `/images/edits`.
  const inputs = resolveInputs(store, args.images);
  if (recipe && recipe.origin !== 'image' && inputs.length < (recipe.inputs?.length ?? 0)) {
    const wanted = (recipe.inputs ?? []).map((input) => pick(input.label, 'en')).join('; ');
    throw new Error(
      `the recipe "${pick(recipe.title, 'en')}" works on ${recipe.inputs.length} input image${recipe.inputs.length > 1 ? 's' : ''} (${wanted}) and ${inputs.length} ${inputs.length === 1 ? 'was' : 'were'} given. Ask the user for ${recipe.inputs.length > 1 ? 'them' : 'it'} (a file path), then call again with \`images\`.`,
    );
  }

  // Input images go to the multipart edit, or inside the generation body. One way only:
  // a failed edit repeated as a generation could come back without the input images.
  const transport = inputs.length > 0 ? transportOf(settings, target.baseURL) : 'none';
  const headers = { ...(transport === 'edits' ? {} : { 'content-type': 'application/json' }), ...target.headers };
  const endpoint = transport === 'edits' ? editsEndpoint(target.baseURL) : imagesEndpoint(target.baseURL);
  const payload =
    transport === 'edits'
      ? buildEditForm(body, inputs)
      : JSON.stringify(transport === 'inline' ? buildInlineImageBody(body, inputs) : body);
  if(args.dryRun) return {ok:true,dryRun:true,model:target.model,route:new URL(endpoint).pathname,inputs:inputs.length,body};

  const timer = AbortSignal.any([cancel,AbortSignal.timeout(settings.timeoutMs)]);
  let res;
  try {
    res = await fetch(endpoint, { method: 'POST', headers, body: payload, signal: timer, redirect:'error' });
  } catch (error) {
    if (timer.aborted) throw new Error('request cancelled or timed out; the provider may already have charged, do not automatically regenerate');
    throw new Error(`could not reach ${target.baseURL}: ${error?.cause?.message ?? error?.message ?? error}`);
  }

  const text = (await readLimited(res,MAX_RESPONSE_BYTES)).toString('utf8');
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (!res.ok) {
    let detail = text.slice(0, 300);
    if (json && json.error) {
      try {
        detail = errorMessage(json);
      } catch {
        // Keep the raw text.
      }
    }
    throw new Error(`the provider answered ${res.status}: ${detail}`);
  }
  const replies = parseReply(json);
  const clean=value=>redact(value??'',settings);
  const requestId=clean(res.headers.get('x-request-id') || res.headers.get('request-id'));
  const responseModel=typeof json.model==='string'?clean(json.model):undefined;
  const recovery=recoveryStore(settings.dataDir);
  const record=recovery.create({rows:replies,model:target.model,responseModel,requestId,prompt});
  const failures=[];

  const images = [];
  for (const [index,reply] of replies.entries()) {
    try {
    const drawn = await resultBytes(reply,timer);
    const drawnType = sniffMediaType(drawn);
    const dim=dimensionsOf(drawn);
    if(!drawnType || !dim.width || !dim.height || dim.width*dim.height>MAX_PIXELS) throw Error('invalid image or pixel count exceeds limit');
    const id = newId();

    let bytes = drawn;
    let mediaType = drawnType;
    let animation;
    let sheetFile;
    if (layout) {
      sheetFile = store.pathFor(`${id}-sheet`, extensionOf(drawnType));
      writeFileSync(sheetFile, drawn);
      let gif;
      try {
        gif = await sheetToGif(drawn, drawnType, layout, { delayMs });
      } catch (error) {
        throw new Error(
          `the sprite sheet was drawn (saved at ${sheetFile}) but could not be turned into a GIF: ${error?.message ?? error}`,
        );
      }
      bytes = gif.bytes;
      mediaType = 'image/gif';
      animation = { frames: gif.frames, delayMs: gif.delayMs, grid: `${layout.cols}x${layout.rows}` };
    }

    const file = store.pathFor(id, extensionOf(mediaType));
    writeFileSync(file, bytes);
    const dims = dimensionsOf(bytes);
    const item=store.add({
      id,
      file,
      mediaType,
      bytes: bytes.length,
      width: dims.width,
      height: dims.height,
      ...(animation ? { animation, sheetFile } : {}),
      ...(inputs.length > 0 ? { inputs: inputs.length } : {}),
      prompt,
      ...(reply.revisedPrompt ? { revisedPrompt: reply.revisedPrompt } : {}),
      ...(recipe ? { recipe: { ref: recipe.ref, title: recipe.title } } : {}),
      model: target.model,
      responseModel,requestId,
      size: body.size ?? 'auto',
      ...(body.quality ? { quality: body.quality } : {}),
      createdAt: Date.now(),
    });
    images.push({
      id,
      path: file,
      mediaType,
      width: dims.width,
      height: dims.height,
      ...(animation ? { animation, sheetPath: sheetFile } : {}),
    });
    record.completed[index]=item;
    record.rows[index]=reply.url?{url:reply.url}:{};
    recovery.save(record);
    } catch(error) { failures.push({index,reason:clean(error.message)}); }
  }
  let warning;
  try { await store.flush(); } catch(error) { warning='Image files saved, but gallery index failed: '+clean(error.message); }

  // A saved recipe of the user's own with no cover yet takes its first picture.
  if (recipe?.origin === 'mine' && images.length > 0) {
    try {
      library.coverMineIfBare(recipe.id ?? recipe.ref, { file: images[0].path, mediaType: images[0].mediaType });
    } catch {
      // The recipe keeps its placeholder.
    }
  }

  return {
    ok: images.length>0,
    partial:failures.length>0 || images.length<Math.max(replies.length,Number(args.n)||1),
    requested:body.n||1,
    failures,warning,requestId,responseModel,recoveryId:record.id,requestedModel:target.model,
    model: target.model,
    prompt,
    ...(recipe ? { recipe: { ref: recipe.ref, title: pick(recipe.title, 'en'), titles: recipe.title } } : {}),
    ...(inputs.length > 0 ? { inputs: inputs.length } : {}),
    ...(gifUnverified ? { gifUnverified: true } : {}),
    ...(replies[0].revisedPrompt ? { revisedPrompt: replies[0].revisedPrompt } : {}),
    images,
  };
}

export async function recoverImage(args,cancel=new AbortController().signal) {
  const settings=loadSettings(), recovery=recoveryStore(settings.dataDir);
  const record=recovery.load(args.recoveryId), store=createStore(settings.dataDir);
  const signal=AbortSignal.any([cancel,AbortSignal.timeout(settings.timeoutMs)]);
  const images=[],failures=[];
  for(const [index,row] of record.rows.entries()) {
    try {
      let item=record.completed[index];
      if(item && !existsSync(item.file)) {
        if(row.url || row.b64) item=undefined;
        else throw Error('The saved image file is missing; no original download URL remains');
      }
      if(!item) {
        const bytes=await resultBytes(row,signal),mediaType=sniffMediaType(bytes),dim=dimensionsOf(bytes);
        if(!mediaType || !dim.width || !dim.height || dim.width*dim.height>MAX_PIXELS) throw Error('invalid image or excessive pixel count');
        const id=newId(),file=store.pathFor(id,extensionOf(mediaType));
        writeFileSync(file,bytes,{flag:'wx'});
        item={id,file,mediaType,...dim,model:record.model,prompt:record.prompt,createdAt:Date.now(),recovered:true};
        record.completed[index]=item;record.rows[index]=row.url?{url:row.url}:{};recovery.save(record);
      }
      store.add(item);
      images.push({id:item.id,path:item.file,mediaType:item.mediaType,width:item.width,height:item.height});
    } catch(error) {failures.push({index,reason:redact(error.message,settings)});}
  }
  let warning;try {await store.flush();} catch(error) {warning='Image files preserved; gallery save failed: '+redact(error.message,settings);}
  return {ok:images.length>0,partial:failures.length>0,images,failures,warning,model:record.model,requestId:record.requestId,responseModel:record.responseModel,recoveryId:record.id};
}
function redact(value,settings=loadSettings()) {
  let text=String(value);
  for(const secret of [settings.apiKey,...Object.values(settings.headers)]) {
    if(typeof secret==='string' && secret) text=text.replaceAll(secret,'[hidden]');
  }
  return text.replace(/https?:\/\/\S+/g,'[service URL]').slice(0,1000);
}
export function imageStatus() {
  const settings=loadSettings();let problem;
  try {targetOf(settings);} catch(error) {problem=redact(error.message,settings);}
  return {version:SERVER_VERSION,pluginPath:HERE,configFile:settings.configFile,dataDir:settings.dataDir,configured:!problem,problem,requestedModel:settings.model,hasApiKey:Boolean(settings.apiKey),timeoutMs:settings.timeoutMs,configurationScope:'persistent-local',nextAction:problem?'Fix the reported local configuration; never paste API keys into chat.':'Call generate_image with prompt and options; saved provider settings will be used. Do not ask for API URL or key again.'};
}

/** The model-facing content: a line per image, then the images themselves. */
function resultContent(value) {
  if(value.dryRun) return [{type:'text',text:JSON.stringify(value)}];
  const lines = [];
  if(value.partial) lines.push('Partial result: keep saved images; do not automatically regenerate (the original request may be charged).');
  if(value.warning) lines.push(value.warning);
  if(value.requestId) lines.push('Request ID: '+value.requestId);
  if(value.responseModel) lines.push('Provider-reported model: '+value.responseModel);
  if(value.recoveryId) lines.push('Recovery ID: '+value.recoveryId+' (recover_image downloads original output without generating again).');
  for(const failure of value.failures||[]) lines.push(`Image ${failure.index+1}: ${failure.reason}`);
  const images = Array.isArray(value?.images) ? value.images : [];
  const size = `${images[0]?.width ?? 0}×${images[0]?.height ?? 0}`;
  lines.push(
    `Generated ${images.length} image${images.length > 1 ? 's' : ''} with ${value.model} (${value.recipe ? `recipe: ${value.recipe.title}; ` : ''}${size}):`,
  );
  for (const image of images) {
    const animated = image.animation
      ? `, animated GIF: ${image.animation.frames} frames, ${image.animation.delayMs} ms each, sprite sheet at ${image.sheetPath}`
      : '';
    lines.push(`- ${image.path} — id ${image.id}, ${image.mediaType}, ${image.width}×${image.height}${animated}`);
  }
  if (value.recipe) lines.push(`Recipe: ${value.recipe.title} (${value.recipe.ref}).`);
  if (value.gifUnverified) {
    lines.push(`Warning: ${value.model} is not known to keep to the frame grid, so the GIF may show seams.`);
  }
  lines.push('Later calls can pass an image id (or a file path) in `images` to draw from it.');

  const content = [{ type: 'text', text: lines.join('\n') }];
  for (const image of images) {
    const bytes = readBytes(image.path, image.id);
    if (bytes.length > MAX_INLINE_BYTES) continue;
    content.push({ type: 'image', data: Buffer.from(bytes).toString('base64'), mimeType: image.mediaType });
  }
  return content;
}

// --- recipes -------------------------------------------------------------------

function recipeBrief(recipe, lang) {
  return {
    ref: recipe.ref,
    title: pick(recipe.title, lang),
    titles: recipe.title,
    summary: pick(recipe.summary, lang),
    category: recipe.category,
    tags: recipe.tags ?? [],
    slots: (recipe.slots ?? []).map((slot) => ({ name: slot.name, label: pick(slot.label, lang), default: slot.default ?? '' })),
    inputs: (recipe.inputs ?? []).map((input) => pick(input.label, lang)),
    params: recipe.params ?? {},
    origin: recipe.origin,
  };
}

async function imageRecipes(args) {
  const settings = loadSettings();
  assertDir(settings.dataDir);
  const store = createStore(settings.dataDir);
  const library = createLibrary({ dir: settings.dataDir, builtinDir: join(REPO, 'recipes'), store });
  const lang = settings.lang === 'zh' ? 'zh' : 'en';
  const action = textOf(args.action) || 'search';

  if (action === 'search' || action === 'list' || action === 'sources') {
    try {
      await library.ensure(8_000);
    } catch {
      // Community sources are optional.
    }
    if (action === 'sources') return { ok: true, sources: library.sources() };
    const category = textOf(args.category);
    let recipes = library.all();
    if (category !== '' && category !== 'all') recipes = recipes.filter((recipe) => recipe.category === category);
    const query = textOf(args.query);
    if (query !== '') recipes = searchRecipes(recipes, query);
    const limit = Math.min(50, Math.max(1, Number(args.limit) || 12));
    return {
      ok: true,
      total: recipes.length,
      categories: CATEGORIES,
      recipes: recipes.slice(0, limit).map((recipe) => recipeBrief(recipe, lang)),
    };
  }

  if (action === 'get') {
    const ref = textOf(args.ref);
    if (ref === '') throw new Error('action "get" needs `ref` (from a search result)');
    // Only community refs need the network; builtin and saved recipes are local files.
    if (/^community:/.test(ref)) {
      try {
        await library.ensure(4_000);
      } catch {
        // A missing community index just means the ref is unknown.
      }
    }
    const recipe = library.get(ref);
    if (!recipe) throw new Error(`there is no recipe "${ref}"`);
    return {
      ok: true,
      recipe: recipeBrief(recipe, lang),
      prompts: recipe.prompt,
      code: encodeRecipe(recipe),
    };
  }

  if (action === 'save' || action === 'import') {
    const raw = action === 'import' ? textOf(args.text) : objectArg(args.recipe);
    if (action === 'import' && raw === '') throw new Error('action "import" needs `text` (a dshimg1.… code or the recipe JSON)');
    if (action === 'save' && (!raw || Object.keys(raw).length === 0)) throw new Error('action "save" needs `recipe` (an object)');
    const recipe = action === 'import' ? parseRecipeText(raw) : raw;
    const stored = library.saveMine(recipe);
    return { ok: true, saved: recipeBrief(stored, lang), code: encodeRecipe(stored) };
  }

  if (action === 'update') {
    const ref = textOf(args.ref);
    if (ref === '') throw new Error('action "update" needs `ref` (a saved recipe)');
    const recipe = library.get(ref);
    if (!recipe) throw new Error(`there is no recipe "${ref}"`);
    if (recipe.origin !== 'mine') throw new Error(`"${ref}" is a ${recipe.origin} recipe; save a copy of it first`);
    const patch = objectArg(args.recipe);
    if (Object.keys(patch).length === 0) throw new Error('action "update" needs `recipe` (the fields to change)');
    const stored = library.updateMine(recipe.id, patch);
    return { ok: true, updated: recipeBrief(stored, lang) };
  }

  if (action === 'delete') {
    const ref = textOf(args.ref);
    if (ref === '') throw new Error('action "delete" needs `ref` (a saved recipe)');
    const recipe = library.get(ref);
    if (!recipe) throw new Error(`there is no recipe "${ref}"`);
    if (recipe.origin !== 'mine') throw new Error(`"${ref}" is a ${recipe.origin} recipe and cannot be deleted`);
    library.removeMine(recipe.id);
    return { ok: true, deleted: ref };
  }

  throw new Error(`unknown action "${action}"; use search, get, save, update, delete, import or sources`);
}

// --- tools ---------------------------------------------------------------------

const TOOLS = [
  {name:'images_status',description:'Check existing persistent local image provider settings before asking the user about configuration. New chats reuse the same settings. If configured is true, generate directly without asking for API URL or key. Shows version, paths and model without exposing secrets or contacting the provider.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'recover_image',description:'Recover original image downloads using recoveryId, without calling generation. GIFs recover as the original sprite sheet. Do not run concurrently for the same ID.',inputSchema:{type:'object',properties:{recoveryId:{type:'string'}},required:['recoveryId'],additionalProperties:false}},
  {
    name: 'generate_image',
    description:
      'Ask for a picture and get one. Use whenever the user wants an image made: illustration, photo, poster, icon, sticker, logo concept, texture, or an animated GIF. ' +
      'Write the prompt yourself from the request (subject, composition, style, lighting, colors, text in the image); a recipe may supply the prompt instead. ' +
      'Images are saved and returned as image content plus file paths. Input images can guide an edit or a consistent character: pass gallery ids or file paths in `images`. ' +
      CONFIGURATION_GUIDANCE,
    inputSchema: {
      type: 'object',
      additionalProperties:false,
      properties: {
        dryRun:{type:'boolean',description:'Preview the request without contacting the image provider.'},
        prompt: {
          type: 'string',
          description:
            'A complete description of the image: subject, what happens, composition, style, lighting, colors, and any text that must appear (in quotes). Leave out when `recipe` already carries the prompt and no extra direction is needed.',
        },
        recipe: {
          type: 'string',
          description:
            'A recipe ref from image_recipes (e.g. "builtin:…", "mine:…", "community:…"). Its prompt is drawn, with `slots` filled in and `prompt` added as extra direction.',
        },
        slots: {
          type: 'object',
          description: 'Values for the recipe\'s blanks, keyed by slot name (see image_recipes "get").',
          additionalProperties: true,
        },
        size: {
          type: 'string',
          description: 'Image size, e.g. "1024x1024", "1536x1024" (landscape) or "1024x1536" (portrait). Leave out for the recipe\'s or the default size.',
        },
        quality: { type: 'string', description: 'Quality tier when the model takes one (low, medium, high). Leave out for the default.' },
        n: { type: 'integer', minimum: 1, maximum: MAX_N, description: `How many images, 1 to ${MAX_N}. Leave out for one.` },
        frames: {
          type: 'integer',
          description:
            'Set to make an animated GIF instead of a still: how many frames (4, 6, 9 or 16; others round to the nearest). Describe one continuous, looping motion of a single scene, and leave size out unless the frames must be wide or tall.',
        },
        frameMs: { type: 'integer', minimum:40, maximum:1000, description: 'With frames: how long each frame shows, in milliseconds (40–1000, default 100). Lower is faster.' },
        images: {
          type: 'array',
          maxItems:MAX_INPUT_IMAGES,
          items: { type: 'string' },
          description: `Input images (up to ${MAX_INPUT_IMAGES}), each one: the id of an image this tool generated earlier, or a file path (absolute, ~/…, or relative to the working directory). PNG, JPEG or WebP. Leave out to draw from the prompt alone.`,
        },
      },
    },
  },
  {
    name: 'image_recipes',
    description:
      'The recipe library for generate_image: tested prompt templates (builtin, yours, community) with blanks to fill. ' +
      'Use it to find a recipe for a look the user asks for (action "search"), read one fully with its blanks (action "get"), ' +
      'or save, update, delete and import recipes (a dshimg1.… code or JSON). Recipes make results more consistent than a from-scratch prompt.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['search', 'get', 'save', 'update', 'delete', 'import', 'sources'],
          description: 'What to do. Defaults to "search".',
        },
        query: { type: 'string', description: 'search: words to match in titles, tags, summaries and prompts.' },
        category: { type: 'string', description: `search: keep one category (${CATEGORIES.join(', ')}).` },
        limit: { type: 'integer', description: 'search: how many to return (default 12, at most 50).' },
        ref: { type: 'string', description: 'get / update / delete: the recipe\'s ref (e.g. "mine:abc123").' },
        recipe: {
          type: 'object',
          description: 'save / update: the recipe object ({ title, prompt, category?, tags?, slots?, params?, inputs? }); update takes just the fields to change.',
        },
        text: { type: 'string', description: 'import: a recipe code (dshimg1.…) or the recipe JSON, as pasted from elsewhere.' },
      },
    },
  },
];

// --- MCP stdio -----------------------------------------------------------------

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function fail(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handle(message) {
  const { id, method, params } = message;
  const isNotification = id === undefined || id === null;
  if(isNotification) return;

  if (method === 'initialize') {
    const asked = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
    return reply(id, {
      protocolVersion: /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : '2024-11-05',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      instructions:
        'generate_image makes pictures (and GIFs) from a description and saves them; image_recipes finds and manages prompt recipes. ' +
        CONFIGURATION_GUIDANCE,
    });
  }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: TOOLS });
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    try {
      const def=TOOLS.find(tool=>tool.name===name);
      if(def) validate(params?.arguments??{},def.inputSchema);
      if(name==='images_status') return reply(id,{content:[{type:'text',text:JSON.stringify(imageStatus())}]});
      if(name==='recover_image') {const value=await recoverImage(args,pending.get(id)?.signal);return reply(id,{content:resultContent(value),isError:!value.ok});}
      if (name === 'generate_image') {const value=await generateImage(args,pending.get(id)?.signal);return reply(id, { content: resultContent(value),isError:!value.ok });}
      if (name === 'image_recipes') {
        const value = await imageRecipes(args);
        return reply(id, { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
      }
      return reply(id, { content: [{ type: 'text', text: `Unknown tool "${name}".` }], isError: true });
    } catch (error) {
      return reply(id, { content: [{ type: 'text', text: redact(error?.message ?? error) }], isError: true });
    }
  }
  if (isNotification) return undefined;
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return undefined;
  return fail(id, -32601, `Method not found: ${method}`);
}

const pending=new Map();
function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    process.stdout.write(
      [
        'Usage: node codex/mcp-server.mjs [--config <file>] [--dir <dir>] [--check]',
        '',
        'An MCP stdio server exposing generate_image and image_recipes.',
        'Settings: <dir>/config.json (default ~/.codex/dsh-images/config.json), overridden by DSH_IMAGES_* variables.',
        '',
      ].join('\n'),
    );
    return;
  }
  if (process.argv.includes('--check')) {
    process.stdout.write(`${JSON.stringify(imageStatus(), null, 2)}\n`);
    return;
  }

  // stdout carries protocol messages only; anything else goes to stderr.
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();
  lines.on('line', (line) => {
    const text = line.trim();
    if (text === '') return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      process.stderr.write(`${SERVER_NAME}: ignoring a line that is not JSON\n`);
      return;
    }
    if (!message || typeof message !== 'object' || typeof message.method !== 'string') {
      if (message && typeof message.id !== 'undefined') fail(message.id, -32600, 'Invalid Request');
      return;
    }
    if(message.method==='notifications/cancelled') {pending.get(message.params?.requestId)?.abort();return;}
    if(message.method==='tools/call' && message.id!=null) pending.set(message.id,new AbortController());
    // Cancellation bypasses the queue so it can interrupt an active request.
    chain = chain.then(() => handle(message)).catch((error) => {
      process.stderr.write(`${SERVER_NAME}: ${redact(error?.message ?? error)}\n`);
      if (message.id !== undefined && message.id !== null) fail(message.id, -32603, redact(error?.message ?? error));
    }).finally(()=>pending.delete(message.id));
  });
  lines.on('close', () => {
    chain.then(() => process.exit(0));
  });
}

if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) main();
