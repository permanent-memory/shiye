 'use strict';
const view=document.querySelector('#view'), status=document.querySelector('#status');
function setPageTitle(title=''){document.title=title?`${title} · 拾页`:'拾页 · 小说阅读器';}
let currentBook=null, currentIndex=-1, busy=false, sources=[];
let lastSearchResults=[], bookReturnContext=null;
const backButton=document.querySelector('#back-button');
function setBackVisible(visible){if(backButton)backButton.hidden=!visible;document.body.classList.toggle('has-back',visible);}
let suppressHistory=false;
function commitRoute(route,replace=false){
 const current=history.state?.shiye;if(current&&JSON.stringify(current)===JSON.stringify(route))return;
 const state={shiye:route};
 if(suppressHistory||replace||!current)history.replaceState(state,'',location.href);else history.pushState(state,'',location.href);
}
function currentDiscoverRoute(){return {view:'discover',mode:readerMode,source:discoverState.source,category:discoverState.category,page:discoverState.page,facets:{...discoverState.facets}};}
async function restoreRoute(route){
 if(!route){await showDiscover();return;}
 suppressHistory=true;
 try{
  if(route.mode&&route.mode!==readerMode){readerMode=route.mode;save('readerMode',readerMode);syncReaderMode();}
  await sourcesReady;await localLibraryReady;
  if(route.view==='discover'){
   const source=modeSources().find(s=>s.id===route.source)||modeSources().find(s=>s.discoverCategories?.length||s.discover?.facets?.length);
   if(source)restoreDiscoverSource(source,{category:route.category,...(route.facets||{})});
   await showDiscover(route.category,route.page);
  }else if(route.view==='shelf'){setMode('shelf');showShelf();
  }else if(route.view==='import'){showImport();
  }else if(route.view==='settings'){showSettings();
  }else if(route.view==='search'){
   document.querySelector('#query').value=route.query||'';lastSearchResults=Array.isArray(route.results)?route.results:[];setMode('search');showBooks(lastSearchResults);
  }else if(route.view==='book'||route.view==='reader'){
   currentBook=route.source==='local'?localBookForEntry({url:route.url}):await loadRemoteBook({source:route.source,url:route.url,bookName:route.bookName||''});if(!currentBook)throw new Error('本地书籍不存在');currentIndex=-1;renderBook();
   if(route.view==='reader')await read(Number(route.chapterIndex)||0,Number(route.scrollRatio)||0);
  }else await showDiscover();
 }catch(e){error(e);}finally{suppressHistory=false;}
}
window.addEventListener('popstate',event=>{restoreRoute(event.state?.shiye).catch(error);});
function restoreBookList(){
 const context=bookReturnContext;
 bookReturnContext=null;currentBook=null;currentIndex=-1;
 if(!context){showDiscover();return;}
 if(context.type==='search'){setMode('search');showBooks(context.results||[]);status.textContent='找到 '+(context.results||[]).length+' 本'+(readerMode==='novel'?'网文':'轻小说');return;}
 if(context.type==='discover'){showDiscover(context.category,context.page);return;}
 if(context.type==='shelf'){setMode('shelf');showShelf();return;}
 showDiscover();
}
if(backButton)backButton.onclick=()=>{
 if(document.body.classList.contains('is-reading')){returnToBookDetails();return;}
 if(activeView==='book'&&history.state?.shiye?.view==='book'&&history.length>1){history.back();return;}
 if(activeView==='book'){restoreBookList();return;}
 if(history.state?.shiye&&history.length>1)history.back();else restoreBookList();
};
function stored(key,fallback){try{return JSON.parse(localStorage.getItem(key))||fallback;}catch{return fallback;}}
let shelf=stored('shelf',[]);if(!Array.isArray(shelf))shelf=[];shelf=shelf.filter(b=>b&&typeof b.name==='string'&&typeof b.url==='string'&&typeof b.source==='string').map((b,i)=>({...b,addedAt:Number.isFinite(b.addedAt)?b.addedAt:Date.now()+i})); document.body.dataset.theme=stored('theme','light');
let bookmarks=stored('bookmarks',[]);if(!Array.isArray(bookmarks))bookmarks=[];
function bookmarkId(){return crypto?.randomUUID?.()||`bookmark-${Date.now()}-${Math.random().toString(36).slice(2)}`;}
function sanitizeBookmark(item){if(!item||typeof item!=='object'||typeof item.source!=='string'||typeof item.url!=='string'||typeof item.bookName!=='string'||!Number.isInteger(item.chapterIndex)||item.chapterIndex<0)return null;return {id:typeof item.id==='string'&&item.id?item.id:bookmarkId(),source:item.source,url:item.url,bookName:item.bookName,sourceName:typeof item.sourceName==='string'?item.sourceName:item.source,chapterIndex:item.chapterIndex,chapterName:typeof item.chapterName==='string'?item.chapterName:'',scrollRatio:Number.isFinite(item.scrollRatio)?Math.min(1,Math.max(0,item.scrollRatio)):0,excerpt:typeof item.excerpt==='string'?item.excerpt.slice(0,180):'',createdAt:Number.isFinite(item.createdAt)?item.createdAt:Date.now()};}
bookmarks=bookmarks.map(sanitizeBookmark).filter(Boolean);function saveBookmarks(){save('bookmarks',bookmarks);}
const LOCAL_DB_NAME='shiye.local.library',LOCAL_DB_VERSION=2;let localBooks=[];
function openLocalDb(){return new Promise((resolve,reject)=>{if(!window.indexedDB)return resolve(null);const request=indexedDB.open(LOCAL_DB_NAME,LOCAL_DB_VERSION);request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains('books'))request.result.createObjectStore('books',{keyPath:'id'});if(!request.result.objectStoreNames.contains('remoteBooks'))request.result.createObjectStore('remoteBooks',{keyPath:'key'});};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error||new Error('无法打开本地书库'));});}
async function loadLocalBooks(){try{const db=await openLocalDb();if(!db)return [];return await new Promise((resolve,reject)=>{const request=db.transaction('books','readonly').objectStore('books').getAll();request.onsuccess=()=>resolve(Array.isArray(request.result)?request.result:[]);request.onerror=()=>reject(request.error||new Error('无法读取本地书库'));});}catch(error){console.warn('local library unavailable',error);return [];}}
async function saveLocalBook(book){const db=await openLocalDb();if(!db)throw new Error('当前环境不支持本地书库');return new Promise((resolve,reject)=>{const request=db.transaction('books','readwrite').objectStore('books').put(book);request.onsuccess=()=>resolve(book);request.onerror=()=>reject(request.error||new Error('无法保存本地书籍'));});}
async function deleteLocalBook(id){const db=await openLocalDb();if(!db)return;return new Promise((resolve,reject)=>{const request=db.transaction('books','readwrite').objectStore('books').delete(id);request.onsuccess=()=>resolve();request.onerror=()=>reject(request.error||new Error('无法删除本地书籍'));});}
const localLibraryReady=loadLocalBooks().then(items=>{localBooks=items.filter(book=>book&&book.source==='local'&&Array.isArray(book.chapters));return localBooks;});
function remoteCacheKey(book){return `${book?.source||''}\n${book?.url||''}`;}
async function getRemoteCache(book){const db=await openLocalDb();if(!db)return null;return new Promise((resolve,reject)=>{const request=db.transaction('remoteBooks','readonly').objectStore('remoteBooks').get(remoteCacheKey(book));request.onsuccess=()=>resolve(request.result||null);request.onerror=()=>reject(request.error||new Error('无法读取离线缓存'));});}
async function listRemoteCaches(){const db=await openLocalDb();if(!db)return [];return new Promise((resolve,reject)=>{const request=db.transaction('remoteBooks','readonly').objectStore('remoteBooks').getAll();request.onsuccess=()=>resolve(Array.isArray(request.result)?request.result:[]);request.onerror=()=>reject(request.error||new Error('无法读取离线缓存'));});}
async function saveRemoteCache(record){const db=await openLocalDb();if(!db)throw new Error('当前环境不支持离线缓存');return new Promise((resolve,reject)=>{const request=db.transaction('remoteBooks','readwrite').objectStore('remoteBooks').put(record);request.onsuccess=()=>resolve(record);request.onerror=()=>reject(request.error||new Error('无法保存离线缓存'));});}
async function deleteRemoteCache(book){const db=await openLocalDb();if(!db)return;return new Promise((resolve,reject)=>{const request=db.transaction('remoteBooks','readwrite').objectStore('remoteBooks').delete(remoteCacheKey(book));request.onsuccess=()=>resolve();request.onerror=()=>reject(request.error||new Error('无法删除离线缓存'));});}
async function clearRemoteCaches(){const db=await openLocalDb();if(!db)return;return new Promise((resolve,reject)=>{const request=db.transaction('remoteBooks','readwrite').objectStore('remoteBooks').clear();request.onsuccess=()=>resolve();request.onerror=()=>reject(request.error||new Error('无法清理离线缓存'));});}
async function cacheRemoteBook(book,onProgress=()=>{}){
 if(!book||book.source==='local')throw new Error('本地书籍不需要缓存');
 const cached=await getRemoteCache(book),fullBook=cached?.book||await api('book',{source:book.source,url:book.url});
 const record={key:remoteCacheKey(book),book:fullBook,chapters:Array.isArray(cached?.chapters)?cached.chapters:[],complete:false,contentVersion:2,cachedAt:Date.now(),lastError:'',failedIndex:-1};
 await saveRemoteCache(record);onProgress(record.chapters.filter(Boolean).length,fullBook.chapters.length);
 for(let index=0;index<fullBook.chapters.length;index++){
  if(record.chapters[index]?.pdfData||Array.isArray(record.chapters[index]?.blocks)){onProgress(index+1,fullBook.chapters.length);continue;}
  const chapter=fullBook.chapters[index];record.failedIndex=index;
  try{
   const data=await api('chapter',{source:fullBook.source,url:chapter.url,bookTitle:fullBook.name,chapterIndex:index,chapterTitle:chapter.name});
   record.chapters[index]={...chapter,...data,cachedAt:Date.now()};record.lastError='';record.failedIndex=-1;record.cachedAt=Date.now();await saveRemoteCache(record);onProgress(index+1,fullBook.chapters.length);
  }catch(error){record.lastError=error?.message||'正文请求失败';record.cachedAt=Date.now();await saveRemoteCache(record);throw error;}
 }
 record.complete=true;record.cachedAt=Date.now();await saveRemoteCache(record);return record;
}
async function remoteBookForEntry(entry){
 const cached=await getRemoteCache(entry);if(!cached?.book||!cached.complete||navigator.onLine!==false)return null;
 return {...cached.book,offlineCached:true,offlineCacheComplete:true,offlineCacheCount:cached.chapters?.filter(Boolean).length||0};
}
async function loadRemoteBook(entry){
 const cached=await getRemoteCache(entry);
 if(cached?.complete&&navigator.onLine===false)return {...cached.book,offlineCached:true,offlineCacheComplete:true,offlineCacheCount:cached.chapters?.filter(Boolean).length||0};
 try{return await api('book',{source:entry.source,url:entry.url,bookTitle:entry.bookName||entry.name||''});}
 catch(error){
  if(cached?.book){return {...cached.book,offlineCached:true,offlineCacheComplete:!!cached.complete,offlineCacheCount:cached.chapters?.filter(Boolean).length||0,offlineCacheError:error?.message||'网络不可用'};}
  throw error;
 }
}
function save(key,value){try{localStorage.setItem(key,JSON.stringify(value));}catch{status.textContent='浏览器存储不可用，无法保存书架';}}
let sourceHealth=stored('shiye.source.health',{});if(!sourceHealth||typeof sourceHealth!=='object'||Array.isArray(sourceHealth))sourceHealth={};
function markSourceHealth(source,ok,message=''){
 if(!source)return;
 sourceHealth[source]={ok,message:message||'',updatedAt:Date.now()};save('shiye.source.health',sourceHealth);
}
function sourceHealthLabel(source){const h=sourceHealth[source.id];if(!h)return '';return h.ok?' · 正常':' · 暂不可用';}
function sourceHealthTitle(source){const h=sourceHealth[source.id];if(!h)return '尚未检测';return h.ok?'最近一次请求成功':`最近失败：${h.message||'未知错误'}`;}
function node(tag,text,cls){const el=document.createElement(tag);if(text)el.textContent=text;if(cls)el.className=cls;return el;}
function button(text,fn){const el=node('button',text);el.onclick=fn;return el;}

/* The source project keeps the optical layer separate from its content.  The
   vanilla client follows the same rule by adding a decorative glass layer to
   functional surfaces while keeping text and cover pixels in their own layer. */
