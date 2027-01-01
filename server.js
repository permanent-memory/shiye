 'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const cheerio = require('cheerio');
const JSZip = require('jszip');
const {directRequest}=require('./direct-request');
const { searchHTML, pageHTML, fetchImageBuffer, closeBrowser } = require('./browser');
// The desktop environment may expose a local HTTP proxy through Windows
// Internet Settings while Node's fetch does not read that setting by default.
// Honor an explicit proxy first, then the user's system setting so text-only
// fallback sources remain usable in the packaged app as well.
try {
 const configuredProxy=process.env.HTTPS_PROXY||process.env.https_proxy||process.env.HTTP_PROXY||process.env.http_proxy||(()=>{
  if(process.platform!=='win32')return '';
  try { const output=spawnSync('reg',['query','HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings','/v','ProxyServer'],{windowsHide:true,encoding:'utf8'}).stdout||'';return output.match(/REG_(?:SZ|EXPAND_SZ)\s+(.+)/)?.[1]?.trim()||''; } catch { return ''; }
 })();
 if(configuredProxy){const {ProxyAgent,setGlobalDispatcher}=require('undici');setGlobalDispatcher(new ProxyAgent(configuredProxy.startsWith('http')?configuredProxy:'http://'+configuredProxy));}
} catch { /* fetch can still use a direct connection when no proxy library is available */ }
const bundledSources = fs.readdirSync(path.join(__dirname, 'sources')).filter(f=>f.endsWith('.json')).map(f=>JSON.parse(fs.readFileSync(path.join(__dirname,'sources',f),'utf8')));
const customSourceDir = process.env.SHIYE_DATA_DIR || path.join(__dirname, '.shiye-data');
const customSourceFile = path.join(customSourceDir, 'custom-sources.json');
function readCustomSources(){
 try{const value=JSON.parse(fs.readFileSync(customSourceFile,'utf8'));return Array.isArray(value)?value:[];}catch{return [];}
}
function writeCustomSources(){fs.mkdirSync(customSourceDir,{recursive:true});fs.writeFileSync(customSourceFile,JSON.stringify(customSources,null,2),'utf8');}
let customSources=readCustomSources().map(source=>({...source,custom:true}));
let sources=[...bundledSources,...customSources];
const { AsyncLocalStorage } = require('node:async_hooks');
const requestContext = new AsyncLocalStorage();
const discoverCache = new Map(), metadataCache = new Map();
const cache = new Map(), booksCache = new Map(), chapterCache = new Map();
const imageCache = new Map(), pendingImages = new Map();
const pendingDocuments = new Map(), pendingOperations = new Map(), sourceHealth = new Map();