const LIQUID_SURFACE_SELECTOR='.site-header,.search-dock form,.app-dock,.discover-heading,.discover-filters,.shelf-heading,.continue-section,.detail,.toolbar,.reader-settings,.command-palette,.import-panel,.settings-page-heading,.settings-section,.source-catalog-row,.custom-source-row,.bookmark-panel,.chapter-section,.image-viewer-toolbar';
const LIQUID_CONTROL_SELECTOR='.mode-switch button,.site-header nav button,.search-dock button,.source-select,.category-chip,.facet-option,.facet-expand,.discover-pagination button,.shelf-backup-actions button,.shelf-actions button,.detail-actions button,.chapter-search,.chapters button,.toolbar>button,.theme-controls button,.nav button,.command-palette-item,.reader-settings button,.settings-action-row button,.settings-source-actions button,.import-select-button,.bookmark-actions button,.error-banner button,.reset-discover,.empty-state button,.app-dock button,.image-viewer-toolbar button';
function markLiquidSurfaces(root=document){
 const scope=root&&root.querySelectorAll?root:document;
 const surfaces=[];if(scope.matches?.(LIQUID_SURFACE_SELECTOR))surfaces.push(scope);surfaces.push(...scope.querySelectorAll(LIQUID_SURFACE_SELECTOR));surfaces.forEach(element=>element.classList.add('liquid-glass'));
 const controls=[];if(scope.matches?.(LIQUID_CONTROL_SELECTOR))controls.push(scope);controls.push(...scope.querySelectorAll(LIQUID_CONTROL_SELECTOR));controls.forEach(element=>element.classList.add('liquid-glass-control'));
}
let liquidPointerFrame=0,liquidPointerEvent=null;
function updateLiquidPointer(element,event){
 if(!element)return;
 const rect=element.getBoundingClientRect();
 if(rect.width<1||rect.height<1)return;
 const x=Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width));
 const y=Math.max(0,Math.min(1,(event.clientY-rect.top)/rect.height));
 element.style.setProperty('--pointer-x',`${(x*100).toFixed(2)}%`);
 element.style.setProperty('--pointer-y',`${(y*100).toFixed(2)}%`);
 element.style.setProperty('--pointer-angle',`${(Math.atan2(y-.5,x-.5)*180/Math.PI+90).toFixed(2)}deg`);
}
document.addEventListener('pointermove',event=>{
 if(event.pointerType==='touch'||window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
 liquidPointerEvent=event;if(liquidPointerFrame)return;
 liquidPointerFrame=requestAnimationFrame(()=>{liquidPointerFrame=0;const target=liquidPointerEvent?.target;const element=target instanceof Element?target:null;updateLiquidPointer(element?.closest('.liquid-glass-control'),liquidPointerEvent);updateLiquidPointer(element?.closest('.liquid-glass'),liquidPointerEvent);});
},{passive:true});
markLiquidSurfaces();
new MutationObserver(records=>{for(const record of records)for(const added of record.addedNodes)if(added.nodeType===1)markLiquidSurfaces(added);}).observe(document.body,{subtree:true,childList:true});
const READER_SETTINGS_KEY='shiye.reader.settings';
const READER_DEFAULTS=Object.freeze({preset:'light',colorMode:'preset',backgroundColor:'#f6f4ed',textColor:'#23352c',fontFamily:'serif',fontSize:18,lineHeight:1.95,paragraphSpacing:'normal',width:'medium',indent:true,align:'justify',turnAnimation:'slide',texture:'paper',keyboard:true,clickTurn:false,autoNext:false});
const READER_PALETTES={light:{label:'浅色',background:'#f6f4ed',text:'#23352c'},eye:{label:'护眼绿',background:'#dfe8d6',text:'#243729'},parchment:{label:'羊皮纸',background:'#f1e2be',text:'#3d3025'},dark:{label:'深灰',background:'#242424',text:'#e7e7e7'},oled:{label:'纯黑',background:'#000000',text:'#e6e6e6'}};
const READER_FONTS={serif:'"Source Han Serif SC","Noto Serif SC",SimSun,serif',sans:'"Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif',kai:'KaiTi,STKaiti,serif',system:'system-ui,sans-serif'};
function validateReaderSettings(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))raw={};
 const result={...READER_DEFAULTS},choices={preset:Object.keys(READER_PALETTES),colorMode:['preset','custom'],fontFamily:Object.keys(READER_FONTS),paragraphSpacing:['compact','normal','relaxed'],width:['narrow','medium','wide'],align:['justify','left'],turnAnimation:['none','fade','slide'],texture:['paper','clean','linen']};
 for(const [key,options] of Object.entries(choices))if(options.includes(raw[key]))result[key]=raw[key];
 for(const key of ['backgroundColor','textColor'])if(typeof raw[key]==='string'&&/^#[0-9a-f]{6}$/i.test(raw[key]))result[key]=raw[key].toLowerCase();
 if(typeof raw.fontSize==='number'&&Number.isInteger(raw.fontSize)&&raw.fontSize>=14&&raw.fontSize<=26)result.fontSize=raw.fontSize;
 if(typeof raw.lineHeight==='number'&&Number.isFinite(raw.lineHeight)&&raw.lineHeight>=1.5&&raw.lineHeight<=2.4)result.lineHeight=raw.lineHeight;
 for(const key of ['indent','keyboard','clickTurn','autoNext'])if(typeof raw[key]==='boolean')result[key]=raw[key];
 return result;
}
let readerSettings=validateReaderSettings(stored(READER_SETTINGS_KEY,{})),readerSettingsDialog;
let readerSiteTheme=document.body.dataset.theme;
let readerClickTimer,readerPointer,readerAutoFrame=0,readerAutoArmed=false,readerAutoLock=false,readerLastY=window.scrollY,readerAutoSuppressUntil=0;
function resetReaderGestures(){clearTimeout(readerClickTimer);readerPointer=null;readerAutoArmed=false;readerLastY=window.scrollY;readerAutoSuppressUntil=Date.now()+300;}
function applyReaderSettings(){
 const s=readerSettings,palette=READER_PALETTES[s.preset],style=document.body.style;
 const values={'--reader-bg':s.colorMode==='custom'?s.backgroundColor:palette.background,'--reader-ink':s.colorMode==='custom'?s.textColor:palette.text,'--reader-font':READER_FONTS[s.fontFamily],'--reader-size':s.fontSize+'px','--reader-line':String(s.lineHeight),'--reader-gap':({compact:'.6em',normal:'1.15em',relaxed:'1.75em'})[s.paragraphSpacing],'--reader-width':({narrow:'32em',medium:'42em',wide:'52em'})[s.width],'--reader-indent':s.indent?'2em':'0','--reader-align':s.align,'--reader-texture':`var(--reader-texture-${s.texture})`};
 for(const [key,value] of Object.entries(values))style.setProperty(key,value);
 document.body.dataset.readerAnimation=s.turnAnimation;document.body.dataset.readerTexture=s.texture;
 if(document.body.classList.contains('is-reading'))document.body.dataset.theme=s.preset;else{readerSiteTheme=s.preset;document.body.dataset.theme=s.preset;}
 resetReaderGestures();syncReaderSettingsPanel();
}
function updateReaderSettings(changes){
 const themeChanged=Object.prototype.hasOwnProperty.call(changes,'preset')&&changes.preset!==readerSettings.preset;
 readerSettings=validateReaderSettings({...readerSettings,...changes});save(READER_SETTINGS_KEY,readerSettings);
 if(themeChanged){document.body.classList.add('theme-transition');setTimeout(()=>document.body.classList.remove('theme-transition'),360);}
 applyReaderSettings();
}
let readerToolbarTimer;
function hideReaderToolbar(){if(document.activeElement?.closest?.('.toolbar')){readerToolbarTimer=setTimeout(hideReaderToolbar,500);return;}document.body.classList.remove('reader-toolbar-visible');}
function revealReaderToolbar(){if(!document.body.classList.contains('is-reading'))return;clearTimeout(readerToolbarTimer);document.body.classList.add('reader-toolbar-visible');readerToolbarTimer=setTimeout(hideReaderToolbar,1400);}
function closeReaderDialogs(){document.querySelectorAll('dialog[open]').forEach(dialog=>{try{dialog.close();}catch{dialog.removeAttribute('open');}});}
function stopReaderPresentation(){resetReaderGestures();clearTimeout(readerToolbarTimer);cancelAnimationFrame(readerAutoFrame);readerAutoFrame=0;readerAutoLock=false;closeReaderDialogs();document.body.classList.remove('is-reading','reader-toolbar-visible');document.body.dataset.theme=readerSiteTheme;}
function syncReaderSettingsPanel(){
 if(!readerSettingsDialog)return;
 readerSettingsDialog.querySelectorAll('[data-reader-setting]').forEach(input=>{const value=readerSettings[input.dataset.readerSetting];if(input.type==='checkbox')input.checked=value;else input.value=String(value);});
 readerSettingsDialog.querySelectorAll('[data-reader-output]').forEach(output=>{const key=output.dataset.readerOutput;output.textContent=readerSettings[key]+(key==='fontSize'?'px':'');});
 readerSettingsDialog.querySelectorAll('[data-reader-preset]').forEach(control=>control.setAttribute('aria-pressed',String(readerSettings.colorMode==='preset'&&control.dataset.readerPreset===readerSettings.preset)));
 readerSettingsDialog.querySelector('[data-reader-custom]').setAttribute('aria-pressed',String(readerSettings.colorMode==='custom'));
}
function openReaderSettings(){
 if(!readerSettingsDialog){
  const dialog=node('dialog','','reader-settings');dialog.id='reader-settings';dialog.setAttribute('aria-labelledby','reader-settings-title');
  const header=node('header','','reader-settings-header'),title=node('h2','阅读设置');title.id='reader-settings-title';const close=button('关闭',()=>dialog.close());close.setAttribute('aria-label','关闭阅读设置');header.append(title,close);dialog.append(header);
  function group(name){const fieldset=node('fieldset'),legend=node('legend',name);fieldset.append(legend);dialog.append(fieldset);return fieldset;}
  function field(parent,label,key,type,options){
   const row=node('label','','reader-setting-row'),input=node(type==='select'?'select':'input');input.dataset.readerSetting=key;input.setAttribute('aria-label',label);
   if(type==='select')for(const [value,text] of options){const option=node('option',text);option.value=value;input.append(option);}
   else input.type=type;
   row.append(node('span',label),input);parent.append(row);
   const change=()=>updateReaderSettings({[key]:type==='checkbox'?input.checked:type==='range'?Number(input.value):input.value,...(type==='color'?{colorMode:'custom'}:{})});
   input.addEventListener(type==='range'||type==='color'?'input':'change',change);return {row,input};
  }
  const appearance=group('外观'),presets=node('div','','reader-presets');presets.setAttribute('role','group');presets.setAttribute('aria-label','配色预设');
  for(const [id,palette] of Object.entries(READER_PALETTES)){const control=button(palette.label,()=>updateReaderSettings({preset:id,colorMode:'preset'}));control.dataset.readerPreset=id;presets.append(control);}appearance.append(presets);
  const custom=button('自定义颜色',()=>updateReaderSettings({colorMode:'custom'}));custom.dataset.readerCustom='';custom.className='reader-custom-mode';appearance.append(custom);
  field(appearance,'背景色','backgroundColor','color');field(appearance,'文字色','textColor','color');
  const typography=group('排版');field(typography,'字体','fontFamily','select',[['serif','宋体 / 衬线'],['sans','黑体'],['kai','楷体'],['system','系统默认']]);
  for(const [label,key,min,max,step] of [['字号','fontSize',14,26,1],['行高','lineHeight',1.5,2.4,.05]]){const {row,input}=field(typography,label,key,'range');row.classList.add('reader-setting-range');Object.assign(input,{min:String(min),max:String(max),step:String(step)});const output=node('output');output.dataset.readerOutput=key;row.append(output);}
  field(typography,'段间距','paragraphSpacing','select',[['compact','紧凑'],['normal','标准'],['relaxed','宽松']]);field(typography,'正文宽度','width','select',[['narrow','窄（32em）'],['medium','中（42em）'],['wide','宽（52em）']]);field(typography,'页面质感','texture','select',[['paper','纸张'],['clean','纯净'],['linen','亚麻']]);field(typography,'章节过渡','turnAnimation','select',[['none','无动画'],['fade','淡入'],['slide','滑入']]);
  field(typography,'首行缩进','indent','checkbox');field(typography,'文字对齐','align','select',[['justify','两端对齐'],['left','左对齐']]);
  const navigation=group('翻页');field(navigation,'键盘翻页','keyboard','checkbox');field(navigation,'点击翻页','clickTurn','checkbox');navigation.append(node('p','正文左侧三分之一为上一章，右侧三分之一为下一章；中间不翻页，选中文字或拖动时不翻页。','reader-setting-help'));field(navigation,'章末自动续章','autoNext','checkbox');navigation.append(node('p','向下滚动至章末时加载下一章，最后一章停止。','reader-setting-help'));
  const footer=node('div','','reader-settings-footer'),reset=button('恢复默认',()=>{readerSettings={...READER_DEFAULTS};save(READER_SETTINGS_KEY,readerSettings);applyReaderSettings();});footer.append(reset);dialog.append(footer);
  let backdropDown=false;const outside=event=>{const rect=dialog.getBoundingClientRect();return event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom;};
  dialog.addEventListener('pointerdown',event=>{backdropDown=event.target===dialog&&outside(event);});dialog.addEventListener('click',event=>{if(backdropDown&&event.target===dialog&&outside(event))dialog.close();backdropDown=false;});dialog.addEventListener('close',resetReaderGestures);
  document.body.append(dialog);readerSettingsDialog=dialog;
 }
 resetReaderGestures();syncReaderSettingsPanel();readerSettingsDialog.showModal();
}
function readingGestureAllowed(){return document.body.classList.contains('is-reading')&&currentIndex>=0&&!busy&&!readerSettingsDialog?.open&&!document.querySelector('#chapter-drawer[open]');}
view.addEventListener('pointerdown',event=>{if(event.target.closest('.reader')){clearTimeout(readerClickTimer);readerPointer={x:event.clientX,y:event.clientY,moved:false};}});
document.addEventListener('pointermove',event=>{if(readerPointer&&(Math.abs(event.clientX-readerPointer.x)>8||Math.abs(event.clientY-readerPointer.y)>8))readerPointer.moved=true;},{passive:true});
view.addEventListener('click',event=>{
 const article=event.target.closest('.reader');clearTimeout(readerClickTimer);
 if(!article||!readerSettings.clickTurn||!readingGestureAllowed()||event.button!==0||event.detail>1||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||readerPointer?.moved||!window.getSelection()?.isCollapsed||event.target.closest('a,button,input,select,textarea,[contenteditable]'))return;
 const rect=article.getBoundingClientRect(),portion=(event.clientX-rect.left)/rect.width,next=portion<1/3?currentIndex-1:portion>2/3?currentIndex+1:currentIndex,version=viewVersion;
 if(next===currentIndex)return;
 readerClickTimer=setTimeout(()=>{if(article.isConnected&&version===viewVersion&&readingGestureAllowed()&&window.getSelection()?.isCollapsed)read(next);},220);
});
function checkReaderAutoNext(){
 readerAutoFrame=0;
 if(!readerSettings.autoNext||!readingGestureAllowed()||readerAutoLock||!readerAutoArmed||Date.now()<readerAutoSuppressUntil||currentIndex>=currentBook.chapters.length-1)return;
 const article=view.querySelector('.reader');if(!article||article.getBoundingClientRect().bottom>window.innerHeight+1)return;
 readerAutoArmed=false;readerAutoLock=true;Promise.resolve(read(currentIndex+1)).finally(()=>{readerAutoLock=false;});
}
function queueReaderAutoNext(event){
 const down=event.type==='wheel'?event.deltaY>0:window.scrollY>readerLastY+1;readerLastY=window.scrollY;
 if(!readerSettings.autoNext||!readingGestureAllowed()||Date.now()<readerAutoSuppressUntil)return;
 if(down)readerAutoArmed=true;if(!readerAutoFrame)readerAutoFrame=requestAnimationFrame(checkReaderAutoNext);
}
window.addEventListener('scroll',queueReaderAutoNext,{passive:true});window.addEventListener('wheel',queueReaderAutoNext,{passive:true});
async function api(route,params={},options={}){const r=await fetch('/api/'+route+'?'+new URLSearchParams(params),options);const data=await r.json();if(!r.ok)throw new Error(data.error);return data;}
let errorRetryAction=null;
function dismissError(){document.querySelector('#error-banner').hidden=true;document.body.classList.remove('has-feedback');errorRetryAction=null;const retry=document.querySelector('#error-retry');if(retry)retry.hidden=true;}
function showError(message,retryAction){document.querySelector('#error-message').textContent=message;document.querySelector('#error-banner').hidden=false;document.body.classList.add('has-feedback');errorRetryAction=typeof retryAction==='function'?retryAction:null;const retry=document.querySelector('#error-retry');if(retry){retry.hidden=!errorRetryAction;retry.onclick=()=>{const action=errorRetryAction;dismissError();action?.();};}}
function error(e,retryAction){status.textContent='加载失败 · '+(e?.message||'请重试或切换书源');showError(e?.message||'请求失败，请重试或切换书源。',retryAction);}
function emptyState(title,description,label,action){const section=node('section','','empty-state');section.append(node('h2',title),node('p',description));if(label&&action)section.append(button(label,action));return section;}
function showLoading(kind='search'){
 resetCovers();view.replaceChildren();view.setAttribute('aria-busy','true');const grid=node('div','',kind==='discover'?'discover-grid loading-grid':'grid loading-grid');grid.setAttribute('aria-busy','true');grid.setAttribute('aria-label','正在加载书单');
 for(let i=0;i<8;i++){const card=node('div','',kind==='discover'?'discover-card skeleton-card':'card skeleton-card');card.setAttribute('aria-hidden','true');const copy=node('div','','skeleton-copy');copy.append(node('div','','skeleton-line'),node('div','','skeleton-line short'));card.append(node('div','','skeleton-cover'),copy);grid.append(card);}view.append(grid);return grid;
}
let coverWarningShown=false;
function coverFailed(slot,notify=false){if(!slot.isConnected)return;slot.classList.remove('is-loading');slot.classList.add('is-failed');if(notify&&!coverWarningShown){coverWarningShown=true;showError('部分封面暂时无法加载，已显示文字占位。');}}

let progressTimer=null,activeReading=null;
function getProgress(book){
 const p=book?.progress;
 if(!p||!Number.isInteger(p.chapterIndex)||!Number.isInteger(p.totalChapters)||p.totalChapters<=0||p.chapterIndex<0||p.chapterIndex>=p.totalChapters||typeof p.chapterName!=='string'||!p.chapterName.trim()||!Number.isFinite(p.scrollRatio)||p.scrollRatio<0||p.scrollRatio>1||!Number.isFinite(p.updatedAt)||p.updatedAt<0)return null;
 return p;
}
function sameBook(a,b){return a?.source===b?.source&&a?.url===b?.url;}
function bookMetadata(book){return {name:book.name,author:book.author||'',url:book.url,source:book.source,sourceName:book.sourceName||book.source,cover:book.cover||''};}
function localBookForEntry(entry){return localBooks.find(book=>book.id===entry?.id||book.url===entry?.url)||null;}
function playCoverTransition(origin){const source=origin?.querySelector?.('.book-cover');if(!source)return;const rect=source.getBoundingClientRect(),clone=source.cloneNode(true);clone.className='book-transition-cover';Object.assign(clone.style,{left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'});document.body.append(clone);requestAnimationFrame(()=>clone.classList.add('is-flying'));setTimeout(()=>clone.remove(),460);}
function localShelfEntries(){return localBooks.map(book=>({...bookMetadata(book),id:book.id,localFormat:book.localFormat,progress:shelf.find(entry=>sameBook(entry,book))?.progress}));}
function ensureShelfEntry(book){if(shelf.some(entry=>sameBook(entry,book)))return; shelf.push({...bookMetadata(book),id:book.id,addedAt:Date.now()});save('shelf',shelf);}
function bytesToBase64(buffer){const bytes=new Uint8Array(buffer);let binary='';const chunk=0x8000;for(let i=0;i<bytes.length;i+=chunk)binary+=String.fromCharCode(...bytes.subarray(i,i+chunk));return btoa(binary);}
async function importLocalFiles(fileList){
 const files=[...fileList||[]];if(!files.length)return;
 if(files.some(file=>file.size>60*1024*1024))throw new Error('单本本地书籍不能超过 60 MB');
 let imported=0;status.textContent='正在导入本地书籍…';
 for(const file of files){const payload={name:file.name,data:bytesToBase64(await file.arrayBuffer())};const book=await api('local/import',{}, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});await saveLocalBook(book);const old=localBooks.findIndex(item=>item.id===book.id);if(old>=0)localBooks[old]=book;else localBooks.push(book);ensureShelfEntry(book);imported++;}
 showShelf();status.textContent=`已导入 ${imported} 本本地书籍`;
}
function importLocalFilesDialog(){const input=document.createElement('input');input.type='file';input.multiple=true;input.accept='.txt,.md,.markdown,.html,.htm,.epub,.pdf';input.onchange=()=>importLocalFiles(input.files).catch(error);input.click();}
function showImport(){
 leaveReading();resetCovers();setMode('import');view.removeAttribute('aria-busy');view.replaceChildren();commitRoute({view:'import',mode:readerMode});setPageTitle('导入书籍');
 const page=node('section','','import-page'),heading=node('div','','settings-page-heading');heading.append(node('h1','导入书籍'),node('p','把本地小说加入拾页书库，导入完成后会出现在书架中'));page.append(heading);
 const panel=node('section','','import-panel'),title=node('h2','选择要导入的文件'),help=node('p','支持 TXT、Markdown、HTML、EPUB 和 PDF。可以一次选择多本书。','settings-help'),select=button('选择文件',importLocalFilesDialog);select.className='import-select-button';const drop=node('div','','import-dropzone');drop.tabIndex=0;drop.setAttribute('role','button');drop.setAttribute('aria-label','拖放小说文件到这里，或按回车选择文件');drop.append(node('strong','也可以把文件拖到这里'),node('span','只接受支持的小说格式'));drop.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();importLocalFilesDialog();}});drop.addEventListener('dragenter',event=>{if(event.dataTransfer?.types?.includes('Files')){event.preventDefault();drop.classList.add('is-drag-over');}});drop.addEventListener('dragleave',()=>drop.classList.remove('is-drag-over'));drop.addEventListener('drop',()=>drop.classList.remove('is-drag-over'));panel.append(title,help,select,drop);page.append(panel);
 const count=node('p',`当前本地书籍 ${localBooks.length} 本`,'import-count'),actions=node('div','','import-page-actions');actions.append(button('打开书架',()=>{setMode('shelf');showShelf();}),button('返回发现',showDiscover));page.append(count,actions);view.append(page);status.textContent='请选择要导入的本地书籍';
}
const LOCAL_FILE_EXTENSIONS=new Set(['txt','md','markdown','html','htm','epub','pdf']);
function droppedLocalFiles(dataTransfer){return [...(dataTransfer?.files||[])].filter(file=>LOCAL_FILE_EXTENSIONS.has(file.name.split('.').pop().toLowerCase()));}
view.addEventListener('dragover',event=>{if(activeView!=='import'||!event.dataTransfer?.types?.includes('Files'))return;const files=droppedLocalFiles(event.dataTransfer);if(files.length||[...(event.dataTransfer.items||[])].some(item=>item.kind==='file'&&!item.type.startsWith('image/'))){event.preventDefault();event.dataTransfer.dropEffect='copy';document.body.classList.add('is-dragging');}});
view.addEventListener('dragleave',event=>{if(!view.contains(event.relatedTarget))document.body.classList.remove('is-dragging');});
view.addEventListener('drop',event=>{if(activeView!=='import'){document.body.classList.remove('is-dragging');return;}const files=droppedLocalFiles(event.dataTransfer);if(!files.length){document.body.classList.remove('is-dragging');return;}event.preventDefault();document.body.classList.remove('is-dragging');importLocalFiles(files).catch(error);});
function scrollRange(){const el=document.scrollingElement||document.documentElement;return Math.max(0,el.scrollHeight-el.clientHeight);}
function waitForVisibleReaderImages(article,timeout=900){
 const images=[...(article?.querySelectorAll('img')||[])].filter(image=>!image.complete&&image.getBoundingClientRect().top<window.innerHeight*2);
 if(!images.length)return Promise.resolve();
 return Promise.race([Promise.all(images.map(image=>new Promise(resolve=>{image.addEventListener('load',resolve,{once:true});image.addEventListener('error',resolve,{once:true});}))),new Promise(resolve=>setTimeout(resolve,timeout))]);
}
function flushProgress(){
 clearTimeout(progressTimer);progressTimer=null;
 if(!activeReading||!document.querySelector('.reader'))return;
 const entry=shelf.find(b=>sameBook(b,activeReading));if(!entry||!getProgress(entry))return;
 const el=document.scrollingElement||document.documentElement,range=scrollRange();entry.progress={...entry.progress,scrollRatio:range?Math.min(1,Math.max(0,el.scrollTop/range)):0,updatedAt:Date.now()};save('shelf',shelf);
}
function leaveReading(){flushProgress();activeReading=null;}
function recordChapter(index,previousBook){
 const old=shelf.find(b=>sameBook(b,previousBook))||shelf.find(b=>sameBook(b,currentBook));
 const entry={...bookMetadata(currentBook),addedAt:Number.isFinite(old?.addedAt)?old.addedAt:Date.now(),progress:{chapterIndex:index,chapterName:currentBook.chapters[index].name,scrollRatio:0,totalChapters:currentBook.chapters.length,updatedAt:Date.now()}};
 shelf=shelf.filter(b=>!sameBook(b,previousBook)&&!sameBook(b,currentBook));shelf.push(entry);activeReading={source:entry.source,url:entry.url};save('shelf',shelf);
}
window.addEventListener('scroll',()=>{if(activeReading&&!progressTimer)progressTimer=setTimeout(flushProgress,800);},{passive:true});
window.addEventListener('beforeunload',flushProgress);window.addEventListener('pagehide',flushProgress);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')flushProgress();});
function sortedShelf(){return [...shelf].sort((a,b)=>{const pa=getProgress(a),pb=getProgress(b);return Number(!!pb)-Number(!!pa)||(pb?.updatedAt||0)-(pa?.updatedAt||0)||(b.addedAt||0)-(a.addedAt||0);});}
function shelfBackup(){
 const preferences={};for(const key of Object.keys(localStorage)){if(!key.startsWith('shiye.discover.'))continue;const value=localStorage.getItem(key);if(value!==null)preferences[key]=value;}
 return {version:2,app:'拾页',exportedAt:new Date().toISOString(),readerMode,readerSettings,shelf,bookmarks,preferences};
}
function downloadShelfBackup(){
 try{const blob=new Blob([JSON.stringify(shelfBackup(),null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='拾页书架备份-'+new Date().toISOString().slice(0,10)+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);status.textContent='书架备份已导出';}
 catch(e){error(new Error('导出书架失败：'+e.message));}
}
function sanitizeImportedBook(book){
 if(!book||typeof book!=='object'||typeof book.name!=='string'||typeof book.url!=='string'||typeof book.source!=='string')return null;
 const clean={name:book.name.trim(),author:typeof book.author==='string'?book.author:'',url:book.url,source:book.source,sourceName:typeof book.sourceName==='string'?book.sourceName:book.source,cover:typeof book.cover==='string'?book.cover:'',addedAt:Number.isFinite(book.addedAt)?book.addedAt:Date.now()};
 if(!clean.name||!clean.url||!clean.source)return null;
 const progress=getProgress(book);if(progress)clean.progress=progress;return clean;
}
async function importShelfBackup(file){
 try{
  if(!file||file.size>10*1024*1024)throw new Error('备份文件超过 10 MB');
  const data=JSON.parse(await file.text()),incoming=Array.isArray(data)?data:data.shelf;
  if(!Array.isArray(incoming))throw new Error('备份文件缺少书架数据');
  const merged=new Map(shelf.map(book=>[book.source+'\n'+book.url,book]));let added=0;
  for(const raw of incoming){const book=sanitizeImportedBook(raw);if(!book)continue;const key=book.source+'\n'+book.url,old=merged.get(key);if(!old){merged.set(key,book);added++;}else merged.set(key,{...old,...book,addedAt:Math.min(old.addedAt||Date.now(),book.addedAt||Date.now()),progress:getProgress(book)||getProgress(old)});}
  shelf=[...merged.values()];save('shelf',shelf);
  if(Array.isArray(data.bookmarks)){const mergedBookmarks=new Map(bookmarks.map(item=>[item.id,item]));for(const raw of data.bookmarks){const item=sanitizeBookmark(raw);if(!item)continue;const duplicate=[...mergedBookmarks.values()].find(existing=>existing.source===item.source&&existing.url===item.url&&existing.chapterIndex===item.chapterIndex&&Math.abs(existing.scrollRatio-item.scrollRatio)<.01);if(duplicate)mergedBookmarks.set(duplicate.id,{...duplicate,...item,id:duplicate.id});else mergedBookmarks.set(item.id,item);}bookmarks=[...mergedBookmarks.values()].sort((a,b)=>b.createdAt-a.createdAt).slice(0,1000);saveBookmarks();}
  if(data.readerSettings&&typeof data.readerSettings==='object'){readerSettings=validateReaderSettings(data.readerSettings);save(READER_SETTINGS_KEY,readerSettings);applyReaderSettings();}
  if(data.readerMode==='novel'||data.readerMode==='light'){readerMode=data.readerMode;save('readerMode',readerMode);syncReaderMode();}
  if(data.preferences&&typeof data.preferences==='object')for(const [key,value] of Object.entries(data.preferences))if(/^shiye\.discover\./.test(key)&&typeof value==='string')localStorage.setItem(key,value);
  showShelf();status.textContent=`书架备份已导入，新增 ${added} 本，当前共 ${shelf.length} 本`;
 }catch(e){error(new Error('导入书架失败：'+e.message));}
}
function importShelfBackupDialog(){const input=document.createElement('input');input.type='file';input.accept='application/json,.json';input.onchange=()=>importShelfBackup(input.files?.[0]);input.click();}
async function continueReading(entry){
 leaveReading();busy=false;const progress=getProgress(entry),version=++viewVersion;status.textContent='正在恢复阅读进度…';
 try{
  const book=entry.source==='local'?localBookForEntry(entry):await loadRemoteBook(entry);if(!book)throw new Error('本地书籍不存在');if(version!==viewVersion)return;currentBook=book;currentIndex=-1;
  const chapterKey=value=>String(value||'').normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
  const savedKey=chapterKey(progress?.chapterName),matched=progress?book.chapters.findIndex(c=>c.name===progress.chapterName): -1;
  const normalizedMatched=matched>=0?matched:(savedKey?book.chapters.findIndex(c=>chapterKey(c.name)===savedKey):-1);
  const index=normalizedMatched>=0?normalizedMatched:Math.min(progress?.chapterIndex||0,book.chapters.length-1);
  await read(index,progress?.scrollRatio||0);
 }catch(e){if(version===viewVersion)error(e);}
}
function currentBookmark(){
 const el=document.scrollingElement||document.documentElement,ratio=scrollRange()?Math.min(1,Math.max(0,el.scrollTop/scrollRange())):0,article=view.querySelector('.reader');
 const paragraphs=[...(article?.querySelectorAll('p')||[])].filter(p=>!p.classList.contains('source-notice')),visible=paragraphs.find(p=>{const rect=p.getBoundingClientRect();return rect.bottom>=0&&rect.top<=window.innerHeight;});
 return {source:currentBook.source,url:currentBook.url,bookName:currentBook.name,sourceName:currentBook.sourceName||currentBook.source,chapterIndex:currentIndex,chapterName:currentBook.chapters[currentIndex]?.name||'',scrollRatio:ratio,excerpt:visible?.textContent?.trim()?.slice(0,180)||''};
}
function addCurrentBookmark(){
 if(!currentBook||currentIndex<0)return;const item={id:bookmarkId(),...currentBookmark(),createdAt:Date.now()};bookmarks.unshift(item);if(bookmarks.length>1000)bookmarks=bookmarks.slice(0,1000);saveBookmarks();status.textContent='书签已保存 · '+item.chapterName;const button=document.querySelector('[data-add-bookmark]');if(button)button.textContent='✓ 已添加书签';
}
function removeBookmark(id){bookmarks=bookmarks.filter(item=>item.id!==id);saveBookmarks();document.querySelectorAll('.bookmark-list').forEach(list=>renderBookmarkList(list.parentElement||list));status.textContent='书签已删除';}
async function openBookmark(item){
 const version=++viewVersion;busy=false;status.textContent='正在打开书签…';try{const book=item.source==='local'?localBookForEntry({url:item.url}):await loadRemoteBook(item);if(!book)throw new Error('书籍不存在');if(version!==viewVersion)return;currentBook=book;currentIndex=-1;await read(Math.min(item.chapterIndex,book.chapters.length-1),item.scrollRatio||0);}catch(exception){if(version===viewVersion)error(exception);}
}
function renderBookmarkList(container=view){
 const list=container.querySelector?.('.bookmark-list');if(!list)return;list.replaceChildren();const items=[...bookmarks].sort((a,b)=>b.createdAt-a.createdAt);if(!items.length){list.append(node('p','还没有保存书签','bookmark-empty'));return;}
 items.forEach(item=>{const row=node('article','','bookmark-item'),copy=node('div','','bookmark-copy'),title=button(item.bookName,()=>openBookmark(item));title.className='bookmark-open';copy.append(title,node('p',`${item.chapterName||'未命名章节'} · ${item.sourceName||item.source}`,'bookmark-meta'));if(item.excerpt)copy.append(node('p','“'+item.excerpt+'”','bookmark-excerpt'));const actions=node('div','','bookmark-actions');actions.append(button('打开',()=>openBookmark(item)),button('删除',()=>removeBookmark(item.id)));row.append(copy,actions);list.append(row);});
}
function openBookmarksDrawer(){
 let dialog=document.querySelector('#bookmark-drawer');if(!dialog){dialog=node('dialog','','chapter-drawer');dialog.id='bookmark-drawer';dialog.setAttribute('aria-labelledby','bookmark-drawer-title');const header=node('header','','chapter-drawer-header'),title=node('h2','我的书签');title.id='bookmark-drawer-title';header.append(title,button('关闭',()=>dialog.close()));dialog.append(header);const list=node('div','','bookmark-list');dialog.append(list);document.body.append(dialog);}
 renderBookmarkList(dialog);dialog.showModal();
}
let readerMode=stored('readerMode','novel');if(!['novel','light'].includes(readerMode))readerMode='novel';
let activeView='discover',pendingDiscoveryReturn=false;
function modeSources(){return sources.filter(s=>(s.kind||'novel')===readerMode);}
function searchModeSources(){
 const available=modeSources();
 if(readerMode!=='light'||!discoverState?.source)return available;
 const selected=available.find(s=>s.id===discoverState.source);
 return selected?[selected]:available;
}
function belongsToMode(book){return (sources.find(s=>s.id===book.source)?.kind||'novel')===readerMode;}
let modeIndicatorTimer=0;
function modeIndicatorSpring(t){
 const zeta=.6,omega=16,root=Math.sqrt(1-zeta*zeta),time=t*.36;
 return Math.min(1.08,Math.max(0,1-Math.exp(-zeta*omega*time)*(Math.cos(omega*root*time)+(zeta/root)*Math.sin(omega*root*time))));
}
function syncModeIndicator(){
 const switcher=document.querySelector('.mode-switch'),indicator=switcher?.querySelector('.mode-switch-indicator'),active=switcher?.querySelector('[data-reader-mode][aria-pressed="true"]');
 if(!switcher||!active)return;
 const parent=switcher.getBoundingClientRect(),rect=active.getBoundingClientRect();
 const x=Math.round(rect.left-parent.left),width=Math.round(rect.width);if(!indicator||width<1)return;
 const targetKey=`${x}:${width}`;
 if(switcher.dataset.modeIndicatorTarget===targetKey)return;
 clearInterval(modeIndicatorTimer);switcher.dataset.modeIndicatorTarget=targetKey;
 const initial=switcher.dataset.modeIndicatorMounted!=='true';
 const startX=Number(switcher.dataset.modeIndicatorX||x),startWidth=Number(switcher.dataset.modeIndicatorWidth||width);
 if(initial){indicator.style.transform=`translate3d(${x}px,0,0)`;indicator.style.width=`${width}px`;switcher.dataset.modeIndicatorX=String(x);switcher.dataset.modeIndicatorWidth=String(width);switcher.dataset.modeIndicatorMounted='true';return;}
 const started=performance.now();
 const step=()=>{const progress=Math.min(1,(performance.now()-started)/360),e=modeIndicatorSpring(progress),nextX=startX+(x-startX)*e,nextWidth=startWidth+(width-startWidth)*e;indicator.style.transform=`translate3d(${nextX.toFixed(2)}px,0,0)`;indicator.style.width=`${nextWidth.toFixed(2)}px`;switcher.dataset.modeIndicatorX=String(nextX);switcher.dataset.modeIndicatorWidth=String(nextWidth);if(progress>=1){clearInterval(modeIndicatorTimer);indicator.style.transform=`translate3d(${x}px,0,0)`;indicator.style.width=`${width}px`;switcher.dataset.modeIndicatorX=String(x);switcher.dataset.modeIndicatorWidth=String(width);modeIndicatorTimer=0;}};
 step();modeIndicatorTimer=setInterval(step,16);
}
function syncReaderMode(){document.body.dataset.mode=readerMode;document.querySelectorAll('[data-reader-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.readerMode===readerMode)));syncModeIndicator();requestAnimationFrame(syncModeIndicator);}
let modeIndicatorResizeTimer;window.addEventListener('resize',()=>{clearTimeout(modeIndicatorResizeTimer);modeIndicatorResizeTimer=setTimeout(syncModeIndicator,80);},{passive:true});
function resetDiscoverMode(){const available=modeSources().filter(s=>s.discoverCategories?.length||s.discover?.facets?.length),preferred=stored('shiye.discover.source.'+readerMode,null),s=available.find(s=>s.id===preferred)||available[0];if(s)restoreDiscoverSource(s);}
async function changeReaderMode(next,nextView='discover'){
 if(!['novel','light'].includes(next))return;
 readerMode=next;save('readerMode',next);syncReaderMode();await sourcesReady;resetDiscoverMode();document.querySelector('#query').value='';
 if(document.body.classList.contains('is-reading')){pendingDiscoveryReturn=true;return;}
 pendingDiscoveryReturn=false;if(nextView==='shelf'){setMode('shelf');showShelf();}else await showDiscover();
}
function shelfCard(book,onRemove){
 const card=node('article','','card shelf-card'),info=node('div','','card-info'),p=getProgress(book);
 info.append(node('h2',book.name),node('p',book.author||'作者未知'),node('p',book.sourceName||'本地书籍','book-origin'));
 info.append(node('p',p?`读到 第 ${p.chapterIndex+1} 章 / 共 ${p.totalChapters} 章`:'未开始','progress-label'));
 if(p){const track=node('div','','progress-track'),fill=node('progress','','progress-fill');fill.max=p.totalChapters;fill.value=p.chapterIndex;fill.setAttribute('aria-label','章节阅读进度');track.append(fill);info.append(track);}
 const actions=node('div','','shelf-actions'),resume=button('继续阅读',()=>continueReading(book));resume.className='continue-button';actions.append(resume);
 if(onRemove){const remove=button(book.source==='local'?'删除本地书':'移出书架',async()=>{if(!confirm(`将《${book.name}》${book.source==='local'?'从本地书库删除':'移出书架'}？`))return;shelf=shelf.filter(b=>!sameBook(b,book));save('shelf',shelf);if(book.source==='local'){await deleteLocalBook(book.id);localBooks=localBooks.filter(item=>item.id!==book.id);}onRemove();});remove.className='remove-button';actions.append(remove);}
 info.append(actions);card.dataset.url=book.url;card.append(coverElement(book),info);return card;
}
function renderLibraryShelf(){
 const online=sortedShelf().filter(book=>book.source!=='local'&&belongsToMode(book)),locals=localShelfEntries().sort((a,b)=>(getProgress(b)?.updatedAt||0)-(getProgress(a)?.updatedAt||0));
 const continueBook=[...online,...locals].find(book=>getProgress(book));
 if(continueBook){const section=node('section','','continue-section'),heading=node('div','','library-section-heading'),title=node('h2','继续阅读'),meta=node('span',`${getProgress(continueBook).chapterIndex+1} / ${getProgress(continueBook).totalChapters} 章`,'chapter-count');heading.append(title,meta);const card=shelfCard(continueBook,()=>showShelf());card.classList.add('continue-card');section.append(heading,card);view.append(section);}
 if(bookmarks.length){const bookmarkSection=node('section','','bookmark-section'),bookmarkHeading=node('div','','library-section-heading');bookmarkHeading.append(node('h2','我的书签'),node('span',bookmarks.length+' 条','chapter-count'));const bookmarkList=node('div','','bookmark-list');bookmarkSection.append(bookmarkHeading,bookmarkList);view.append(bookmarkSection);renderBookmarkList(bookmarkSection);}
 const section=node('section','','library-section'),heading=node('div','','library-section-heading'),title=node('h2',(readerMode==='novel'?'网文':'轻小说')+'书架'),meta=node('span',`${online.length} 本`,'chapter-count');heading.append(title,meta);section.append(heading);
 const grid=node('div','','shelf-grid');online.forEach(book=>grid.append(shelfCard(book,showShelf)));section.append(grid);if(!online.length)section.append(emptyState('这个书架还空着','阅读过的故事会留在对应模式的书架。','去发现',showDiscover));view.append(section);
 const localSection=node('section','','library-section local-library-section'),localHeading=node('div','','library-section-heading'),localTitle=node('h2','本地书库'),localMeta=node('span',`${locals.length} 本`,'chapter-count');localHeading.append(localTitle,localMeta);localSection.append(localHeading);
 if(locals.length){const localGrid=node('div','','shelf-grid');locals.forEach(book=>localGrid.append(shelfCard(book,showShelf)));localSection.append(localGrid);}else localSection.append(emptyState('还没有本地书籍','导入 TXT、Markdown、HTML、EPUB 或 PDF 文件后，会出现在这里。','导入书籍',importLocalFilesDialog));view.append(localSection);
 observeCovers();status.textContent=`${readerMode==='novel'?'网文':'轻小说'}书架 · ${online.length} 本 · 本地 ${locals.length} 本`;
}
function showShelf(){
 leaveReading();resetCovers();view.removeAttribute('aria-busy');view.replaceChildren();commitRoute({view:'shelf',mode:readerMode});setPageTitle((readerMode==='novel'?'网文':'轻小说')+'书架');const heading=node('div','','shelf-heading'),title=node('h1','我的书库'),subtitle=node('p','在线书架和本地文件都放在这里','library-subtitle'),actions=node('div','','shelf-backup-actions');actions.append(button('导出备份',downloadShelfBackup),button('导入备份',importShelfBackupDialog));heading.append(node('div','', 'shelf-heading-copy'),actions);heading.firstChild.append(title,subtitle);view.append(heading);localLibraryReady.then(()=>{if(viewVersion>=0&&activeView==='shelf')renderLibraryShelf();}).catch(()=>renderLibraryShelf());
}
async function reloadSourceCatalog(){sources=await api('sources');return sources;}
async function saveCustomSourceText(text,statusNode){
 try{
  const source=JSON.parse(text);statusNode.textContent='正在检测书源地址…';await api('sources/test',{}, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(source)});await api('sources/custom',{}, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(source)});await reloadSourceCatalog();resetDiscoverMode();statusNode.textContent='书源已添加并启用';showSettings();
 }catch(error){statusNode.textContent='添加失败：'+(error?.message||'JSON 或书源配置无效');}
}
function customSourceFileDialog(statusNode){const input=document.createElement('input');input.type='file';input.accept='application/json,.json';input.onchange=async()=>{const file=input.files?.[0];if(!file)return;saveCustomSourceText(await file.text(),statusNode);};input.click();}
async function removeCustomSource(id){try{await api('sources/custom',{id},{method:'DELETE'});await reloadSourceCatalog();resetDiscoverMode();showSettings();status.textContent='自定义书源已删除';}catch(error){showError('删除书源失败：'+(error?.message||'请求失败'));}}
function showSettings(){
 leaveReading();resetCovers();setMode('settings');view.removeAttribute('aria-busy');view.replaceChildren();commitRoute({view:'settings',mode:readerMode});setPageTitle('设置');
 const page=node('section','','settings-page'),heading=node('div','','settings-page-heading');heading.append(node('h1','设置'),node('p','阅读偏好和本地书库'));page.append(heading);
 function section(label,title){const part=node('section','','settings-section'),kicker=node('p',label,'settings-kicker'),h=node('h2',title);part.append(kicker,h);page.append(part);return part;}
 const appearance=section('01 / READING PROFILE','阅读偏好'),themeRow=node('div','','settings-row'),themeLabel=node('span','外观模式'),themeSelect=document.createElement('select');[['light','浅色'],['eye','护眼绿'],['parchment','羊皮纸'],['dark','深灰'],['oled','纯黑']].forEach(([value,label])=>{const option=node('option',label);option.value=value;option.selected=readerSettings.preset===value;themeSelect.append(option);});themeSelect.onchange=()=>updateReaderSettings({preset:themeSelect.value,colorMode:'preset'});themeRow.append(themeLabel,themeSelect);appearance.append(themeRow);
 const fontRow=node('div','','settings-row'),fontLabel=node('span','正文样式'),fontSelect=document.createElement('select');[['serif','衬线体'],['sans','黑体'],['kai','楷体'],['system','系统默认']].forEach(([value,label])=>{const option=node('option',label);option.value=value;option.selected=readerSettings.fontFamily===value;fontSelect.append(option);});fontSelect.onchange=()=>updateReaderSettings({fontFamily:fontSelect.value});fontRow.append(fontLabel,fontSelect);appearance.append(fontRow);
 function slider(label,key,min,max,step){const row=node('label','','settings-row settings-range-row'),name=node('span',label),input=document.createElement('input');input.type='range';Object.assign(input,{min:String(min),max:String(max),step:String(step),value:String(readerSettings[key])});const output=node('output',String(readerSettings[key])+(key==='fontSize'?'px':''));input.oninput=()=>{const value=Number(input.value);output.textContent=String(value)+(key==='fontSize'?'px':'');updateReaderSettings({[key]:value});};row.append(name,input,output);return row;}
 appearance.append(slider('阅读字号','fontSize',14,26,1),slider('行间距','lineHeight',1.5,2.4,.05));
 const motion=section('02 / INTERACTION','动效与阅读');const motionRow=node('div','','settings-row'),motionLabel=node('span','章节过渡'),motionSelect=document.createElement('select');[['slide','滑入'],['fade','淡入'],['none','关闭']].forEach(([value,label])=>{const option=node('option',label);option.value=value;option.selected=readerSettings.turnAnimation===value;motionSelect.append(option);});motionSelect.onchange=()=>updateReaderSettings({turnAnimation:motionSelect.value});motionRow.append(motionLabel,motionSelect);motion.append(motionRow);
  const local=section('03 / LOCAL LIBRARY','本地书库');const importRow=node('div','','settings-row settings-action-row');importRow.append(node('span','导入本地书籍'),button('打开导入页',showImport));local.append(importRow);const dropHint=node('p','进入独立导入页后选择文件或拖放文件，支持 TXT、Markdown、HTML、EPUB 和 PDF。','settings-help');local.append(dropHint);
  const sourceSection=section('04 / SOURCES','书源管理');const sourceHelp=node('p','内置书源会自动参与同模式容错。你也可以导入 JSON 添加自己的书源，轻小说书源请将 kind 设为 light。','settings-help');sourceSection.append(sourceHelp);const sourceCatalog=node('div','','source-catalog');sources.filter(source=>!source.custom).forEach(source=>{const row=node('div','','source-catalog-row'),copy=node('div','','source-catalog-copy'),name=node('strong',source.name),meta=node('span',(source.kind==='light'?'轻小说':'网文')+' · '+(source.searchSupported===false?'不支持搜索':'支持搜索'),'source-catalog-meta'),health=node('span',sourceHealthLabel(source).replace(/^ · /,'')||'未检测','source-catalog-health');health.title=sourceHealthTitle(source);copy.append(name,meta);row.append(copy,health);sourceCatalog.append(row);});sourceSection.append(sourceCatalog);const sourceEditor=document.createElement('textarea');sourceEditor.className='source-editor';sourceEditor.placeholder='把书源 JSON 粘贴到这里，或选择 JSON 文件';sourceEditor.setAttribute('aria-label','书源 JSON');sourceSection.append(sourceEditor);const sourceActions=node('div','','settings-source-actions'),sourceStatus=node('p','','settings-help');sourceActions.append(button('选择 JSON',()=>customSourceFileDialog(sourceStatus)),button('检测并添加',()=>saveCustomSourceText(sourceEditor.value,sourceStatus)));sourceSection.append(sourceActions,sourceStatus);const customList=node('div','','custom-source-list');sources.filter(source=>source.custom).forEach(source=>{const row=node('div','','settings-row custom-source-row');row.append(node('span',source.name+' · '+source.baseUrl),button('删除',()=>removeCustomSource(source.id)));customList.append(row);});if(customList.children.length)sourceSection.append(customList);
  const cacheSection=section('05 / OFFLINE CACHE','离线缓存');const cacheRow=node('div','','settings-row settings-action-row'),cacheLabel=node('span','正在统计缓存…'),clearCache=button('清空缓存',async()=>{if(!confirm('清空所有在线书籍缓存？'))return;await clearRemoteCaches();cacheLabel.textContent='当前没有离线缓存';status.textContent='在线书籍缓存已清空';});cacheRow.append(cacheLabel,clearCache);cacheSection.append(cacheRow);listRemoteCaches().then(items=>{cacheLabel.textContent=items.length?`已缓存 ${items.length} 本在线书籍`:'当前没有离线缓存';}).catch(()=>{cacheLabel.textContent='无法读取缓存状态';});
 const resetRow=node('div','','settings-row settings-action-row');resetRow.append(node('span','恢复阅读默认设置'),button('恢复默认',()=>{readerSettings={...READER_DEFAULTS};save(READER_SETTINGS_KEY,readerSettings);applyReaderSettings();showSettings();}));local.append(resetRow);view.append(page);status.textContent='设置';
}
function showHome(){return showDiscover();}
// Shared lazy cover queue. Each attempt covers detail lookup and image loading.
let coverObserver,coverQueue=[],coverRunning=0;
const coverMetadata=new Map();
function categoryBadge(slot,category){if(!category)return;let badge=slot.querySelector('.category-badge');if(!badge){badge=node('span','','category-badge');slot.append(badge);}badge.textContent=category;badge.title=category;}
const coverTasks=new WeakMap(),coverControllers=new Set(),coverUrls=new Map();
function resetCovers(){coverWarningShown=false;coverObserver?.disconnect();coverQueue=[];for(const c of coverControllers)c.abort();}
function loadCoverImage(slot,url,signal){
 return new Promise((resolve,reject)=>{
  const img=new Image();img.alt=slot.dataset.name+' 封面';img.decoding='async';
  const cleanup=()=>{img.onload=null;img.onerror=null;signal.removeEventListener('abort',abort);};
  const abort=()=>{cleanup();img.removeAttribute('src');reject(new Error('封面加载超时或取消'));};
  img.onload=()=>{cleanup();if(slot.isConnected){slot.querySelector('img')?.remove();slot.append(img);requestAnimationFrame(()=>requestAnimationFrame(()=>{if(slot.isConnected){slot.classList.remove('is-loading','is-failed');slot.classList.add('is-loaded');}}));}resolve();};
  img.onerror=()=>{cleanup();reject(new Error('封面图片不可用'));};
  if(signal.aborted)return abort();signal.addEventListener('abort',abort,{once:true});
  img.src=url.startsWith('data:image/')?url:'/api/image?'+new URLSearchParams({url});
 });
}
function pumpCovers(){
 while(coverRunning<4&&coverQueue.length){
  const task=coverQueue.shift();if(!task.slot.isConnected)continue;
  coverRunning++;
  (async()=>{
   for(let attempt=0;attempt<2&&task.slot.isConnected;attempt++){
    const controller=new AbortController();coverControllers.add(controller);const timer=setTimeout(()=>controller.abort(),task.book.source==='linovelib'?30000:5000);
    try{
     const key=task.book.source+':'+task.book.url;
     let url=task.book.cover||coverUrls.get(key);const known=coverMetadata.get(key)||task.book;if(known.category)categoryBadge(task.slot,known.category);
     // A known light-novel cover must not depend on a successful catalog lookup.
     if(url&&task.book.source==='linovelib'){
      if(!known.category)api('detail',{source:task.book.source,url:task.book.url},{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])}).then(detail=>{if(coverMetadata.size>=500)coverMetadata.delete(coverMetadata.keys().next().value);coverMetadata.set(key,detail);if(task.slot.isConnected)categoryBadge(task.slot,detail.category);}).catch(()=>{});
      await loadCoverImage(task.slot,url,controller.signal);return;
     }
     if(!url||!known.category){const detail=await api('book',{source:task.book.source,url:task.book.url},{signal:controller.signal});url=detail.cover||url;if(coverMetadata.size>=500)coverMetadata.delete(coverMetadata.keys().next().value);coverMetadata.set(key,detail);categoryBadge(task.slot,detail.category);if(url){if(coverUrls.size>=500)coverUrls.delete(coverUrls.keys().next().value);coverUrls.set(key,url);}}
     if(!url){coverFailed(task.slot);return;}
     await loadCoverImage(task.slot,url,controller.signal);return;
    }catch{if(controller.signal.aborted&&!task.slot.isConnected)return;}
    finally{clearTimeout(timer);coverControllers.delete(controller);}
   }
   coverFailed(task.slot,true);
  })().finally(()=>{coverRunning--;pumpCovers();});
 }
}
function coverElement(book){
 const slot=node('div','','book-cover is-loading');slot.dataset.name=book.name;slot.setAttribute('role','img');slot.setAttribute('aria-label',book.name+' 封面');
 let hash=2166136261;for(const ch of book.name){hash=Math.imul(hash^ch.codePointAt(0),16777619)>>>0;}
 slot.classList.add('cover-tone-'+(hash%12));slot.append(node('span',Array.from(book.name.trim())[0]||'书','cover-initial'));
 categoryBadge(slot,book.category);coverTasks.set(slot,{slot,book});return slot;
}
function observeCovers(){
 if(!coverObserver)coverObserver=new IntersectionObserver(entries=>{for(const entry of entries){if(!entry.isIntersecting)continue;coverObserver.unobserve(entry.target);coverQueue.push(coverTasks.get(entry.target));}pumpCovers();},{rootMargin:'640px 0px'});
 view.querySelectorAll('.book-cover').forEach(slot=>coverObserver.observe(slot));
}
let viewVersion=0;
function setMode(mode){
 leaveReading();dismissError();stopReaderPresentation();busy=false;viewVersion++;currentIndex=-1;activeView=mode;
 setBackVisible(false);
 document.querySelector('#shelf').setAttribute('aria-current',mode==='shelf'?'page':'false');document.querySelectorAll('[data-dock-view]').forEach(button=>button.setAttribute('aria-current',button.dataset.dockView===mode?'page':'false'));return viewVersion;
}
const discoverState={source:null,category:null,page:1,facets:{},expandedFacets:{}};
function discoverStorageKey(source){return 'shiye.discover.'+source;}
function validatedFacets(source,memory){
 const values={};
 for(const facet of source.discover?.facets||[]){
  const raw=memory[facet.id],value=typeof raw==='string'||typeof raw==='number'?String(raw):String(facet.default),parts=facet.multiple?value.split(facet.separator||'-'):[value];
  const valid=parts.every(v=>facet.options.some(option=>String(option.value)===v))&&!(parts.length>1&&parts.includes(String(facet.default)));
  values[facet.id]=!valid?String(facet.default):facet.multiple?facet.options.map(option=>String(option.value)).filter(v=>parts.includes(v)).join(facet.separator||'-'):value;
 }
 return values;
}
function restoreDiscoverSource(source,memory=stored(discoverStorageKey(source.id),{})){
 if(!memory||typeof memory!=='object'||Array.isArray(memory))memory={};
 const category=source.discoverCategories.find(c=>String(c.id)===String(memory.category))?.id||source.discoverCategories[0]?.id;
 Object.assign(discoverState,{source:source.id,category,facets:validatedFacets(source,memory),page:1,expandedFacets:{}});
}
function rememberDiscoverSource(){
 const source=sources.find(s=>s.id===discoverState.source);if(!source)return;
 const value=source.discover?.facets?.length?validatedFacets(source,discoverState.facets):{category:discoverState.category};
 save(discoverStorageKey(source.id),value);
}
function resetDiscoverFilters(source){
 try{localStorage.removeItem(discoverStorageKey(source.id));}catch{status.textContent='浏览器存储不可用，无法清除筛选记忆';}
 restoreDiscoverSource(source,{});showDiscover();
}
function renderDiscoverFacets(container,facets){
 const filters=node('section','','discover-filters');filters.setAttribute('aria-label','筛选条件');
 facets.forEach((facet,index)=>{
  const row=node('div','',index===0?'facet-sort':'facet-row'),label=node('span',facet.name,'facet-label'),options=node('div','','facet-options');row.dataset.facet=facet.id;row.setAttribute('role','group');row.setAttribute('aria-label',facet.name);
  const collapsible=!!facet.collapsible,toggleArea=node('span','','facet-toggle');
  function renderOptions(){
   options.replaceChildren();toggleArea.replaceChildren();const expanded=discoverState.expandedFacets[facet.id]!==false,visible=collapsible&&!expanded?facet.options.slice(0,9):facet.options;
   visible.forEach(option=>{const value=String(option.value),selected=facet.multiple?discoverState.facets[facet.id].split(facet.separator||'-'):[discoverState.facets[facet.id]],chip=button(option.label,()=>{if(facet.multiple&&value!==String(facet.default)){const next=new Set(selected.filter(v=>v!==String(facet.default)));next.has(value)?next.delete(value):next.add(value);discoverState.facets[facet.id]=facet.options.map(o=>String(o.value)).filter(v=>next.has(v)).join(facet.separator||'-')||String(facet.default);}else discoverState.facets[facet.id]=value;rememberDiscoverSource();showDiscover(undefined,1);});chip.className='category-chip facet-option';chip.dataset.value=value;chip.setAttribute('aria-pressed',String(selected.includes(value)));options.append(chip);});
   if(collapsible){const toggle=button(expanded?'收起':'展开',()=>{discoverState.expandedFacets[facet.id]=!expanded;renderOptions();});toggle.className='facet-expand';toggle.setAttribute('aria-expanded',String(expanded));toggleArea.append(toggle);}
  }
  renderOptions();row.append(label,options);if(collapsible)row.append(toggleArea);(index===0?container:filters).append(row);
 });container.append(filters);
}
async function showDiscover(category,page,attemptedSources=[],replaceRoute=false){
 await sourcesReady;
 const available=modeSources().filter(s=>s.discoverCategories?.length||s.discover?.facets?.length),attempted=new Set(attemptedSources);if(!available.length){setMode('discover');resetCovers();view.replaceChildren(emptyState('暂时没有可用书单','请稍后再试。'));return;}pendingDiscoveryReturn=false;
 const selected=available.find(s=>s.id===discoverState.source&&!attempted.has(s.id))||available.find(s=>!attempted.has(s.id))||available[0];if(discoverState.source!==selected.id)restoreDiscoverSource(selected);
 const facets=selected.discover?.facets||[];for(const facet of facets){const values=facet.multiple?(discoverState.facets[facet.id]||'').split(facet.separator||'-'):[discoverState.facets[facet.id]];if(!values.every(v=>facet.options.some(option=>String(option.value)===v)))discoverState.facets[facet.id]=String(facet.default);}
 discoverState.category=category||discoverState.category||selected.discoverCategories[0]?.id;discoverState.page=page||1;commitRoute(currentDiscoverRoute(),replaceRoute||!history.state?.shiye);
 const version=setMode('discover');resetCovers();view.removeAttribute('aria-busy');view.replaceChildren();setPageTitle((readerMode==='novel'?'网文':'轻小说')+'发现 · '+selected.name);window.scrollTo(0,0);status.textContent='正在加载分类书单…';
 const heading=node('div','','discover-heading'),reset=button('重置筛选',()=>resetDiscoverFilters(selected));reset.className='reset-discover';const headingCopy=node('div','','discover-heading-copy');headingCopy.append(node('span',readerMode==='novel'?'NOVEL LIBRARY':'LIGHT NOVEL LIBRARY','discover-kicker'),node('p',(readerMode==='novel'?'网文发现':'轻小说发现')+' · '+selected.name),node('small',readerMode==='novel'?'按分类、状态和排序寻找下一本故事':'按文库、状态和排序寻找下一本故事','discover-heading-subtitle'));heading.append(headingCopy,reset);view.append(heading);
 if(available.length>1){const select=node('select');select.className='source-select';select.setAttribute('aria-label','发现书源');available.forEach(s=>{const o=node('option',s.name+sourceHealthLabel(s));o.value=s.id;o.selected=s.id===selected.id;o.title=sourceHealthTitle(s);select.append(o);});select.onchange=()=>{save('shiye.discover.source.'+readerMode,select.value);restoreDiscoverSource(available.find(s=>s.id===select.value));showDiscover();};view.append(select);}
 if(facets.length)renderDiscoverFacets(view,facets);
 else{const chips=node('div','','category-chips');selected.discoverCategories.forEach(c=>{const chip=button(c.name,()=>{discoverState.category=c.id;rememberDiscoverSource();showDiscover(c.id,1);});chip.className='category-chip';chip.dataset.category=c.id;chip.setAttribute('aria-pressed',String(c.id===discoverState.category));chips.append(chip);});view.append(chips);}
 const categoryId=discoverState.category,pageNumber=discoverState.page;
 const loading=node('div','','discover-grid loading-grid');loading.setAttribute('aria-busy','true');loading.setAttribute('aria-label','正在加载书单');for(let i=0;i<8;i++){const card=node('div','','discover-card skeleton-card');card.setAttribute('aria-hidden','true');card.append(node('div','','skeleton-cover'),node('div','','skeleton-line'));loading.append(card);}view.append(loading);
 const controller=new AbortController();const slowTimer=setTimeout(()=>{if(version===viewVersion&&!controller.signal.aborted)status.textContent='书源响应较慢，仍在尝试加载…';},8000);const timeoutTimer=setTimeout(()=>controller.abort(),60000);
 try{
  const data=await api('discover',{source:selected.id,...(facets.length?{...discoverState.facets}:{category:categoryId}),page:pageNumber},{signal:controller.signal});markSourceHealth(selected.id,true);if(version!==viewVersion)return;loading.remove();view.removeAttribute('aria-busy');
  const grid=node('div','','discover-grid');
  data.items.forEach(book=>{const b={...book,source:selected.id};const card=button('',()=>openBook(b,card));card.className='discover-card';card.dataset.url=b.url;card.append(coverElement(b),node('span',b.name,'discover-name'));if(b.author||b.imprint||b.status){const meta=node('span','','discover-card-meta');if(b.author)meta.append(node('span',b.author,'discover-author'));if(b.imprint)meta.append(node('span',b.imprint,'imprint-tag'));if(b.status)meta.append(node('span',b.status,'book-status'));if(b.updated)meta.title='更新于 '+b.updated;card.append(meta);}grid.append(card);});view.append(grid);
  if(!data.items.length)view.append(emptyState('这里暂时没有书','试试其他分类，找一个新的故事。'));
  const navigation=node('div','','discover-pagination'),previous=button('← 上一页',()=>showDiscover(categoryId,pageNumber-1)),next=button('下一页 →',()=>showDiscover(categoryId,pageNumber+1));previous.id='discover-prev';next.id='discover-next';previous.disabled=pageNumber===1;next.disabled=!data.hasNextPage;navigation.append(previous,node('span','第 '+pageNumber+' 页'),next);view.append(navigation);observeCovers();const summary=facets.length?facets.map((facet,index)=>index===0||discoverState.facets[facet.id]!==String(facet.default)?facet.options.filter(option=>(facet.multiple?discoverState.facets[facet.id].split(facet.separator||'-'):[discoverState.facets[facet.id]]).includes(String(option.value))).map(option=>option.label).join('、'):'').filter(Boolean):[selected.discoverCategories.find(c=>c.id===categoryId).name];status.textContent=[...(data.stale?['显示最近缓存的书单']:data.fallback?['分类暂不可用，显示最新书单']:summary),'第 '+pageNumber+' 页',data.items.length+' 本书'].join(' · ');
  }catch(e){markSourceHealth(selected.id,false,e?.message||'加载失败');if(version===viewVersion){const fallback=available.find(s=>s.id!==selected.id&&!attempted.has(s.id));if(fallback){restoreDiscoverSource(fallback);status.textContent=`${selected.name}暂时不可用，正在切换到${fallback.name}…`;await showDiscover(undefined,pageNumber,[...attempted,selected.id],true);return;}loading.remove();view.removeAttribute('aria-busy');const failure=e?.name==='AbortError'?new Error('书源响应超时（60 秒），可重试或切换书源'):e;error(failure);view.append(emptyState('书单暂时没有加载出来','可以重试当前书源，也可以切换到另一个书源。','重试',()=>showDiscover(categoryId,pageNumber)));}}finally{clearTimeout(slowTimer);clearTimeout(timeoutTimer);}
}
async function searchSource(source,q){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),45000);
 try{const result=await api('search',{q,source:source.id},{signal:controller.signal});markSourceHealth(source.id,true);return result;}
 catch(e){const failure=e.name==='AbortError'?new Error('搜索超时（45 秒）'):e;markSourceHealth(source.id,false,failure.message);throw failure;}
 finally{clearTimeout(timer);}
}
async function searchWithFallback(candidates,q){
 const errors=[];
 for(const source of candidates){
  if(source.searchSupported===false)continue;
  try{const results=await searchSource(source,q);if(results.length)return {results,errors};}
  catch(error){errors.push({source:source.id,message:error.message});}
 }
 return {results:[],errors};
}
function showBooks(books){resetCovers();view.removeAttribute('aria-busy');view.replaceChildren();setPageTitle('搜索结果');const grid=node('div','','grid');books.forEach(b=>{const c=node('article','','card');const info=node('div','','card-info');info.append(node('h2',b.name),node('p',b.author||'作者未知'),node('p',b.sourceName||b.source),button('查看目录 →',()=>openBook(b,c)));c.append(coverElement(b),info);grid.append(c);});view.append(grid);observeCovers();if(!books.length)view.append(emptyState('没有找到这本书',readerMode==='novel'?'换个书名试试':'换个书名或日文原名试试','重新搜索',()=>document.querySelector('#query').focus()));}
async function openBook(b,origin=null){
 bookReturnContext=activeView==='search'?{type:'search',results:[...lastSearchResults]}:activeView==='discover'?{type:'discover',category:discoverState.category,page:discoverState.page}:activeView==='shelf'?{type:'shelf'}:null;
 leaveReading();stopReaderPresentation();dismissError();const version=++viewVersion;status.textContent='正在获取书籍与完整目录…';try{const detail=b.source==='local'?localBookForEntry(b):await loadRemoteBook(b);if(!detail)throw new Error('本地书籍不存在');if(b.source!=='local')markSourceHealth(detail.source||b.source,!detail.offlineCacheError,detail.offlineCacheError||'');if(version!==viewVersion)return;currentBook=detail;currentIndex=-1;commitRoute({view:'book',mode:readerMode,source:detail.source||b.source,url:detail.url||b.url,bookName:detail.name||b.name});renderBook();status.textContent=detail.offlineCacheError?'网络不可用 · 已从离线缓存打开':detail.stale?'已从最近缓存打开 · '+currentBook.chapters.length+' 章':(detail.offlineCached?'已从离线缓存打开 · ':'共 ')+currentBook.chapters.length+' 章';}catch(e){if(b.source!=='local')markSourceHealth(b.source,false,e.message);error(new Error((sources.find(s=>s.id===b.source)?.name||b.source)+'：'+e.message));}
}
 async function toggleRemoteCache(book,cacheButton){
  if(book.source==='local')return;
  cacheButton.disabled=true;
  try{
   const existing=await getRemoteCache(book);
   if(existing?.complete&&existing.contentVersion===2){await deleteRemoteCache(book);book.offlineCached=false;cacheButton.textContent='缓存本书';status.textContent='已删除离线缓存';return;}
   const total=book.chapters?.length||0,already=existing?.chapters?.filter(Boolean).length||0;status.textContent='正在缓存 '+already+' / '+total+' 章…';
   await cacheRemoteBook(book,(done,count)=>{status.textContent='正在缓存 '+done+' / '+count+' 章…';});book.offlineCached=true;book.offlineCacheComplete=true;cacheButton.textContent='删除离线缓存';status.textContent='已缓存整本书，可离线阅读';
  }catch(error){const partial=await getRemoteCache(book).catch(()=>null);const done=partial?.chapters?.filter(Boolean).length||0;status.textContent=done?'已保存 '+done+' 章，下次可继续缓存':'缓存失败';cacheButton.textContent=done?'继续缓存':'缓存本书';showError((done?'缓存已暂停：':'缓存失败：')+(error?.message||'网络请求失败'));}
  finally{cacheButton.disabled=false;}
 }
 function renderBook(){
 if(pendingDiscoveryReturn){pendingDiscoveryReturn=false;showDiscover();return;}
 leaveReading();stopReaderPresentation();resetCovers();view.removeAttribute('aria-busy');view.replaceChildren();activeView='book';setBackVisible(true);setPageTitle(currentBook.name);
 const b=currentBook,detail=node('section','','detail'),cover=coverElement(b),info=node('div','','detail-info');
 detail.append(cover);
 const heading=node('div','','detail-heading');heading.append(node('h2',b.name));
 if(b.sourceName)heading.append(node('span',b.sourceName,'detail-source'));
 info.append(heading);
 const meta=[b.category,b.status,b.updateTime?'更新于 '+b.updateTime:'',b.latestChapter?'最新 '+b.latestChapter:''].filter(Boolean);
 if(meta.length)info.append(node('p',meta.join(' · '),'book-meta'));
 if(b.author)info.append(node('p','作者：'+b.author,'detail-author'));
 info.append(node('p',b.intro||'暂无简介','intro'));
 const actions=node('div','','detail-actions'),saved=shelf.some(x=>x.url===b.url&&x.source===b.source),toggle=button(saved?'移出书架':'加入书架',()=>{
  const i=shelf.findIndex(x=>x.url===b.url&&x.source===b.source),adding=i<0;
  if(!adding&&!confirm(`将《${b.name}》移出书架？`))return;
  if(adding)shelf.push({...bookMetadata(b),addedAt:Date.now()});else shelf.splice(i,1);
  save('shelf',shelf);status.textContent=adding?'已加入书架':'已移出书架';renderBook();
 });
  toggle.className=saved?'remove-button':'primary-action';actions.append(toggle);
  if(b.source!=='local'){const cacheButton=button(b.offlineCached?'删除离线缓存':'缓存本书',()=>toggleRemoteCache(b,cacheButton));cacheButton.className='cache-button';actions.append(cacheButton);getRemoteCache(b).then(record=>{if(record?.complete){b.offlineCached=true;b.offlineCacheComplete=true;cacheButton.textContent='删除离线缓存';}else if(record?.chapters?.some(Boolean)){cacheButton.textContent='继续缓存';cacheButton.title=`已缓存 ${record.chapters.filter(Boolean).length} / ${record.book?.chapters?.length||b.chapters.length} 章`;}}).catch(()=>{});}
  if(b.offlineCached&&!b.offlineCacheComplete){const note=node('p',`离线缓存 ${b.offlineCacheCount||0} 章，未缓存章节需要联网读取。`,'offline-cache-note');info.append(note);}
  info.append(actions);detail.append(info);view.append(detail);
 const section=node('section','','chapter-section'),chapterHeading=node('div','','chapter-section-heading');chapterHeading.append(node('h3','章节目录'),node('span',b.chapters.length+' 章','chapter-count'));section.append(chapterHeading);
 const search=node('input','','chapter-search');search.type='search';search.placeholder='搜索章节标题…';search.setAttribute('aria-label','搜索章节标题');section.append(search);
 const list=node('div','','chapters');
 const renderChapters=()=>{const needle=search.value.trim().toLocaleLowerCase();list.replaceChildren();let matches=0;b.chapters.forEach((c,i)=>{if(needle&&!c.name.toLocaleLowerCase().includes(needle))return;matches++;list.append(button(c.name,()=>read(i)));});if(!matches)list.append(node('p','没有匹配的章节','chapter-empty'));};
 search.addEventListener('input',renderChapters);renderChapters();section.append(list);view.append(section);observeCovers();
}
function returnToBookDetails(){
 if(!currentBook){restoreBookList();return;}
 busy=false;viewVersion++;
 commitRoute({view:'book',mode:readerMode,source:currentBook.source,url:currentBook.url,bookName:currentBook.name},true);
 currentIndex=-1;renderBook();
 // A reader can be several screens below the chapter list. Reset both the
 // window and the scrolling element so the directory always opens at its
 // heading instead of inheriting the reader's old scroll position.
 window.scrollTo({top:0,left:0,behavior:'instant'});
 document.scrollingElement?.scrollTo({top:0,left:0,behavior:'instant'});
 status.textContent=(currentBook.offlineCached?'已从离线缓存打开 · ':'共 ')+currentBook.chapters.length+' 章';
}
function openChapterDrawer(){
 let dialog=document.querySelector('#chapter-drawer');
 if(!dialog){
  dialog=node('dialog','','chapter-drawer');dialog.id='chapter-drawer';dialog.setAttribute('aria-labelledby','chapter-drawer-title');
  const header=node('header','','chapter-drawer-header'),title=node('h2','章节目录');title.id='chapter-drawer-title';header.append(title,button('关闭',()=>dialog.close()));dialog.append(header);
  const search=node('input','','chapter-drawer-search');search.type='search';search.placeholder='搜索章节标题…';search.setAttribute('aria-label','搜索章节标题');dialog.append(search);
  const list=node('div','','chapter-drawer-list');dialog.append(list);dialog._search=search;dialog._list=list;document.body.append(dialog);
 }
 const search=dialog._search,list=dialog._list;search.value='';list.replaceChildren();
 const render=()=>{const needle=search.value.trim().toLocaleLowerCase();list.replaceChildren();currentBook.chapters.forEach((c,i)=>{if(needle&&!c.name.toLocaleLowerCase().includes(needle))return;const item=button(`${i===currentIndex?'✓ ':''}${c.name}`,()=>{dialog.close();read(i);});item.className=i===currentIndex?'is-current':'';list.append(item);});if(!list.children.length)list.append(node('p','没有匹配的章节','chapter-empty'));};
 search.oninput=render;render();dialog.showModal();search.focus();
}
function illustrationSource(url){
 const value=String(url||'');
 return value.startsWith('data:image/')?value:'/api/image?'+new URLSearchParams({url:value});
}
let imageViewerDialog;
function closeImageViewer(){if(imageViewerDialog?.open)imageViewerDialog.close();}
function setImageViewerZoom(value){
 if(!imageViewerDialog)return;
 const zoom=Math.max(1,Math.min(4,Number(value)||1));
 imageViewerDialog.dataset.zoom=String(zoom);
 const image=imageViewerDialog.querySelector('img');if(image)image.style.transform=`scale(${zoom})`;
 const output=imageViewerDialog.querySelector('[data-image-zoom-value]');if(output)output.textContent=Math.round(zoom*100)+'%';
 imageViewerDialog.classList.toggle('is-zoomed',zoom>1);
}
function downloadIllustration(src,alt='章节插画'){
 const link=document.createElement('a');link.href=src;link.download=(String(alt||'章节插画').replace(/[\\/:*?"<>|]+/g,' ').trim()||'章节插画')+'.png';link.rel='noopener';link.hidden=true;document.body.append(link);link.click();link.remove();
}
function openIllustrationViewer(block){
 if(!block?.url)return;
 if(!imageViewerDialog){
  imageViewerDialog=node('dialog','','image-viewer');imageViewerDialog.id='image-viewer';imageViewerDialog.setAttribute('aria-labelledby','image-viewer-title');
  const toolbar=node('div','','image-viewer-toolbar');
  const title=node('span','插图预览','image-viewer-title');title.id='image-viewer-title';title.hidden=true;
  const zoomOut=button('−',()=>setImageViewerZoom(Number(imageViewerDialog.dataset.zoom||1)-.25));zoomOut.setAttribute('aria-label','缩小');
  const zoomValue=node('span','100%','image-viewer-zoom');zoomValue.dataset.imageZoomValue='';
  const zoomIn=button('+',()=>setImageViewerZoom(Number(imageViewerDialog.dataset.zoom||1)+.25));zoomIn.setAttribute('aria-label','放大');
  const saveButton=button('保存',()=>downloadIllustration(imageViewerDialog.dataset.src,imageViewerDialog.dataset.alt));saveButton.dataset.saveIllustration='';
  const close=button('关闭',closeImageViewer);close.setAttribute('aria-label','关闭插图预览');
  toolbar.append(title,zoomOut,zoomValue,zoomIn,saveButton,close);
  const stage=node('div','','image-viewer-stage'),image=document.createElement('img');image.draggable=false;image.alt='';stage.append(image);
  const caption=node('p','','image-viewer-caption');imageViewerDialog.append(toolbar,stage,caption);document.body.append(imageViewerDialog);
  imageViewerDialog._image=image;imageViewerDialog._caption=caption;
  image.addEventListener('click',()=>setImageViewerZoom(Number(imageViewerDialog.dataset.zoom||1)>1?1:2));
  image.addEventListener('error',()=>{imageViewerDialog._caption.textContent='插图暂时无法加载，请检查书源图片地址';});
  imageViewerDialog.addEventListener('click',event=>{if(event.target===imageViewerDialog)closeImageViewer();});
  imageViewerDialog.addEventListener('close',()=>{image.style.transform='scale(1)';imageViewerDialog.classList.remove('is-zoomed');});
 }
 const src=illustrationSource(block.url),image=imageViewerDialog._image;
 imageViewerDialog.dataset.src=src;imageViewerDialog.dataset.alt=block.alt||'章节插画';image.src=src;image.alt=block.alt||'章节插画';imageViewerDialog._caption.textContent=block.alt||'';setImageViewerZoom(1);
 if(typeof imageViewerDialog.showModal==='function')imageViewerDialog.showModal();else imageViewerDialog.setAttribute('open','');
}
function readerIllustration(block){
 const figure=node('figure','','reader-illustration'),img=document.createElement('img');
 const rawUrl=String(block.url||'');
 img.alt=block.alt||'章节插画';img.loading='lazy';img.decoding='async';img.tabIndex=0;img.setAttribute('role','button');img.setAttribute('aria-label','点击放大插图');
 img.src=illustrationSource(rawUrl);
 const open=()=>{if(!figure.classList.contains('is-failed'))openIllustrationViewer({...block,url:img.dataset.viewerUrl||block.url});};
 figure.addEventListener('click',open);img.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();open();}});
 img.onerror=()=>{
  if(!img.dataset.directTried&&/^https?:\/\//i.test(rawUrl)){img.dataset.directTried='1';img.dataset.viewerUrl=rawUrl;img.src=rawUrl;return;}
  figure.classList.add('is-failed');if(!figure.querySelector('figcaption'))figure.append(node('figcaption','插画暂时无法加载，可尝试更换书源或稍后重试'));
 };
 figure.append(img);return figure;
}
async function read(index,restoreRatio=0){
 if(busy||!currentBook||index<0||index>=currentBook.chapters.length)return false;
 resetReaderGestures();flushProgress();const previousBook=currentBook,version=++viewVersion;busy=true;status.textContent='正在读取章节…';
 try{
  const c=currentBook.chapters[index],cached=currentBook.source==='local'?null:await getRemoteCache(currentBook),cachedChapter=cached?.chapters?.[index];if(currentBook.source!=='local'&&currentBook.offlineCached&&!cachedChapter)throw new Error('当前章节尚未缓存，请恢复网络后再读取');const useCached=currentBook.source==='local'?false:cachedChapter?.pdfData||Array.isArray(cachedChapter?.blocks)||(currentBook.offlineCached&&Array.isArray(cachedChapter?.paragraphs));const data=currentBook.source==='local'?{title:c.name,paragraphs:c.paragraphs||String(c.content||'').split(/\n+/),pdfData:c.pdfData||'',source:'local',sourceName:'本地书籍'}:useCached?cachedChapter:await api('chapter',{source:currentBook.source,url:c.url,bookTitle:currentBook.name,chapterIndex:index,chapterTitle:c.name});if(currentBook.source!=='local')markSourceHealth(currentBook.source,true);if(version!==viewVersion)return false;
  const fromName=sources.find(s=>s.id===data.switchedFrom)?.name||data.switchedFrom;
  if(data.switchedFrom&&data.resolvedBook){currentBook=data.resolvedBook;index=data.chapterIndex;}
  currentIndex=index;leaveReading();document.body.classList.add('is-reading');applyReaderSettings();dismissError();resetCovers();view.removeAttribute('aria-busy');view.replaceChildren();setPageTitle(data.title||currentBook.chapters[index].name);
  const bar=node('div','','toolbar');bar.setAttribute('role','toolbar');bar.setAttribute('aria-label','阅读工具栏');const settings=button('设置',openReaderSettings);settings.dataset.openReaderSettings='';settings.setAttribute('aria-haspopup','dialog');settings.setAttribute('aria-controls','reader-settings');
   const back=button('← 返回目录',returnToBookDetails);back.setAttribute('aria-label','返回章节目录');const chapters=button('章节目录',openChapterDrawer);chapters.setAttribute('aria-haspopup','dialog');chapters.setAttribute('aria-controls','chapter-drawer');const addBookmark=button('☆ 添加书签',addCurrentBookmark);addBookmark.dataset.addBookmark='';const bookmarksButton=button('书签列表',openBookmarksDrawer);bookmarksButton.setAttribute('aria-haspopup','dialog');bookmarksButton.setAttribute('aria-controls','bookmark-drawer');bar.addEventListener('pointerenter',revealReaderToolbar);bar.addEventListener('focusin',revealReaderToolbar);bar.append(back,chapters,addBookmark,bookmarksButton,node('span',`第 ${index+1} / ${currentBook.chapters.length} 章`,'chapter-count'),settings);
  const article=node('article','','reader');article.tabIndex=0;article.setAttribute('aria-label','正文');
  if(data.switchedFrom){const notice=node('p',`已从『${fromName}』切换到『${data.sourceName}』`,'source-notice');notice.setAttribute('role','status');article.append(notice);}
  article.append(node('h1',data.title||currentBook.chapters[index].name));if(data.pdfData){const frame=node('iframe','','pdf-reader');frame.src=data.pdfData;frame.title=currentBook.name+' PDF 正文';article.append(frame);}else{const blocks=Array.isArray(data.blocks)&&data.blocks.length?data.blocks:(data.paragraphs||[]).map(text=>({type:'text',text}));blocks.forEach(block=>{if(block?.type==='image'&&block.url)article.append(readerIllustration(block));else if(typeof block==='string')article.append(node('p',block));else if(block?.text)article.append(node('p',block.text));});}
   const nav=node('div','','nav'),prev=button('← 上一章',()=>read(currentIndex-1)),next=button('下一章 →',()=>read(currentIndex+1));prev.disabled=index===0;next.disabled=index===currentBook.chapters.length-1;
   nav.append(prev,node('span',`第 ${index+1} / ${currentBook.chapters.length} 章`,'chapter-count'),next);view.append(bar,article,nav);document.body.classList.remove('reader-toolbar-visible');commitRoute({view:'reader',mode:readerMode,source:currentBook.source,url:currentBook.url,chapterIndex:index,scrollRatio:restoreRatio||0});status.textContent=(data.stale?'显示最近缓存内容 · ':'')+`${index+1} / ${currentBook.chapters.length}`;
  window.scrollTo(0,0);recordChapter(index,previousBook);
  if(restoreRatio>0){await waitForVisibleReaderImages(article);await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));if(version!==viewVersion)return false;window.scrollTo(0,Math.min(1,restoreRatio)*scrollRange());flushProgress();}
  resetReaderGestures();return true;
 }catch(e){if(currentBook?.source!=='local')markSourceHealth(currentBook?.source,false,e.message);if(version===viewVersion){const message=new Error((sources.find(s=>s.id===currentBook?.source)?.name||currentBook?.source||'书源')+'：'+e.message);error(message,()=>read(index,restoreRatio));}return false;}finally{if(version===viewVersion)busy=false;}
}