function validateSource(source){
 const errors=[];
 if(!source?.id||!source?.name)errors.push('缺少 id 或 name');
 try{const base=new URL(source.baseUrl);if(!['http:','https:'].includes(base.protocol))errors.push('baseUrl 必须使用 http 或 https');}
 catch{errors.push('baseUrl 不是有效网址');}
 if(!source.bookIdPattern)errors.push('缺少 bookIdPattern');
 if(!source.search?.rules||!source.search.rules.list)errors.push('缺少 search.rules.list');
 if(!source.detail?.catalogUrl||!source.detail?.rules?.name)errors.push('detail 配置不完整');
 if(!source.catalog?.list||!source.catalog?.name||!source.catalog?.url)errors.push('catalog 配置不完整');
 if(!source.content?.container||!Array.isArray(source.content.removeLinesMatching))errors.push('content 配置不完整');
 if(source.discover&&(!source.discover.pagePattern||!source.discover.rules?.list))errors.push('discover 配置不完整');
 return errors;
}
const invalidSources=sources.flatMap(source=>validateSource(source).map(error=>`${source?.id||'unknown'}：${error}`));
if(invalidSources.length)throw new Error('书源配置校验失败：'+invalidSources.join('；'));
function sourceHealthSnapshot(){
 return Object.fromEntries(sources.map(source=>{
  const item=sourceHealth.get(source.id)||{};
  return [source.id,{status:item.status||'unknown',operation:item.operation||'',ok:item.ok??null,message:item.message||'',consecutiveFailures:item.consecutiveFailures||0,lastLatencyMs:item.lastLatencyMs??null,lastSuccess:item.lastSuccess?new Date(item.lastSuccess).toISOString():null,lastFailure:item.lastFailure?new Date(item.lastFailure).toISOString():null}];
 }));
}
function recordSourceHealth(source,ok,operation,error,started){
 const previous=sourceHealth.get(source.id)||{};
 sourceHealth.set(source.id,{status:ok?'healthy':'unhealthy',operation,ok,message:ok?'':String(error?.message||error||'请求失败'),consecutiveFailures:ok?0:(previous.consecutiveFailures||0)+1,lastLatencyMs:Date.now()-started,lastSuccess:ok?Date.now():previous.lastSuccess,lastFailure:ok?previous.lastFailure:Date.now()});
}
async function trackedSource(source,operation,task){
 const started=Date.now();
 try{const result=await task();recordSourceHealth(source,true,operation,null,started);return result;}
 catch(error){recordSourceHealth(source,false,operation,error,started);throw error;}
}
function cacheSnapshot(){
 return {discover:discoverCache.size,metadata:metadataCache.size,search:cache.size,books:booksCache.size,chapters:chapterCache.size,images:imageCache.size,inFlightOperations:pendingOperations.size,inFlightDocuments:pendingDocuments.size,inFlightImages:pendingImages.size};
}
async function dedupeOperation(key,task){
 if(pendingOperations.has(key))return pendingOperations.get(key);
 const operation=Promise.resolve().then(task);pendingOperations.set(key,operation);
 try{return await operation;}finally{pendingOperations.delete(key);}
}
function localParagraphsFromHtml(html){
 const $=cheerio.load(html);$('script,style,noscript,iframe,form,button,nav').remove();
 const root=$('body').length?$('body'):$('html');root.find('br').replaceWith('\n');root.find('h1,h2,h3,h4,p,div,li,blockquote').each((_,el)=>{$(el).prepend('\n').append('\n');});
 return root.text().replace(/\u0000/g,'').split(/\r?\n/).map(v=>v.replace(/\s+/g,' ').trim()).filter(Boolean);
}
function localParagraphsFromText(text){
 return String(text||'').replace(/\r\n?/g,'\n').split(/\n+/).map(v=>v.trim()).filter(Boolean);
}
async function importLocalBook(payload){
 if(!payload||typeof payload.name!=='string'||typeof payload.data!=='string')throw new Error('本地书籍数据不完整');
 const name=payload.name.trim(),extension=path.extname(name).toLowerCase();
 if(!name||!['.txt','.md','.markdown','.html','.htm','.epub','.pdf'].includes(extension))throw new Error('支持 TXT、Markdown、HTML、EPUB 和 PDF 文件');
 const buffer=Buffer.from(payload.data,'base64');if(!buffer.length||buffer.length>60*1024*1024)throw new Error('本地书籍大小需在 60 MB 以内');
 let title=name.replace(/\.[^.]+$/,'')||'未命名书籍',author='',cover='',chapters=[];
 if(extension==='.epub'){
  const zip=await JSZip.loadAsync(buffer),containerFile=zip.file('META-INF/container.xml');if(!containerFile)throw new Error('EPUB 缺少容器信息');
  const container=cheerio.load(await containerFile.async('string')),rootfile=container('rootfile').attr('full-path');if(!rootfile)throw new Error('EPUB 缺少 OPF 文件');
  const opfFile=zip.file(rootfile);if(!opfFile)throw new Error('EPUB OPF 文件不存在');const opf=cheerio.load(await opfFile.async('string'),{xmlMode:true});
  title=opf('metadata title, metadata dc\\:title').first().text().trim()||title;author=opf('metadata creator, metadata dc\\:creator').first().text().trim()||'';
  const manifest=new Map();opf('manifest item').each((_,el)=>manifest.set(opf(el).attr('id'),{href:opf(el).attr('href')||'',media:opf(el).attr('media-type')||''}));
  const opfDir=path.posix.dirname(rootfile);const resolveHref=href=>path.posix.normalize(path.posix.join(opfDir,decodeURIComponent(href))).replace(/^\.\//,'');
  const coverId=opf('metadata meta[name="cover"]').attr('content'),coverItem=(coverId&&manifest.get(coverId))||[...manifest.values()].find(item=>item.media.startsWith('image/'));if(coverItem){const coverFile=zip.file(resolveHref(coverItem.href));if(coverFile){const coverBuffer=await coverFile.async('nodebuffer');if(coverBuffer.length<=3*1024*1024)cover=`data:${coverItem.media};base64,${coverBuffer.toString('base64')}`;}}
  const spine=[];opf('spine itemref').each((_,el)=>{const item=manifest.get(opf(el).attr('idref'));if(item)spine.push(item);});
  for(let index=0;index<spine.length&&index<500;index++){
   const item=spine[index],file=zip.file(resolveHref(item.href));if(!file)continue;const paragraphs=localParagraphsFromHtml(await file.async('string'));if(!paragraphs.length)continue;
   const chapterTitle=paragraphs.find(p=>p.length<80)||`第 ${index+1} 章`;chapters.push({name:chapterTitle,url:`local:${index}`,paragraphs,content:paragraphs.join('\n\n')});
  }
 }else if(extension==='.pdf'){
  chapters=[{name, url:'local:0', paragraphs:[], content:'', pdfData:`data:application/pdf;base64,${buffer.toString('base64')}`}];
 }else{
  const text=new TextDecoder('utf-8').decode(buffer);const paragraphs=extension==='.html'||extension==='.htm'?localParagraphsFromHtml(text):localParagraphsFromText(text.replace(/^---[\s\S]*?---/,'').replace(/^#{1,6}\s+/gm,''));
  if(!paragraphs.length)throw new Error('文件内没有可阅读的正文');chapters=[{name:'正文',url:'local:0',paragraphs,content:paragraphs.join('\n\n')}];
 }
 if(!chapters.length)throw new Error('没有解析出可阅读章节');
 const id=crypto.createHash('sha1').update(name+'\0'+buffer).digest('hex').slice(0,20);
 return {id,source:'local',sourceName:'本地书籍',url:'local:'+id,name:title,author,cover,chapters,localFormat:extension.slice(1)};
}
function readRequestBody(req,maxBytes=70*1024*1024){
 return new Promise((resolve,reject)=>{let size=0;const chunks=[];req.on('data',chunk=>{size+=chunk.length;if(size>maxBytes){reject(new Error('请求数据过大'));req.destroy();return;}chunks.push(chunk);});req.on('end',()=>resolve(Buffer.concat(chunks)));req.on('error',reject);});
}
async function browserImage(url,referer){
 const hit=imageCache.get(url);
 if(hit&&Date.now()-hit.time<3600000)return hit.data;
 imageCache.delete(url);
 if(pendingImages.has(url))return pendingImages.get(url);
 const operation=(async()=>{
  const {buffer,contentType}=await fetchImageBuffer(url,referer),data={buffer,type:contentType};
  if(imageCache.size>=100)imageCache.delete(imageCache.keys().next().value);
  imageCache.set(url,{data,time:Date.now()});return data;
 })();
 pendingImages.set(url,operation);
 try{return await operation;}finally{pendingImages.delete(url);}
}
function remember(map,key,data,ttl=300000){if(map.size>=500)map.delete(map.keys().next().value);map.set(key,{data,time:Date.now(),ttl});return data;}
function cached(map,key){const item=map.get(key);if(item && Date.now()-item.time<item.ttl)return item.data;map.delete(key);}
function stale(map,key){return map.get(key)?.data;}
function checkDeadline(){const ctx=requestContext.getStore();if(ctx?.signal.aborted)throw new Error('自动换源超时');}
// Upstreams may answer 403 HTML while claiming image/jpeg, so trust the bytes.
function isImageBuffer(buffer){
 if(!buffer||buffer.length<4)return false;
 const head=buffer.subarray(0,12).toString('hex');
 return head.startsWith('ffd8ff')||head.startsWith('89504e47')||head.startsWith('47494638')||head.startsWith('424d')
  ||(head.startsWith('52494646')&&buffer.subarray(8,12).toString()==='WEBP')
  ||(buffer.subarray(4,8).toString()==='ftyp'&&/avif|heic|mif1/.test(buffer.subarray(8,12).toString()));
}
function sendImage(res,buffer,type){
 const kind=/^image\/(jpeg|png|gif|webp|avif|bmp)$/i.exec(type||'')?.[1]||'jpeg';
 res.writeHead(200,{'Content-Type':'image/'+kind,'Cache-Control':'public, max-age=3600','X-Content-Type-Options':'nosniff'});
 res.end(buffer);
}

function absolute(value, s) { return value ? new URL(value, s.baseUrl).href : ''; }
function allowed(value, s) {
 const u = new URL(absolute(value,s));
 if (!['http:','https:'].includes(u.protocol) || u.hostname !== new URL(s.baseUrl).hostname) throw new Error('URL 必须属于所选书源');
 return u.href;
}
function imageAllowed(value, s) {
 const u = new URL(absolute(value,s));
 const base = new URL(s.baseUrl).hostname, hosts = [base, ...(s.imageHosts||[])];
 if (!['http:','https:'].includes(u.protocol) || !hosts.some(h => u.hostname === h || u.hostname.endsWith('.' + h))) throw new Error('URL 必须属于所选书源');
 return u.href;
}
function rule($, el, spec) {
 const i=spec.lastIndexOf('@'); const selector=i<0?spec:spec.slice(0,i); const attr=i<0?'text':spec.slice(i+1);
 const node=selector?$(el).find(selector).first():$(el);
 return (attr==='text'?node.text():attr==='html'?node.html():node.attr(attr)||'')?.trim()||'';
}
function fallbackCoverUrl(s, fallback, href, context) {
 const existing=context?.find('img').first().attr('data-original')||context?.find('img').first().attr('src')||'';
 if(existing)return absolute(existing,s);
 const match=String(href||'').match(/^\/novel\/(\d+)(?:\.html)?$/);
 if(!match||!fallback?.coverPattern)return '';
 const id=match[1],bucket=id.length>3?id[0]:'0';
 return absolute(fallback.coverPattern.replaceAll('{id}',id).replaceAll('{bucket}',bucket),s);
}
async function request(url, options={}) {
 let last;
 const maxAttempts=3;
 for(let attempt=0;attempt<maxAttempts;attempt++) {
  checkDeadline();
  const controller=new AbortController(); const ctx=requestContext.getStore();const abort=()=>controller.abort();ctx?.signal.addEventListener('abort',abort,{once:true});const timer=setTimeout(abort,Math.min(15000,ctx?Math.max(1,ctx.deadline-Date.now()):15000));
  try {
   if(options.direct)return await directRequest(url,{...options,signal:controller.signal});
   const res=await fetch(url,{...options,signal:controller.signal});
   if(!res.ok){const error=new Error(`上游 HTTP ${res.status}`);error.status=res.status;error.retryable=[408,425,429,500,502,503,504].includes(res.status);error.retryAfter=Number(res.headers.get('retry-after'))||0;throw error;}
   const buffer=Buffer.from(await res.arrayBuffer());
   if(!buffer.length) throw new Error('上游返回空响应');
   return {buffer,type:res.headers.get('content-type')||''};
  } catch(e) {last=e;const retryable=e?.retryable!==false&&(!e?.status||[408,425,429,500,502,503,504].includes(e.status));if(attempt<maxAttempts-1&&retryable&&!ctx?.signal.aborted){const retryAfter=Math.min(5000,Math.max(0,Number(e.retryAfter||0)*1000));const delay=retryAfter||350*(attempt+1)+Math.round(Math.random()*180);await new Promise(resolve=>setTimeout(resolve,delay));}else break;} finally {clearTimeout(timer);ctx?.signal.removeEventListener('abort',abort);}
 }
 throw new Error(last?.name==='AbortError'?'请求超时（每次 15 秒，已重试 2 次）':last?.message||'上游请求失败');
}
function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));}
function safeMarkdownUrl(value,base){try{const clean=String(value??'').trim().replace(/\s+["'][^"']*["']\s*$/,'');return new URL(clean,base).href;}catch{return '';}}
function markdownInline(value,base){
 let text=escapeHtml(String(value??''));
 text=text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g,(_,alt,url)=>{const href=safeMarkdownUrl(url,base);return href?`<img src="${escapeHtml(href)}" alt="${escapeHtml(alt)}">`:'';});
 text=text.replace(/\[([^\]]+)\]\(([^)]+)\)/g,(_,label,url)=>{const href=safeMarkdownUrl(url,base);return href?`<a href="${escapeHtml(href)}">${label}</a>`:label;});
 return text.replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/`([^`]+)`/g,'<code>$1</code>');
}
function jinaMarkdownToHtml(raw,sourceUrl){
 const lines=String(raw||'').replace(/\r\n?/g,'\n').split('\n');
 const title=(lines.find(line=>/^Title:\s*/.test(line))||'').replace(/^Title:\s*/,'').trim();
 const marker=lines.findIndex(line=>line.trim()==='Markdown Content:');
 const body=(marker>=0?lines.slice(marker+1):lines).map(line=>line.trim()).filter(Boolean);
 const read=/\/book\/read(?:\/|$)/i.test(sourceUrl);
 const output=[];
 if(read){
  if(title)output.push(`<h1>${escapeHtml(title)}</h1>`);
  output.push('<article class="chapter-content">');
  for(const line of body){
   if(/^#{1,6}\s+/.test(line))output.push(`<h2>${markdownInline(line.replace(/^#{1,6}\s+/,''),sourceUrl)}</h2>`);
   else output.push(`<p>${markdownInline(line,sourceUrl)}</p>`);
  }
  output.push('</article>');
  return output.join('');
 }
 let card=null;
 const flushCard=()=>{if(!card)return;const status=card.status?`<span class="status">${escapeHtml(card.status)}</span>`:'';const author=card.author?`<span class="author">${escapeHtml(card.author)}</span>`:'';const imprint=card.imprint?`<span class="imprint">${escapeHtml(card.imprint)}</span>`:'';output.push(`<article class="book-card"><div class="cover"><img src="${escapeHtml(card.cover)}" alt="${escapeHtml(card.name)}"></div><h3><a href="${escapeHtml(card.href)}">${escapeHtml(card.name)}</a></h3>${author}${imprint}${status}</article>`);card=null;};
 for(const line of body){
  const imageCard=line.match(/^\[!\[[^\]]*\]\(([^)]+)\)(.*?)\]\(([^)]+)\)/);
  if(imageCard){flushCard();const label=imageCard[2].trim();const statusMatch=label.match(/(连载中|已完结|完结)$/);card={cover:safeMarkdownUrl(imageCard[1],sourceUrl),name:(statusMatch?label.slice(0,statusMatch.index):label).trim(),status:statusMatch?.[1]||'',href:safeMarkdownUrl(imageCard[3],sourceUrl)};continue;}
  if(card){
   const heading=line.match(/^###\s+\[([^\]]+)\]\(([^)]+)\)/);if(heading){card.name=heading[1].trim();card.href=safeMarkdownUrl(heading[2],sourceUrl);continue;}
   const author=line.match(/^(?:\[([^\]]+)\]\([^)]*\/author\/[^)]*\)|([^·]+))\s*·\s*\d+\s*章/);if(author){card.author=(author[1]||author[2]||'').trim();continue;}
   if(/轻小说/.test(line)&&/(连载中|已完结|完结)/.test(line)){card.imprint=line.replace(/(连载中|已完结|完结).*$/,'').trim();card.status=line.match(/(连载中|已完结|完结)/)?.[1]||card.status;continue;}
   if(/\/book\/(?:info|read)\//.test(line)||/^\[/.test(line)||line.length>20)continue;
  }
  const standalone=line.match(/^!\[[^\]]*\]\(([^)]+)\)/);
  if(standalone){flushCard();output.push(`<div class="detail-cover"><img src="${escapeHtml(safeMarkdownUrl(standalone[1],sourceUrl))}" alt="封面"></div>`);continue;}
  const heading=line.match(/^##\s+(.+)/);if(heading){flushCard();output.push(`<h2>${markdownInline(heading[1],sourceUrl)}</h2>`);continue;}
  if(/^作者[：:]/.test(line)){flushCard();const match=line.match(/\*\*([^*]+)\*\*/);output.push(`<p class="byline">${escapeHtml(match?.[1]||line.replace(/^作者[：:]/,''))}</p>`);continue;}
  if(/(已完结|连载中|完结)/.test(line)&&/\]\(/.test(line)){flushCard();const status=line.match(/(已完结|连载中|完结)/)?.[1]||'';const links=[...line.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map(m=>`<a class="category" href="${escapeHtml(safeMarkdownUrl(m[2],sourceUrl))}">${escapeHtml(m[1])}</a>`).join('');output.push(`<div class="book-meta"><span class="status">${escapeHtml(status)}</span>${links}</div>`);continue;}
  if(/已收录章节|最近整理/.test(line)){flushCard();output.push(`<p class="book-stats">${markdownInline(line,sourceUrl)}</p>`);continue;}
  if(/\/book\/read\//.test(line)){flushCard();const links=[...line.matchAll(/\[([^\]]+)\]\(([^)]+\/book\/read\/[^)]+)\)/g)].map(m=>`<a class="chapter-link" href="${escapeHtml(safeMarkdownUrl(m[2],sourceUrl))}">${escapeHtml(m[1].replace(/[_*]/g,''))}</a>`).join('');if(links)output.push(`<div class="chapter-list">${links}</div>`);continue;}
  if(line.length>30&&!/^(LIBRARY|BOOKS|VOLUMES|RELATED STORIES|READER REVIEWS)/.test(line)&&!/^\[首页\]/.test(line)){flushCard();output.push(`<p class="book-intro">${markdownInline(line,sourceUrl)}</p>`);}
 }
 flushCard();
 return output.join('');
}
async function document(url,s, options={}) {
 const requestOptions={...options,direct:!!s.direct,headers:{'User-Agent':'Mozilla/5.0','Accept-Language':'zh-CN,zh;q=0.9',...s.headers,...options.headers}};
 if(s.proxyBaseUrl)requestOptions.headers['User-Agent']='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
 const key=JSON.stringify([s.id,url,requestOptions.method||'GET',requestOptions.body||'',requestOptions.headers]);
 if(pendingDocuments.has(key))return pendingDocuments.get(key);
 const operation=(async()=>{
  let requestUrl=url;
  if(s.proxyBaseUrl){const upstream=new URL(url);requestUrl=s.proxyBaseUrl.replace(/\/$/,'')+upstream.pathname+upstream.search;}
  const response=await request(requestUrl,{...requestOptions,direct:false});
  const charset=response.type.match(/charset\s*=\s*["']?([^\s;"']+)/i)?.[1]||'utf-8';
  let text;
  try{text=new TextDecoder(charset).decode(response.buffer);}catch{text=new TextDecoder('utf-8').decode(response.buffer);}
  return cheerio.load(s.proxyFormat==='markdown'?jinaMarkdownToHtml(text,url):text);
 })();
 pendingDocuments.set(key,operation);
 try{return await operation;}finally{pendingDocuments.delete(key);}
}
async function search(s,key) {
 checkDeadline();
 if(s.search.unsupported) throw new Error(s.search.unsupportedMessage||'该源暂不支持搜索');
 const ck=s.id+':'+key; const previous=cache.get(ck); if(previous&&Date.now()-previous.time<60000) return previous.data;
 const replace=v=>v.replaceAll('{{key}}',encodeURIComponent(key));
 const url=absolute(replace(s.search.url),s);
 const options={method:s.search.method||'GET',...(s.search.body?{body:replace(s.search.body)}:{}),headers:{'Content-Type':'application/x-www-form-urlencoded',...(s.search.referer?{Referer:s.search.referer}:{})}};
 let $,fallbackUsed=false;
 if(s.search.preferFallback&&s.search.fallback){$=await document(allowed(absolute(s.search.fallback.url||'/',s),s),s,options);fallbackUsed=true;}
 else try{$=s.search.needsBrowser?cheerio.load(await searchHTML(s,url,options)):await document(url,s,options);}
 catch(error){if(!s.search.fallback){if(previous?.data?.length)return previous.data;throw error;}$=await document(allowed(absolute(s.search.fallback.url||'/',s),s),s,options);fallbackUsed=true;}
 const results=[]; const seen=new Set();
 const rules=fallbackUsed&&s.search.fallback.rules?s.search.fallback.rules:s.search.rules;
 $(rules.list).each((_,el)=>{const url=absolute(rule($,el,rules.url),s); const name=rule($,el,rules.name); if(url&&name&&!seen.has(url)){seen.add(url);results.push({source:s.id,sourceName:s.name,name,url,author:rule($,el,rules.author)});}});
  if(fallbackUsed&&s.search.fallback.genericNovelLinks){$('a[href^="/novel/"]').each((_,el)=>{const href=$(el).attr('href')||'',match=href.match(/^\/novel\/\d+(?:\.html)?$/);if(!match)return;const context=$(el).closest('.bookbox,.mind-book,.book-info,.itemInfo');const contextual=context.find('.bookname,.book-name,.book-title').first().text().replace(/\s+/g,' ').trim();const raw=$(el).text().replace(/\s+/g,' ').trim();const name=contextual||$(el).attr('title')||$(el).attr('aria-label')||raw||$(el).find('img').attr('alt')||'';if(!name||/^(立即阅读|开始阅读|阅读)$/.test(name))return;const url=absolute(href,s);if(seen.has(url))return;seen.add(url);results.push({source:s.id,sourceName:s.name,name,url,author:'',cover:fallbackCoverUrl(s,s.search.fallback,href,context)});});}
 if(fallbackUsed){const needle=key.toLocaleLowerCase(),matched=results.filter(item=>(item.name+' '+(item.author||'')).toLocaleLowerCase().includes(needle));if(!matched.length)throw new Error('轻小说搜索受到站点验证码保护，请先从发现页选择书籍');return matched;}
 if(!results.length && /搜索间隔/.test($.html())) throw new Error('站点搜索限流，请等待 15 秒后重试');
 cache.set(ck,{time:Date.now(),data:results}); return results;
}
function chapterNumber(name){const match=name.match(/第([0-9０-９一二三四五六七八九十百千万零〇两]+)[章回节話话－-]/);if(!match)return /序|楔子/.test(name)?0:Infinity;const t=match[1].normalize('NFKC');if(/^\d+$/.test(t))return Number(t);const digits={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9},units={十:10,百:100,千:1000,万:10000};let sum=0,value=0;for(const c of t){if(c in digits)value=digits[c];else{sum+=(value||1)*units[c];value=0;}}return sum+value;}
function chapterBlocks($,container,s,filters){
 const blocks=[],buffer=[];
 const skipTags=new Set(['script','style','ins','iframe','noscript','form','button','nav']);
 const blockTags=new Set(['address','article','blockquote','dd','div','dl','dt','figcaption','figure','footer','h1','h2','h3','h4','h5','h6','header','li','ol','p','pre','section','table','tr','ul']);
 const flush=()=>{const text=buffer.join('').replace(/\u0000/g,'').replace(/\s+/g,' ').trim();buffer.length=0;if(!text||filters.some(re=>re.test(text)))return;blocks.push({type:'text',text});};
 const imageSource=attrs=>attrs['data-src']||attrs['data-original']||attrs['data-lazy-src']||attrs['data-image']||attrs.src||String(attrs.srcset||'').split(/[\s,]+/)[0]||'';
 const walk=el=>{
  if(el.type==='text'){buffer.push(el.data||'');return;}
  if(el.type!=='tag')return;
  const tag=String(el.name||'').toLowerCase();if(skipTags.has(tag))return;
  if(blockTags.has(tag))flush();
  if(tag==='br'){flush();return;}
  if(tag==='img'){flush();const raw=imageSource(el.attribs||{});if(raw){try{blocks.push({type:'image',url:imageAllowed(raw,s),alt:String(el.attribs?.alt||'').trim()});}catch{}}return;}
  (el.children||[]).forEach(walk);if(blockTags.has(tag))flush();
 };
 container.contents().each((_,el)=>walk(el));flush();return blocks;
}
async function detail(s,url){
 checkDeadline();url=allowed(url,s);const key=s.id+':'+url,hit=cached(metadataCache,key);if(hit)return hit;
 const $=await document(url,s); const r=s.detail.rules;
 const data={source:s.id,sourceName:s.name,url,name:rule($,$.root(),r.name),author:rule($,$.root(),r.author),intro:rule($,$.root(),r.intro),cover:absolute(rule($,$.root(),r.cover),s)};
 for(const field of ['category','status','updateTime','latestChapter'])data[field]=r[field]?rule($,$.root(),r[field]):'';
 data.updateTime=data.updateTime.replace(/^(?:更新时间|最后更新|更新于)[:：\s]*/,'');
 const dateMatch=data.updateTime.match(/\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?/);if(dateMatch)data.updateTime=dateMatch[0];
 if(!data.name) throw new Error('未找到书籍详情，站点可能拦截了请求');
 if(metadataCache.size>=100)metadataCache.delete(metadataCache.keys().next().value);
 return remember(metadataCache,key,{data,$},60000);
}
async function book(s,url){
 checkDeadline();const key=s.id+':'+url,hit=cached(booksCache,key);if(hit)return hit;
 url=allowed(url,s);const id=[s.bookIdPattern,...(s.bookIdPatterns||[])].map(pattern=>url.match(new RegExp(pattern))?.[1]).find(Boolean);if(!id)throw new Error('无法提取书籍 id');
 const {data:metadata,$}=await detail(s,url),data={...metadata};
 const catalogHref=s.detail.catalogUrlRule?rule($,$.root(),s.detail.catalogUrlRule):'';
 const catalogUrl=allowed(catalogHref||s.detail.catalogUrl.replaceAll('{{id}}',id),s),c=await document(catalogUrl,s);
 const pages=s.catalog.pages,urls=pages?c(pages.list).toArray().map(el=>allowed(rule(c,el,pages.url),s)):[];
 const ordered=urls.length?[...new Set(urls)].slice(0,50):[catalogUrl],seen=new Set();data.chapters=[];
 for(const pageUrl of ordered){const page=pageUrl===catalogUrl?c:pageUrl===url?$:await document(pageUrl,s);page(s.catalog.list).each((_,el)=>{const u=absolute(rule(page,el,s.catalog.url),s),name=rule(page,el,s.catalog.name);if(u&&name&&!seen.has(u)){seen.add(u);data.chapters.push({name,url:u});}});}
 if(s.catalog.sortBy==='chapterNumber')data.chapters.sort((a,b)=>chapterNumber(a.name)-chapterNumber(b.name));
 if(!data.chapters.length) throw new Error('未找到目录章节，请检查书源规则');
 return remember(booksCache,key,data,60000);
}
async function bookWithFallback(s,url,title=''){
 try{return await book(s,url);}
 catch(originalError){
  const staleBook=stale(booksCache,s.id+':'+url);if(staleBook)return {...staleBook,stale:true};
  if(!title)return Promise.reject(originalError);
  const query=shortTitle(title),alternatives=sources.filter(other=>other.id!==s.id&&(other.kind||'novel')===(s.kind||'novel')).slice(0,3),failures=[];
  for(const alternative of alternatives){
   try{
    const results=await search(alternative,query),candidate=results.map(item=>({...item,score:Math.max(titleScore(item.name,title),titleScore(item.name,query))})).sort((a,b)=>b.score-a.score)[0];
    if(!candidate||candidate.score<0.65)throw new Error('没有找到匹配书籍');
    const resolved=await book(alternative,candidate.url);return {...resolved,switchedFrom:s.id,switchedFromName:s.name};
   }catch(error){failures.push(alternative.name+'：'+error.message);}
  }
  const error=new Error(originalError.message+'。自动换源失败'+(failures.length?'：'+failures.join('；'):''));error.originalError=originalError;throw error;
 }
}
function discoverField($,el,spec){
 if(typeof spec==='string')return rule($,el,spec);
 const value=rule($,el,spec.selector),part=(spec.split?value.split(spec.split)[spec.index||0]||'':value).trim();return spec.pattern?part.match(new RegExp(spec.pattern))?.[spec.group||0]||'':part;
}
function applyDiscoverFacets(items,facets={}){
 let result=[...items];
 const status=String(facets.status??'0');
 if(status!=='0'){const completed=/完本|完结|已完结|完成|终结/;result=result.filter(item=>status==='2'?completed.test(item.status||''):Boolean(item.status)&&!completed.test(item.status));}
 const displaySort=String(facets.displaySort??'0');
 if(displaySort==='1')result.sort((a,b)=>String(a.name||'').localeCompare(String(b.name||''),'zh-CN'));
 if(displaySort==='2')result.sort((a,b)=>String(a.author||'').localeCompare(String(b.author||''),'zh-CN'));
 return result;
}
async function discover(s,category,page,facets={}){
 const key=JSON.stringify([s.id,category,page,facets]);const hit=cached(discoverCache,key);if(hit)return hit;
  const d=s.discover,pageSize=d.pageSize||10,upstreamSize=d.upstreamPageSize||pageSize;
  const shouldResolveMetadata=Array.isArray(d.resolveMetadataFields)&&d.resolveMetadataFields.length&&d.resolveMetadataFields.some(field=>{
   const selected=facets[field],facet=d.facets?.find(item=>item.id===field),defaultValue=facet?.default??'0';
   return selected!==undefined&&String(selected)!==String(defaultValue);
  });
  const discoverBaseUrl=d.baseUrl||s.baseUrl;
  const requestSource=discoverBaseUrl===s.baseUrl?s:{...s,baseUrl:discoverBaseUrl,imageHosts:[...(s.imageHosts||[]),new URL(discoverBaseUrl).hostname]};
  const routeCategory=category??facets.category??'';
  const statusPattern=facets.status&&d.pagePatternByStatus?.[facets.status];
  const configuredPattern=statusPattern||(routeCategory&&d.pagePatternByCategory?.[routeCategory]||d.pagePattern);
  const routedStatus=statusPattern?(d.statusRouteLabels?.[facets.status]||''):'';
  const pattern=n=>absolute(configuredPattern.replaceAll('{id}',encodeURIComponent(routeCategory)).replaceAll('{page}',String(n)).replace(/\{([^{}]+)\}/g,(_,id)=>encodeURIComponent(facets[id]??'')),requestSource);
 async function upstream(n){
  const cacheKey=JSON.stringify(['upstream',s.id,category,n,facets]);const hit=cached(discoverCache,cacheKey);if(hit)return hit;
  const url=allowed(pattern(n),requestSource);
  let $, fallbackUsed=false;
  try{
   if(d.preferFallback&&d.fallback){
    $=await document(allowed(absolute(d.fallback.url||'/',requestSource),requestSource),requestSource);
    fallbackUsed=true;
   }else $=d.needsBrowser?cheerio.load(d.browserNavigation?await pageHTML(requestSource,url):await searchHTML(requestSource,url,{method:'GET'})):await document(url,requestSource);
  }catch(error){
   if(!d.fallback){const staleBatch=stale(discoverCache,cacheKey);if(staleBatch)return {...staleBatch,stale:true};throw error;}
   try{$=await document(allowed(absolute(d.fallback.url||'/',requestSource),requestSource),requestSource);fallbackUsed=true;}
   catch(fallbackError){const staleBatch=stale(discoverCache,cacheKey);if(staleBatch)return {...staleBatch,stale:true};throw fallbackError;}
  }
  const rules=fallbackUsed&&d.fallback.rules?d.fallback.rules:d.rules;
  const items=[],seen=new Set();
  $(rules.list).each((_,el)=>{const name=rule($,el,rules.name),href=rule($,el,rules.url);if(!name||!href)return;const url=absolute(href,s);if(seen.has(url))return;seen.add(url);const item={name,url,cover:absolute(rule($,el,rules.cover),requestSource)};for(const field of ['imprint','author','status','updated'])if(rules[field])item[field]=discoverField($,el,rules[field]);if(routedStatus)item.status=routedStatus;items.push(item);});
  if(fallbackUsed&&d.fallback.genericNovelLinks){$('a[href^="/novel/"]').each((_,el)=>{const href=$(el).attr('href')||'',match=href.match(/^\/novel\/\d+(?:\.html)?$/);if(!match)return;const context=$(el).closest('.bookbox,.mind-book,.book-info,.itemInfo');const contextual=context.find('.bookname,.book-name,.book-title').first().text().replace(/\s+/g,' ').trim();const raw=$(el).text().replace(/\s+/g,' ').trim();const name=contextual||$(el).attr('title')||$(el).attr('aria-label')||raw||$(el).find('img').attr('alt')||'';if(!name||/^(立即阅读|开始阅读|阅读)$/.test(name))return;const url=absolute(href,s);if(seen.has(url))return;seen.add(url);items.push({name,url,cover:fallbackCoverUrl(s,d.fallback,href,context)});});}
   if(shouldResolveMetadata){let cursor=0;await Promise.all(Array.from({length:Math.min(4,items.length)},async()=>{while(cursor<items.length){const item=items[cursor++];try{const metadata=(await detail(s,item.url)).data;for(const field of d.resolveMetadataFields){if(metadata[field])item[field]=metadata[field];}if(!item.cover&&metadata.cover)item.cover=metadata.cover;}catch{}}}));}
   const rawItems=items.slice(),filteredItems=applyDiscoverFacets(rawItems,facets),hasLinkedNext=$('a[href]').toArray().some(el=>absolute($(el).attr('href'),requestSource)===pattern(n+1));
   // Jina's Markdown conversion omits the site's pagination controls. A full
   // upstream batch still indicates another page, so keep pagination usable.
   const hasNextPage=!fallbackUsed&&rawItems.length>0&&configuredPattern.includes('{page}')&&(hasLinkedNext||rawItems.length>=Math.max(10,Math.floor(upstreamSize*.8)));
   return remember(discoverCache,cacheKey,{items:filteredItems,hasNextPage,fallback:fallbackUsed},60000);
 }
 const offset=(page-1)*pageSize,firstBatch=await upstream(1);
 if(firstBatch.fallback){
  const items=firstBatch.items.slice(offset,offset+pageSize).map(item=>({...item})),hasNextPage=offset+items.length<firstBatch.items.length;
  if(d.resolveCovers){let cursor=0;await Promise.all(Array.from({length:Math.min(4,items.length)},async()=>{while(cursor<items.length){const item=items[cursor++];if(item.cover)continue;try{const metadata=(await detail(s,item.url)).data;item.cover=metadata.cover;item.category=metadata.category;}catch{}}}));}
  return remember(discoverCache,key,{items,hasNextPage,fallback:true},60000);
 }
 if(shouldResolveMetadata){
  const items=firstBatch.items.slice(offset,offset+pageSize).map(item=>({...item}));
  return remember(discoverCache,key,{items,hasNextPage:firstBatch.hasNextPage},60000);
 }
 let upstreamPage=Math.floor(offset/upstreamSize)+1,skip=offset%upstreamSize,hasNextPage=false,fallback=false;const items=[];
 while(items.length<pageSize){
  const batch=await upstream(upstreamPage),take=batch.items.slice(skip,skip+pageSize-items.length);fallback ||= !!batch.fallback;items.push(...take.map(item=>({...item})));
  hasNextPage=skip+take.length<batch.items.length||batch.hasNextPage;
  if(items.length===pageSize||!batch.hasNextPage)break;
  upstreamPage++;skip=0;
 }
 if(d.resolveCovers){
  let cursor=0;
  await Promise.all(Array.from({length:Math.min(4,items.length)},async()=>{while(cursor<items.length){const item=items[cursor++];if(item.cover)continue;try{const metadata=(await detail(s,item.url)).data;item.cover=metadata.cover;item.category=metadata.category;}catch{ /* The client keeps its placeholder when detail metadata is unavailable. */ }}}));
 }
 return remember(discoverCache,key,{items,hasNextPage,fallback},60000);
}
async function chapter(s,url) {
 checkDeadline();
 const $=await document(allowed(url,s),s); const container=$(s.content.container).first();
 if(!container.length) throw new Error(`未找到正文容器：${s.content.container}`);
 if(s.content.unavailable && container.find(s.content.unavailable).length)throw new Error('上游暂不提供本章节：'+container.find(s.content.unavailable).text().trim());
 const title=s.content.title?rule($,$.root(),s.content.title):$('h1').first().text().trim();
 if(s.content.decodeBase64Calls)container.find('script').each((_,el)=>{const html=[...$(el).text().matchAll(/qsbs\.bb\(\s*['"]([A-Za-z0-9+/=]+)['"]\s*\)/g)].map(m=>Buffer.from(m[1],'base64').toString('utf8')).join('');if(html)$(el).replaceWith(html);});
 if(s.content.removeSelectors)container.find(s.content.removeSelectors).remove();
 container.find('script,style,ins,iframe,noscript,form,button').remove(); container.find('br').replaceWith('\n');
 const filters=s.content.removeLinesMatching.map(v=>new RegExp(v,'i'));
 const blocks=chapterBlocks($,container,s,filters),paragraphs=blocks.filter(block=>block.type==='text').map(block=>block.text);
 if(!paragraphs.length) throw new Error('正文容器内没有有效内容');
 if(/沒[有无]可閱讀的章節|没有可阅读的章节|审[核查]未通过|審[核查]未通過|需要足[夠够]的[權权]限/.test(paragraphs.join('')))throw new Error('上游暂不提供本章节：正文为权限或审核提示');
 return {title,paragraphs,blocks,content:paragraphs.join('\n\n')};
}

function normalize(value){return (value||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');}
function shortTitle(value){return value.split(/[～~（(]/)[0].trim();}
function titleScore(a,b){a=normalize(a);b=normalize(b);if(a===b)return 1;if(a&&b&&(a.includes(b)||b.includes(a)))return Math.min(a.length,b.length)/Math.max(a.length,b.length);return 0;}
function chapterPosition(chapters,index,title){
 const clean=v=>normalize(v).replace(/^第[零〇一二三四五六七八九十百千万两\d]+[章话話回节節卷]/,'');
 const wanted=clean(title);let best=-1,score=0;
 if(wanted)chapters.forEach((c,i)=>{const candidate=clean(c.name);const s=titleScore(wanted,candidate);if(s>score){score=s;best=i;}});
 if(score>=0.65)return best;
 return Number.isInteger(index)&&index>=0&&index<chapters.length?index:-1;
}
async function resolveChapter(s,url,params){
 const key=JSON.stringify([s.id,url,params.bookTitle,params.chapterIndex,params.chapterTitle]);
 const hit=cached(chapterCache,key),staleChapter=stale(chapterCache,key);if(hit)return hit;
 const controller=new AbortController(),deadline=Date.now()+28000;const timer=setTimeout(()=>controller.abort(),28000);
 let originalError='请求超时',errors=[];
 const operation=requestContext.run({signal:controller.signal,deadline},async()=>{
  try{return remember(chapterCache,key,{...await chapter(s,url),source:s.id,sourceName:s.name,url});}
  catch(e){originalError=e.message;errors.push({source:s.id,message:e.message});if(staleChapter)return {...staleChapter,stale:true};}
  if(!params.bookTitle){const e=new Error(originalError);e.errors=errors;throw e;}
  const query=shortTitle(params.bookTitle);
  for(const alternative of sources.filter(other=>other.id!==s.id&&(other.kind||'novel')===(s.kind||'novel')).slice(0,3)){
   checkDeadline();
   try{
    const results=await search(alternative,query);checkDeadline();
    const candidates=results.map(b=>({...b,score:Math.max(titleScore(b.name,params.bookTitle),titleScore(b.name,query))})).filter(b=>b.score>=0.65).sort((a,b)=>b.score-a.score).slice(0,3);
    if(!candidates.length)throw new Error('未找到匹配书籍：'+query);
    const failures=[];
    for(const candidate of candidates){
     try{
      checkDeadline();const resolvedBook=await book(alternative,candidate.url);checkDeadline();
      const chapterIndex=chapterPosition(resolvedBook.chapters,params.chapterIndex,params.chapterTitle);
      if(chapterIndex<0)throw new Error('目录中没有对应章节');
      const target=resolvedBook.chapters[chapterIndex];const content=await chapter(alternative,target.url);checkDeadline();
      return remember(chapterCache,key,{...content,title:target.name,source:alternative.id,sourceName:alternative.name,url:target.url,switchedFrom:s.id,resolvedBook,chapterIndex});
     }catch(e){failures.push(candidate.name+'：'+e.message);checkDeadline();}
    }
    throw new Error(failures.join('；'));
   }catch(e){errors.push({source:alternative.id,message:e.message});}
  }
  const e=new Error('所有书源都找不到可读章节：'+originalError);e.originalError=originalError;e.errors=errors;throw e;
 });
 try{return await Promise.race([operation,new Promise((_,reject)=>controller.signal.addEventListener('abort',()=>{const e=new Error('所有书源都找不到可读章节：自动换源超时');e.originalError=originalError;e.errors=[...errors,{source:'fallback',message:'总耗时达到 28 秒上限'}];reject(e);},{once:true}))]);}
 finally{clearTimeout(timer);}
}
function json(res,status,value){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));}
function publicSource({id,name,lang,baseUrl,search,discover,kind,custom}){return {id,name,lang,baseUrl,kind:kind||'novel',custom:!!custom,searchSupported:!search?.unsupported,discoverCategories:discover?.categories||[],discover:{facets:discover?.facets||[]},health:sourceHealthSnapshot()[id]};}
function refreshSources(){sources=[...bundledSources,...customSources];}
async function testSourceConfig(source){
 const errors=validateSource(source);if(errors.length)throw new Error(errors.join('；'));
 await request(absolute('/',source),{direct:!!source.direct,headers:source.headers||{}});
 return {ok:true,message:'书源地址可访问，配置结构有效'};
}
function createServer(){
return http.createServer(async(req,res)=>{
 const requestId=crypto.randomUUID();res.setHeader('X-Request-Id',requestId);
 try {
 const u=new URL(req.url,'http://127.0.0.1'); const q=u.searchParams;
 if(u.pathname==='/api/local/import'){
  if(req.method!=='POST')return json(res,405,{error:'本地导入只支持 POST'});
  const payload=JSON.parse((await readRequestBody(req)).toString('utf8'));return json(res,200,await importLocalBook(payload));
 }
  if(u.pathname==='/api/sources/test'){
   if(req.method!=='POST')return json(res,405,{error:'书源测试只支持 POST'});
   const source=JSON.parse((await readRequestBody(req)).toString('utf8'));return json(res,200,await testSourceConfig(source));
  }
  if(u.pathname==='/api/sources/custom'){
   if(req.method==='GET')return json(res,200,customSources.map(publicSource));
   if(req.method==='POST'){
    const source={...JSON.parse((await readRequestBody(req)).toString('utf8')),custom:true};
    if(!/^custom-[a-z0-9_-]{2,48}$/i.test(String(source.id||'')))return json(res,400,{error:'自定义书源 id 必须以 custom- 开头，只能包含字母、数字、下划线和短横线'});
    const errors=validateSource(source);if(errors.length)return json(res,400,{error:errors.join('；')});
    if(bundledSources.some(item=>item.id===source.id))return json(res,409,{error:'书源 id 与内置书源重复'});
    const existing=customSources.findIndex(item=>item.id===source.id);if(existing>=0)customSources.splice(existing,1);customSources.push(source);writeCustomSources();refreshSources();sourceHealth.delete(source.id);return json(res,200,publicSource(source));
   }
   if(req.method==='DELETE'){
    const id=q.get('id');const before=customSources.length;customSources=customSources.filter(source=>source.id!==id);if(customSources.length===before)return json(res,404,{error:'找不到这个自定义书源'});writeCustomSources();refreshSources();sourceHealth.delete(id);return json(res,200,{ok:true});
   }
   return json(res,405,{error:'书源管理只支持 GET、POST、DELETE'});
  }
 if(u.pathname==='/api/health') return json(res,200,{status:'ok',time:new Date().toISOString(),sources:sourceHealthSnapshot(),cache:cacheSnapshot()});
  if(u.pathname==='/api/sources') return json(res,200,sources.map(publicSource));
 if(u.pathname==='/api/discover'){
  const page=q.get('page')??'1';if(!/^[1-9][0-9]*$/.test(page)||!Number.isSafeInteger(Number(page)))return json(res,400,{error:'page 必须为从 1 开始的整数'});
  if(Number(page)>500)return json(res,400,{error:'page 不能超过 500'});
  const s=sources.find(s=>s.id===q.get('source'));if(!s?.discover)return json(res,400,{error:'该书源不支持发现或书源不存在'});
  const category=q.get('category'),legacy=s.discover.categories?.find(c=>String(c.id)===category),facets={};
  if(category&&!legacy)return json(res,400,{error:'未知分类'});
  if(s.discover.facets?.length){
   for(const facet of s.discover.facets){const value=String(q.get(facet.id)??legacy?.facets?.[facet.id]??facet.default),values=facet.multiple?value.split(facet.separator||'-'):[value];if(!values.every(v=>facet.options.some(option=>String(option.value)===v))||(values.length>1&&values.includes(String(facet.default))))return json(res,400,{error:'未知筛选值：'+facet.id});facets[facet.id]=facet.multiple?facet.options.map(option=>String(option.value)).filter(v=>values.includes(v)).join(facet.separator||'-'):value;}
  }else if(!legacy)return json(res,400,{error:'未知分类'});
  const discoverKey=JSON.stringify([s.id,category,Number(page),facets]);
  return json(res,200,await trackedSource(s,'discover',()=>dedupeOperation('discover:'+discoverKey,()=>discover(s,s.discover.facets?.length?null:category,Number(page),facets))));
 }
 if(u.pathname==='/api/search') {
  const key=q.get('q')?.trim(); if(!key) return json(res,400,{error:'请输入书名'}); if([...key].length>100)return json(res,400,{error:'搜索关键词不能超过 100 个字符'});
  const selected=sources.filter(s=>!q.get('source')||s.id===q.get('source')); if(!selected.length) return json(res,400,{error:'未知书源'});
  const results=[],errors=[];
  await Promise.all(selected.map(async s=>{try{results.push(...await trackedSource(s,'search',()=>dedupeOperation('search:'+s.id+':'+key,()=>search(s,key))));}catch(e){errors.push({source:s.id,message:e.message});}}));
  return json(res,200,{results,errors});
 }
 if(u.pathname==='/api/image') {
  const target=q.get('url'); const s=sources.find(s=>{try{imageAllowed(target,s);return true;}catch{return false;}});
  if(!s) return json(res,400,{error:'只允许代理已配置书源的图片'});
  const url=imageAllowed(target,s),referer=s.baseUrl+'/';
  const needsBrowserForImage=s.needsBrowserForImage??!!s.discover?.needsBrowser;
  const imageUrl=s.imageProxyBaseUrl?s.imageProxyBaseUrl+encodeURIComponent(url):url;
  const result=await trackedSource(s,'image',async()=>{const image=needsBrowserForImage?await browserImage(url,referer):await request(imageUrl,{direct:false,headers:s.imageProxyBaseUrl?{'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'}:{...s.headers,Referer:referer}});if(!isImageBuffer(image.buffer))throw new Error('上游未返回图片');return image;});
  return sendImage(res,result.buffer,result.type);
 }
 if(['/api/book','/api/detail','/api/catalog','/api/chapter','/api/content'].includes(u.pathname)){
  const s=sources.find(s=>s.id===q.get('source'));if(!s)return json(res,400,{error:'需要有效 source'});
  let url=q.get('url');const id=q.get('id');if(!url&&id&&/^[0-9]+$/.test(id))url=absolute((s.detail.url||'/book/{{id}}/').replaceAll('{{id}}',id),s);if(!url)return json(res,400,{error:'需要有效 url 或书籍 id'});
  if(u.pathname==='/api/detail')return json(res,200,(await trackedSource(s,'detail',()=>dedupeOperation('detail:'+s.id+':'+url,()=>detail(s,url)))).data);
  if(['/api/book','/api/catalog'].includes(u.pathname)){const data=await trackedSource(s,u.pathname==='/api/catalog'?'catalog':'book',()=>dedupeOperation('book:'+s.id+':'+url,()=>u.pathname==='/api/catalog'?book(s,url):bookWithFallback(s,url,q.get('bookTitle')||'')));return json(res,200,u.pathname==='/api/catalog'?{source:s.id,url:data.url,chapters:data.chapters}:data);}
  const index=q.get('chapterIndex');if(index!==null&&!/^[0-9]+$/.test(index))return json(res,400,{error:'chapterIndex 必须为非负整数'});
  const contentParams={bookTitle:q.get('bookTitle'),chapterTitle:q.get('chapterTitle')||'',chapterIndex:index===null?undefined:Number(index)};
  return json(res,200,await trackedSource(s,'content',()=>dedupeOperation('content:'+JSON.stringify([s.id,url,contentParams]),()=>resolveChapter(s,url,contentParams))));
 }
 const files={'/':'index.html','/app.js':'app.js','/style.css':'style.css','/brand-mark.png':'brand-mark.png'};const file=files[u.pathname];
 if(!file)return json(res,404,{error:'未找到页面'});
 const contentType=file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':file.endsWith('.png')?'image/png':'text/html; charset=utf-8';
 res.writeHead(200,{'Content-Type':contentType,'Cache-Control':'no-cache'}); fs.createReadStream(path.join(__dirname,'public',file)).pipe(res);
 }catch(e){console.error(`[${requestId}] ${req.method} ${req.url}`,e);json(res,502,{error:e.message||'服务端请求失败',requestId,...(e.originalError?{originalError:e.originalError}:{}),...(e.errors?{errors:e.errors}:{})});}
});
}
function startServer(port=3000){
 return new Promise((resolve,reject)=>{
  const server=createServer();server.once('error',reject);
  server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);console.log(`小说阅读器 http://127.0.0.1:${server.address().port}`);resolve(server);});
 });
}
async function stopServer(server){
 await closeBrowser();
 if(!server?.listening)return;
 await new Promise(resolve=>{server.close(resolve);server.closeAllConnections?.();});
}
module.exports={startServer,stopServer};
if(require.main===module)startServer(Number(process.env.PORT)||3000).catch(error=>{console.error(error);process.exitCode=1;});