document.querySelector('#search').onsubmit=async e=>{
 e.preventDefault();await sourcesReady;const q=document.querySelector('#query').value.trim();if(!q){showDiscover();return;}
 const version=setMode('search'),mode=readerMode;showLoading();setPageTitle('搜索');status.textContent='正在搜索'+(mode==='novel'?'网文':'轻小说')+'…';
 try{
  const selectedSearchSources=searchModeSources();const batches=mode==='light'?[await searchWithFallback([...selectedSearchSources,...modeSources().filter(s=>!selectedSearchSources.some(selected=>selected.id===s.id))],q)]:await Promise.all(selectedSearchSources.filter(s=>s.searchSupported!==false).map(async s=>{try{return await searchSource(s,q);}catch(e){return {results:[],errors:[{source:s.id,message:e.message}]};}}));
  if(version!==viewVersion||mode!==readerMode)return;const results=batches.flatMap(b=>b.results),errors=batches.flatMap(b=>b.errors);lastSearchResults=[...results];commitRoute({view:'search',mode,query:q,results:lastSearchResults});showBooks(results);status.textContent='找到 '+results.length+' 本'+(mode==='novel'?'网文':'轻小说');
  if(errors.length&&!results.length)showError(errors.map(e=>(sources.find(s=>s.id===e.source)?.name||e.source)+'：'+e.message).join('；'));
 }catch(e){if(version===viewVersion){view.querySelector('.loading-grid')?.remove();error(e);}}
};
document.querySelector('#search button').addEventListener('click',()=>document.querySelector('#query').focus());
document.querySelector('#query').addEventListener('blur',()=>{if(!document.querySelector('#query').value.trim()&&activeView==='search'&&!document.body.classList.contains('is-reading'))showDiscover();});
document.querySelectorAll('[data-reader-mode]').forEach(b=>b.onclick=()=>{if(b.dataset.readerMode!==readerMode)changeReaderMode(b.dataset.readerMode).catch(error);});
document.querySelector('#shelf').onclick=async()=>{await sourcesReady;pendingDiscoveryReturn=false;setMode('shelf');showShelf();};
document.querySelectorAll('[data-dock-view]').forEach(button=>button.onclick=async()=>{const target=button.dataset.dockView;if(target==='settings'){showSettings();return;}if(target==='import'){showImport();return;}await sourcesReady;pendingDiscoveryReturn=false;if(target==='shelf'){setMode('shelf');showShelf();}else showDiscover();});
document.addEventListener('keydown',e=>{const target=e.target instanceof Element?e.target:null;if(!readerSettings.keyboard||!readingGestureAllowed()||e.defaultPrevented||e.repeat||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||target?.closest('input,select,textarea,[contenteditable]')||!window.getSelection()?.isCollapsed)return;if(e.key==='ArrowLeft'){e.preventDefault();read(currentIndex-1);}if(e.key==='ArrowRight'){e.preventDefault();read(currentIndex+1);}});
document.addEventListener('keydown',e=>{const target=e.target instanceof Element?e.target:null;if(e.key!=='Escape'||target?.closest('input,select,textarea,[contenteditable]'))return;const dialog=target?.closest('dialog[open]')||document.querySelector('dialog[open]');if(dialog){e.preventDefault();dialog.close();return;}if(document.body.classList.contains('is-reading')||activeView==='book'){e.preventDefault();document.body.classList.contains('is-reading')?returnToBookDetails():restoreBookList();}});
document.addEventListener('pointermove',event=>{if(!document.body.classList.contains('is-reading'))return;if(event.clientY<20)revealReaderToolbar();});
document.querySelector('#error-dismiss').onclick=dismissError;
let commandPalette;
function openCommandPalette(){
 if(!commandPalette){
  const dialog=node('dialog','','command-palette');dialog.id='command-palette';dialog.setAttribute('aria-labelledby','command-palette-title');
  const panel=node('div','','command-palette-panel'),heading=node('div','','command-palette-heading');
  heading.append(node('div','快速操作','command-palette-title'),node('kbd','Esc'));panel.append(heading);
  const input=document.createElement('input');input.type='search';input.placeholder='搜索操作…';input.setAttribute('aria-label','搜索操作');panel.append(input);
  const list=node('div','','command-palette-list');list.setAttribute('role','listbox');panel.append(list);dialog.append(panel);
  const actions=[
   ['搜索书名或作者','⌕',()=>{dialog.close();document.querySelector('#query').focus();}],
   ['打开书架','▤',()=>{dialog.close();setMode('shelf');showShelf();}],
   ['导入本地书籍','↓',()=>{dialog.close();showImport();}],
   ['打开设置','⚙',()=>{dialog.close();showSettings();}],
   ['切换到网文模式','文',()=>{dialog.close();if(readerMode!=='novel')changeReaderMode('novel').catch(error);}],
   ['切换到轻小说模式','轻',()=>{dialog.close();if(readerMode!=='light')changeReaderMode('light').catch(error);}],
   ['切换深色阅读环境','夜',()=>{dialog.close();updateReaderSettings({preset:document.body.dataset.theme==='dark'?'light':'dark',colorMode:'preset'});showSettings();}]
  ];
  const render=()=>{const q=input.value.trim().toLowerCase();list.replaceChildren();actions.filter(([label])=>!q||label.toLowerCase().includes(q)).forEach(([label,mark,fn],index)=>{const item=button('',fn);item.className='command-palette-item';item.dataset.commandIndex=String(index);item.append(node('span',mark,'command-palette-mark'),node('span',label),node('kbd',index<6?'↵':''));list.append(item);});list.firstElementChild?.classList.add('is-active');};
  input.addEventListener('input',render);input.addEventListener('keydown',event=>{const items=[...list.querySelectorAll('.command-palette-item')];if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();const current=Math.max(0,items.findIndex(item=>item.classList.contains('is-active'))),next=(current+(event.key==='ArrowDown'?1:-1)+items.length)%Math.max(items.length,1);items.forEach(item=>item.classList.remove('is-active'));items[next]?.classList.add('is-active');items[next]?.scrollIntoView({block:'nearest'});}else if(event.key==='Enter'){event.preventDefault();list.querySelector('.is-active')?.click();}});
  dialog.addEventListener('close',()=>{input.value='';});dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});document.body.append(dialog);commandPalette={dialog,input,render};
 }
 commandPalette.render();commandPalette.dialog.showModal();requestAnimationFrame(()=>commandPalette.input.focus());
}
document.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){event.preventDefault();openCommandPalette();}});
document.querySelector('.brand').onclick=e=>{e.preventDefault();showDiscover();};
window.addEventListener('offline',()=>{status.textContent='当前处于离线状态 · 已缓存章节仍可阅读';showError('网络已断开。已缓存的书籍和章节仍可打开，未缓存内容会在网络恢复后继续。');});
window.addEventListener('online',()=>{dismissError();status.textContent='网络已恢复，可以继续加载上游内容';});
let headerFrame=0;const updateHeader=()=>document.querySelector('.site-header').classList.toggle('is-scrolled',window.scrollY>8);window.addEventListener('scroll',()=>{if(!headerFrame)headerFrame=requestAnimationFrame(()=>{headerFrame=0;updateHeader();});},{passive:true});updateHeader();
const sourcesReady=api('sources').then(data=>{sources=data;}).catch(error);
applyReaderSettings();save('readerMode',readerMode);syncReaderMode();setMode('discover');showLoading('discover');Promise.all([sourcesReady,localLibraryReady]).then(()=>{resetDiscoverMode();return history.state?.shiye?restoreRoute(history.state.shiye):showDiscover();}).catch(error);
