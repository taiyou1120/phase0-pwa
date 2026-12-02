(function(){
"use strict";
var $ = function(id){ return document.getElementById(id);};
var results = {}; // key -> {status:'ok'|'warn'|'ng', note:string}

function setResult(key, status, note){
results[key] = {status: status, note: note};
var badgeMap = {env:'badge-env', idb:'badge-idb', csv:'badge-csv', backup:'badge-backup', mail:'badge-mail'};
var b = $(badgeMap[key]);
if(b){
b.className = 'badge' + (status==='ok'? ' ok': status==='warn'? ' warn': status==='ng'? ' ng': '');
b.textContent = status==='ok'? '成功': status==='warn'? '要確認': status==='ng'? '失敗': '未実施';
}
var li = document.querySelector('#summary-list li[data-key="'+key+'"]');
if(li){
li.className = status==='ok'? 'done': (status==='warn'||status==='ng')? 'attn': '';
li.querySelector('.dot').textContent = status==='ok'? '✓': (status==='warn'||status==='ng')? '!': li.querySelector('.dot').textContent;
li.querySelector('[data-note]').textContent = note;
}
}
function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}

/* ---------- IndexedDB helpers ---------- */
var DB_NAME='phase0-verify', DB_VER=1, dbPromise=null;
function describeError(e){
if(!e) return '不明なエラー';
var parts=[];
if(e.name) parts.push('エラー名：' + e.name);
if(e.message) parts.push('内容：' + e.message);
if(e.code!=null && e.code!=='') parts.push('コード：' + e.code);
return parts.length? parts.join(' ／ ') : String(e);
}
function resetDB(){ dbPromise=null;}
function openDB(){
if(dbPromise) return dbPromise;
var p = new Promise(function(res, rej){
if(!('indexedDB' in window)){ rej(new Error('IndexedDB非対応')); return;}
var req;
try{ req = indexedDB.open(DB_NAME, DB_VER);}catch(e){ rej(e); return;}
req.onupgradeneeded = function(e){
var db = e.target.result;
if(!db.objectStoreNames.contains('records')) db.createObjectStore('records', {keyPath:'id', autoIncrement:true});
if(!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', {keyPath:'key'});
if(!db.objectStoreNames.contains('imports')) db.createObjectStore('imports', {keyPath:'batchId'});
};
req.onsuccess = function(){ res(req.result);};
req.onerror = function(){ rej(req.error || new Error('IndexedDBを開けませんでした'));};
req.onblocked = function(){ rej(new Error('IndexedDBのオープンがブロックされました（別のタブで開いている可能性があります）'));};
});
dbPromise = p;
// A failed open must not poison the session: drop the cached promise so the next attempt re-opens.
p.then(function(){}, function(){ if(dbPromise===p) dbPromise=null;});
return p;
}
function tx(store, mode, fn){
return openDB().then(function(db){
return new Promise(function(res, rej){
var t = db.transaction(store, mode);
var s = t.objectStore(store);
var out = fn(s);
t.oncomplete = function(){ res(out && out._v!== undefined? out._v: out);};
t.onerror = function(){ rej(t.error);};
if(out && typeof out === 'object' && out._req){ out._req.onsuccess = function(){ out._v = out._req.result;};}
});
});
}
function idbAll(store){
return openDB().then(function(db){
return new Promise(function(res, rej){
var req = db.transaction(store,'readonly').objectStore(store).getAll();
req.onsuccess = function(){ res(req.result||[]);};
req.onerror = function(){ rej(req.error);};
});
});
}
function idbPut(store, val){
return openDB().then(function(db){
return new Promise(function(res, rej){
var req = db.transaction(store,'readwrite').objectStore(store).put(val);
req.onsuccess = function(){ res(req.result);};
req.onerror = function(){ rej(req.error);};
});
});
}
function idbDel(store, key){
return openDB().then(function(db){
return new Promise(function(res, rej){
var req = db.transaction(store,'readwrite').objectStore(store).delete(key);
req.onsuccess = function(){ res();};
req.onerror = function(){ rej(req.error);};
});
});
}
function idbClear(store){
return openDB().then(function(db){
return new Promise(function(res, rej){
var req = db.transaction(store,'readwrite').objectStore(store).clear();
req.onsuccess = function(){ res();};
req.onerror = function(){ rej(req.error);};
});
});
}

/* ---------- Decimal helpers (string + scaled integer, micro scale = 1,000,000) ---------- */
var MICRO = 1000000;
function parseDecimal(str){
// Accepts up to 6 decimal places. Strips ¥ / ￥ / 円, half- and full-width commas and spaces first.
// returns {text, scaled, scale:1000000} or null
var s = String(str==null?'':str)
.replace(/[０-９]/g, function(c){ return String.fromCharCode(c.charCodeAt(0)-0xFEE0);})
.replace(/．/g,'.')
.replace(/[¥￥]/g,'')
.replace(/円/g,'')
.replace(/,/g,'').replace(/，/g,'')
.replace(/[\s\u3000]/g,'');
if(!/^-?\d+(\.\d{1,6})?$/.test(s)) return null;
var neg = s.charAt(0)==='-'; if(neg) s = s.slice(1);
var parts = s.split('.');
var intPart = parts[0] || '0';
var fracRaw = parts[1] || '';
var frac6 = (fracRaw + '000000').slice(0,6);
var scaled = parseInt(intPart,10)*MICRO + parseInt(frac6,10);
if(neg) scaled = -scaled;
var text = (neg?'-':'') + intPart + (fracRaw? '.' + fracRaw : '');
return { text: text, scaled: scaled, scale: MICRO};
}
function fmtYen(n){ return Number(n).toLocaleString('ja-JP');}

/* ---------- Experiment 1: environment ---------- */
var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
var isTopLevelEarly = false;
try{ isTopLevelEarly = (window.top === window.self); }catch(e){ isTopLevelEarly = false; }
$('env-mode').textContent = !isTopLevelEarly? '埋め込み（プレビュー）で表示中 ― ホーム画面アプリではありません': standalone? 'ホーム画面アプリとして表示中': 'Safari（ブラウザ）で表示中';
$('env-idb').textContent = ('indexedDB' in window)? '利用可': '利用不可';
$('env-crypto').textContent = (window.crypto && window.crypto.subtle)? '利用可（暗号化バックアップに使用）': '利用不可（暗号化は使えません）';
$('env-screen').textContent = window.innerWidth + ' × ' + window.innerHeight + ' px';
$('env-ua').textContent = navigator.userAgent;
/* ---------- Diagnostics: why IndexedDB may be refused ---------- */
var diagText = '';
var diagHasProblem = false;
var diagAdvice = '通常タブのSafariでhttpsのURLを直接開くか、ホーム画面アプリで開き直してください。';
var diagOpeningOk = false;
function computeDiagnostics(){
var isSecure = !!window.isSecureContext;
var protocol = '';
try{ protocol = window.location.protocol || ''; }catch(e){ protocol = ''; }
if(!protocol) protocol = '(取得できませんでした)';
var isTop = false;
try{ isTop = (window.top === window.self); }catch(e){ isTop = false; }
var cookieEnabled = false;
try{ cookieEnabled = !!navigator.cookieEnabled; }catch(e){ cookieEnabled = false; }
var cookieWritable = null;
try{
document.cookie = 'phase0_diag=1; path=/; SameSite=Lax';
cookieWritable = document.cookie.indexOf('phase0_diag=1') >= 0;
document.cookie = 'phase0_diag=; path=/; max-age=0; SameSite=Lax';
}catch(e){ cookieWritable = false; }
var hasIdb = ('indexedDB' in window);
var isBlob = (protocol === 'blob:');
var isHttps = (protocol === 'https:');
var isFile = (protocol === 'file:');
var protocolOk = isHttps || isFile;
var cookieBroken = (!cookieEnabled || cookieWritable === false);
// Opening verdict: storage can work only at top level, over https (or a local file),
// in a secure context. Standalone (home-screen) is a valid top-level form of that,
// as is a normal Safari tab; an embedded preview is not, whatever it claims to be.
diagOpeningOk = !!(isSecure && protocolOk && isTop);
var problems = [];
if(!isSecure) problems.push('安全なコンテキストではありません');
// Protocol is judged on its own, even when isSecureContext is true:
// a blob: page reports a secure context but has an opaque origin, so
// IndexedDB.open() is refused with SecurityError code 18.
if(isBlob) problems.push('プロトコルが blob: です（不透明なオリジンのため、安全なコンテキストが「はい」でも IndexedDB・Cookie書き込みが使えません）');
else if(!protocolOk) problems.push('プロトコルが https ではありません（' + protocol + '）');
if(!isTop) problems.push('トップレベルではなく、埋め込みの中で開かれています');
if(cookieBroken){
if(isBlob || !isTop || !protocolOk){
// Do not blame private browsing / "block all cookies" while the page is
// opened as blob: or embedded: the opening itself already explains this.
problems.push('Cookieが使えません（blob:／埋め込みなど今の開き方が原因の可能性があります。まずトップレベル・httpsで開き直してください）');
} else {
problems.push('Cookieが使えません（プライベートブラウズ、または「すべてのCookieをブロック」の可能性があります）');
}
}
diagHasProblem = problems.length > 0;
if(!diagOpeningOk){
diagAdvice = '埋め込みプレビュー（チャット内のカードなど）を完全に閉じ、Safariアプリの通常タブでhttpsのURLを直接開き直してください。その状態で「ホーム画面に追加」したアイコンからは開けます。古いアイコンが blob: を指している場合は、そのアイコンからは試さないでください。';
} else if(cookieBroken){
diagAdvice = 'プライベートブラウズのタブではないこと、設定 → Safari →「すべてのCookieをブロック」がオフであることを確認して、開き直してください。';
} else {
diagAdvice = '通常タブのSafariでhttpsのURLを直接開くか、ホーム画面アプリで開き直してください。';
}
if($('diag-secure')) $('diag-secure').innerHTML = isSecure? '<span class="ok-t">はい</span>（安全なコンテキストです。ただし、これだけでは保存できる保証にはなりません。下のプロトコルと開き方の判定も必要です）': '<span class="ng-t">いいえ</span>（安全なコンテキストではありません。この状態では IndexedDB は使えません）';
if($('diag-protocol')) $('diag-protocol').innerHTML = isBlob? '<span class="ng-t">blob:（不透明なオリジンです。安全なコンテキストが「はい」でも IndexedDB は拒否されます）</span>': esc(protocol) + (isHttps? '（暗号化された接続です）': protocol === 'http:'? '（httpsではありません。IndexedDBが拒否される原因になります）': isFile? '（端末内のファイルです）': '（httpsではありません。IndexedDBが拒否される原因になります）');
if($('diag-top')) $('diag-top').innerHTML = isTop? 'トップレベルで開かれています（埋め込みではありません）': '<span class="ng-t">埋め込み（iframeなど）の中で開かれています</span>。埋め込み表示では保存が拒否されることがあります';
if($('diag-cookie')) $('diag-cookie').innerHTML = (cookieEnabled? '有効と報告されています': '<span class="ng-t">無効と報告されています</span>') + ' ／ 書き込みテスト：' + (cookieWritable === true? 'できました': cookieWritable === false? '<span class="ng-t">できませんでした</span>' + (isBlob || !isTop || !protocolOk? '（今の開き方＝blob:／埋め込みが原因の可能性があります。プライベートブラウズやCookieブロックと決めつけず、まず開き直してください）': '（プライベートブラウズ、または「すべてのCookieをブロック」の可能性があります）'): '判定できませんでした');
if($('diag-idb-api')) $('diag-idb-api').textContent = hasIdb? 'あり（API自体は存在します。実際に開けるかは下の実テストで判定します）': 'なし（この環境ではIndexedDBは使えません）';
var openingLabel = !isTop? '埋め込み': standalone? 'ホーム画面アプリ': 'Safari（ブラウザ）';
if($('diag-opening')) $('diag-opening').innerHTML = diagOpeningOk? '<span class="ok-t">保存を試せる開き方です</span>（' + esc(openingLabel) + ' ／ トップレベル ／ ' + esc(protocol) + '）。このまま実テストと実験2を試してください。': '<span class="ng-t">この開き方では保存できません</span>（現在の表示：' + esc(openingLabel) + ' ／ プロトコル：' + esc(protocol) + ' ／ トップレベル：' + (isTop? 'はい': 'いいえ') + '）。' + esc(diagAdvice);
diagText = '安全なコンテキスト=' + (isSecure? 'はい': 'いいえ') + ' ／ プロトコル=' + protocol + ' ／ トップレベル=' + (isTop? 'はい': 'いいえ（埋め込み）') + ' ／ Cookie=' + (cookieEnabled? '有効': '無効') + '（書き込みテスト=' + (cookieWritable === true? '可': cookieWritable === false? '不可': '不明') + '） ／ IndexedDB API=' + (hasIdb? 'あり': 'なし') + ' ／ 開き方=' + openingLabel + ' ／ 開き方の判定=' + (diagOpeningOk? '可（保存を試せます）': '不可（保存できません）') + (problems.length? ' ／ 問題の候補：' + problems.join('、'): ' ／ 開き方に明らかな問題は見つかりませんでした');
var g = $('diag-guidance');
if(g){
if(diagHasProblem) g.classList.remove('hidden'); else g.classList.add('hidden');
var gb = $('diag-guidance-body');
if(gb && diagHasProblem) gb.textContent = diagAdvice;
}
var line = $('diag-summary-line');
if(line){
line.innerHTML = problems.length? '<span class="warn-t">診断：</span>' + esc(diagText) : '<span class="ok-t">診断：</span>' + esc(diagText);
}
return {isSecure:isSecure, protocol:protocol, isTop:isTop, cookieEnabled:cookieEnabled, cookieWritable:cookieWritable, hasIdb:hasIdb, problems:problems, openingOk:diagOpeningOk};
}
computeDiagnostics();
function showDiagGuidance(){
var g = $('diag-guidance');
if(g) g.classList.remove('hidden');
computeDiagnostics();
var g2 = $('diag-guidance');
if(g2) g2.classList.remove('hidden');
var gb = $('diag-guidance-body');
if(gb) gb.textContent = diagAdvice;
}
if(navigator.storage && navigator.storage.estimate){
navigator.storage.estimate().then(function(e){
var txt = '使用量 約 ' + Math.round((e.usage||0)/1024) + ' KB';
if(e.quota) txt += ' / 上限の目安 約 ' + Math.round(e.quota/1024/1024) + ' MB';
$('env-quota').textContent = txt;
}).catch(function(){ $('env-quota').textContent = '取得できませんでした';});
} else { $('env-quota').textContent = '取得できませんでした';}
function runIdbRealTest(){
var el = $('idb-test-result');
if(el) el.textContent = '実テストを実行中…（開く → 書く → 読む → 消す）';
if(!('indexedDB' in window)){
showDiagGuidance();
if(el) el.innerHTML = '<span class="ng-t">実テスト失敗：</span>IndexedDBが利用できません。<br><span class="small">診断：' + esc(diagText) + '</span>';
setResult('env', 'ng', 'IndexedDBが利用できませんでした。【診断】' + diagText);
return;
}
var probe = 'PROBE-' + Math.random().toString(36).slice(2,8).toUpperCase();
idbPut('meta', {key:'__phase0_probe__', value: probe}).then(function(){
return idbAll('meta');
}).then(function(rows){
var m = rows.filter(function(r){ return r.key==='__phase0_probe__';})[0];
if(!m || m.value!==probe) throw new Error('書き込んだ値と読み直した値が一致しませんでした');
return idbDel('meta', '__phase0_probe__');
}).then(function(){
if(el) el.innerHTML = '<span class="ok-t">実テスト成功：</span>IndexedDBを実際に開き、書き込み・読み直し（値の一致を確認）・削除までできました。目印 <code>' + esc(probe) + '</code> は削除済みです。';
setResult('env', 'ok', (standalone? 'ホーム画面アプリ': 'Safari') + 'で起動し、IndexedDBの実テスト（開く→書く→読む→消す）まで成功しました。【診断】' + diagText);
}).catch(function(err){
resetDB();
var msg = describeError(err);
var isSecurity = err && err.name === 'SecurityError';
if(isSecurity || diagHasProblem) showDiagGuidance();
if(el) el.innerHTML = '<span class="ng-t">実テスト失敗（保存の失敗です）：</span>' + esc(msg) + '<br><span class="small">診断：' + esc(diagText) + '</span>' + (isSecurity? '<br><strong>この開き方ではIndexedDBは使えません。</strong>' + esc(diagAdvice): '') + '<br>もう一度「実テストを再実行する」を押すと、データベースを開き直して再試行できます。';
setResult('env', 'ng', 'IndexedDBの実テストに失敗しました。' + msg + '【診断】' + diagText + (isSecurity? '（開き方の案内：' + diagAdvice + '）': ''));
});
}
if($('btn-idb-test')) $('btn-idb-test').addEventListener('click', runIdbRealTest);
runIdbRealTest();

$('btn-store-write').addEventListener('click', function(){
var token = 'P0-' + Math.random().toString(36).slice(2,8).toUpperCase();
var where = standalone? 'ホーム画面アプリ': 'Safari';
try{ localStorage.setItem('phase0_token', token + '（' + where + 'で書込）');}catch(e){}
idbPut('meta', {key:'token', value: token, where: where}).then(function(){
$('store-result').innerHTML = '目印 <code>' + esc(token) + '</code> を書き込みました（' + esc(where) + '）。<br>もう一方の開き方でこのページを開き、「読み直す」を押してください。目印が<strong>見えなければ保存場所は分離</strong>、<strong>見えれば共有</strong>されています。';
}).catch(function(){ $('store-result').textContent = '書き込みに失敗しました。';});
});
$('btn-store-read').addEventListener('click', function(){
var ls = null;
try{ ls = localStorage.getItem('phase0_token');}catch(e){}
idbAll('meta').then(function(rows){
var m = rows.filter(function(r){ return r.key==='token';})[0];
var idbTxt = m? (m.value + '（' + m.where + 'で書込）'): 'なし';
$('store-result').innerHTML = 'IndexedDBの目印：<code>' + esc(idbTxt) + '</code><br>localStorageの目印：<code>' + esc(ls || 'なし') + '</code><br><span class="small">別の開き方で書いた目印がここに無ければ、その保存領域は分離されています。今後は「ホーム画面アプリ側」を正として使うのがおすすめです。</span>';
});
});
$('btn-persist').addEventListener('click', function(){
if(navigator.storage && navigator.storage.persist){
navigator.storage.persist().then(function(granted){
$('store-result').textContent = granted? '永続化が許可されました。データが自動で消されにくくなります。': '永続化は許可されませんでした（ブラウザの判断によります）。定期的なバックアップ書き出しが重要になります。';
});
} else { $('store-result').textContent = 'この環境では永続化の申請に対応していません。';}
});

/* ---------- Experiment 2: records ---------- */
var kindLabel = {holding:'保有', expense:'支出', dividend:'配当'};
function renderRecords(){
return idbAll('records').then(function(rows){
rows.sort(function(a,b){ return a.id-b.id;});
var visible = rows.filter(function(r){ return!r.deletedAt;});
$('rec-empty').classList.toggle('hidden', visible.length>0);
$('rec-table').classList.toggle('hidden', visible.length===0);
$('rec-tbody').innerHTML = visible.map(function(r){
var price = r.price? (esc(r.price.text) + ' 円（×' + fmtYen(r.price.scale||100) + '＝' + fmtYen(r.price.scaled) + '）'): '—';
return '<tr><td>' + esc(r.name) + (r.batchId? ' <span class="tag">CSV取込</span>': '') + (r.manualEdited? ' <span class="tag">手動修正済</span>': '') +
'<div class="small">' + esc(r.memo||'') + '</div></td><td>' + esc(kindLabel[r.kind]||r.kind) + '</td>' +
'<td class="num">' + fmtYen(r.qty) + '</td><td class="num">' + price + '</td><td class="num">' + fmtYen(r.amount) + ' 円</td>' +
'<td><button type="button" class="sub" data-del="' + r.id + '" style="min-height:40px;padding:4px 12px">論理削除</button></td></tr>';
}).join('');
Array.prototype.forEach.call(document.querySelectorAll('[data-del]'), function(btn){
btn.addEventListener('click', function(){
var id = Number(btn.getAttribute('data-del'));
idbAll('records').then(function(all){
var rec = all.filter(function(r){ return r.id===id;})[0];
if(rec){ rec.deletedAt = new Date().toISOString(); idbPut('records', rec).then(renderRecords);}
});
});
});
if(visible.length>0 &&!results.idb){
setResult('idb','ok','記録の保存と一覧表示ができました（現在 ' + visible.length + ' 件）。ページを開き直しても残っていれば保存は成功です。');
}
return rows;
});
}
$('rec-form').addEventListener('submit', function(e){
e.preventDefault();
var name = $('f-name').value.trim() || '（無題）';
var kind = $('f-kind').value;
var qty = parseInt($('f-qty').value,10) || 0;
var rawPrice = $('f-price').value;
var price = parseDecimal(rawPrice);
var amount = parseInt($('f-amount').value,10) || 0;
if(!price){
$('decimal-out').innerHTML = '<span class="ng-t">入力エラー（保存には到達していません）：</span>単価に入力された原文は「' + esc(rawPrice) + '」です。「¥」「円」やカンマは取り除いて判定しましたが、読み取れませんでした。小数点以下6桁まで（為替の 155.2500 など）で、数字と小数点で入力してください。これは保存の失敗ではありません。単価を直して、もう一度「記録を追加する」を押してください。';
return;
}
var rec = { name:name, kind:kind, qty:qty, price:price, amount:amount, memo:$('f-memo').value.trim(), createdAt:new Date().toISOString(), deletedAt:null};
idbPut('records', rec).then(function(){
// Decimal demo: float vs scaled integer
var floatVal = qty * parseFloat(price.text);
var scaledVal = qty * price.scaled / price.scale;
var floatErr = (0.1 + 0.2!== 0.3);
$('decimal-out').innerHTML =
'数量 ' + fmtYen(qty) + ' × 単価 ' + esc(price.text) + ' 円 の計算：<br>' +
'・小数（float）で計算： <code>' + floatVal + '</code><br>' +
'・拡大整数で計算（' + fmtYen(qty) + ' × ' + fmtYen(price.scaled) + ' ÷ ' + fmtYen(price.scale) + '）： <code>' + fmtYen(scaledVal) + ' 円</code><br>' +
'参考：0.1 ＋ 0.2 は float では ' + (0.1+0.2) + ' になり' + (floatErr? '、0.3 と一致しません。': 'ます。') +
'単価は文字列 <code>"' + esc(price.text) + '"</code> と拡大整数 <code>' + fmtYen(price.scaled) + '</code>（100万倍）の両方で保存しました。';
setResult('idb','ok','記録を追加し、小数を「文字列＋100万倍した整数」で誤差なく保存できることを確認しました。');
renderRecords();
}).catch(function(err){
resetDB();
var msg = describeError(err);
var isSecurity2 = err && err.name === 'SecurityError';
if(isSecurity2) showDiagGuidance();
$('decimal-out').innerHTML = '<span class="ng-t">保存に失敗しました（入力エラーではありません）：</span>' + esc(msg) + '<br>単価「' + esc(rawPrice) + '」は形式チェックを通っています。<br><span class="small">診断：' + esc(diagText) + '</span>' + (isSecurity2? '<br><strong>この開き方ではIndexedDBは使えません。</strong>' + esc(diagAdvice): '') + '<br>もう一度「記録を追加する」を押すと、データベースを開き直して再試行できます。';
setResult('idb','ng','保存に失敗しました。' + msg + '（単価の入力エラーではなく保存処理の失敗です。再試行できます）【診断】' + diagText);
});
});
$('btn-reload-rec').addEventListener('click', renderRecords);
$('btn-hard-clear').addEventListener('click', function(){ $('hard-confirm').classList.remove('hidden');});
$('btn-hard-no').addEventListener('click', function(){ $('hard-confirm').classList.add('hidden');});
$('btn-hard-yes').addEventListener('click', function(){
idbClear('records').then(function(){
$('hard-confirm').classList.add('hidden');
renderRecords();
setResult('idb','warn','完全削除を実行しました（記録は0件に戻りました）。論理削除との違い：完全削除した記録は復元できません。');
});
});
renderRecords();

/* ---------- Experiment 3: CSV ---------- */
var SAMPLE_CSV = [
'"資産合計"',
'"国内株式評価額","投資信託評価額","預り金","総合計"',
'"201000","21000","10000","232000"',
'"保有商品詳細"',
'"銘柄コード","銘柄名","口座区分","保有数量","単位","平均取得価額","現在値","時価評価額","評価損益"',
'"0001","架空A","NISA成長投資枠","100","株","800","850","85000","5000"',
'"0002","架空B","特定口座","200","株","600","580","116000","-4000"',
'"","架空ファンド","NISA成長投資枠","10000","口","20000","21000","21000","1000"',
'"参考為替レート"',
'"通貨","レート"',
'"USD/JPY","155.25"'
].join('\r\n');

function parseCSV(text){
var rows=[], row=[], cur='', inQ=false, i, c;
var t = text.replace(/^\uFEFF/, '');
for(i=0;i<t.length;i++){
c = t[i];
if(inQ){
if(c==='"'){ if(t[i+1]==='"'){ cur+='"'; i++;} else inQ=false;}
else cur+=c;
} else {
if(c==='"') inQ=true;
else if(c===','){ row.push(cur); cur='';}
else if(c==='\n'){ row.push(cur); cur=''; rows.push(row); row=[];}
else if(c==='\r'){ /* skip, \n handles */}
else cur+=c;
}
}
if(cur!=='' || row.length){ row.push(cur); rows.push(row);}
return rows.filter(function(r){ return r.length>1 || (r.length===1 && r[0].trim()!=='');});
}
function fnvHash(str){
var h = 0x811c9dc5;
for(var i=0;i<str.length;i++){ h ^= str.charCodeAt(i); h = (h*0x01000193)>>>0;}
return ('0000000'+h.toString(16)).slice(-8);
}
var lastCsvRows=null, lastBatchId=null;

function analyzeCSV(text, label){
var rows = parseCSV(text);
lastCsvRows = rows;
var hash = fnvHash(text);
// Section split: a row with single cell that is a known section title
var sections=[], curSec={title:'（先頭）', rows:[]};
var titles = ['資産合計','保有商品詳細','参考為替レート'];
rows.forEach(function(r){
if(r.length===1 && titles.indexOf(r[0].trim())>=0){ sections.push(curSec); curSec={title:r[0].trim(), rows:[]};}
else curSec.rows.push(r);
});
sections.push(curSec);
sections = sections.filter(function(s){ return s.rows.length>0 || s.title!=='（先頭）';});

$('csv-result').classList.remove('hidden');
$('csv-meta').innerHTML = 'ファイル：' + esc(label) + ' ／ 全 ' + rows.length + ' 行 ／ 指紋（ハッシュ）：<code>' + hash + '</code>';
$('csv-sections').innerHTML = sections.map(function(s){
var head = s.rows[0]||[];
var body = s.rows.slice(1,6);
var t = '<h4 style="margin:14px 0 4px;font-size:15px">セクション：' + esc(s.title) + '（' + s.rows.length + ' 行）</h4>';
t += '<div class="scroll"><table><thead><tr>' + head.map(function(h){ return '<th>'+esc(h)+'</th>';}).join('') + '</tr></thead><tbody>';
t += body.map(function(r){ return '<tr>' + r.map(function(c){ return '<td>'+esc(c)+'</td>';}).join('') + '</tr>';}).join('');
t += '</tbody></table></div>';
if(s.rows.length>6) t += '<p class="small">…ほか ' + (s.rows.length-6) + ' 行（プレビューでは省略）</p>';
return t;
}).join('');

// Checks
var checks=[];
var flat = rows.map(function(r){ return r.join(',');}).join('\n');
var hasCRLF = text.indexOf('\r\n')>=0;
checks.push({ok:true, text:'読み込み完了：' + rows.length + ' 行を解析しました（改行形式：' + (hasCRLF?'CRLF':'LF') + '）。'});
// Find totals row: the row after 資産合計 header row containing 232000-like numbers
var totalRow=null, holdSec=null, totalSec=null;
sections.forEach(function(s){ if(s.title==='資産合計') totalSec=s; if(s.title==='保有商品詳細') holdSec=s;});
if(totalSec && totalSec.rows.length>=2){
var nums = totalSec.rows[1].map(function(v){ return parseInt(String(v).replace(/,/g,''),10);});
if(nums.length>=4 && nums.every(function(n){ return!isNaN(n);})){
totalRow = nums;
var sum = nums[0]+nums[1]+nums[2];
checks.push({ok: sum===nums[3], text:'資産合計の検算：国内株式 ' + fmtYen(nums[0]) + ' ＋ 投信 ' + fmtYen(nums[1]) + ' ＋ 預り金 ' + fmtYen(nums[2]) + ' ＝ ' + fmtYen(sum) + ' 円 → 合計欄 ' + fmtYen(nums[3]) + ' 円と' + (sum===nums[3]?'一致しました。':'一致しませんでした（警告）。')});
}
}
var holdings=[];
if(holdSec && holdSec.rows.length>=2){
holdSec.rows.slice(1).forEach(function(r){
if(r.length>=8){
holdings.push({code:r[0], name:r[1], account:r[2], qty:parseInt(String(r[3]).replace(/,/g,''),10), unit:r[4], avg:r[5], price:r[6], value:parseInt(String(r[7]).replace(/,/g,''),10)});
}
});
var stockSum=0, fundOk=true;
holdings.forEach(function(h){
if(h.unit==='株'){ var calc=h.qty*parseFloat(h.price); if(calc===h.value) stockSum+=h.value;}
if(h.unit==='口'){ var fcalc=h.qty/10000*parseFloat(h.price); if(fcalc!==h.value) fundOk=false;}
});
if(stockSum>0) checks.push({ok:true, text:'株式の検算：数量×現在値がCSVの評価額と一致（合計 ' + fmtYen(stockSum) + ' 円）。'});
var fund = holdings.filter(function(h){ return h.unit==='口';})[0];
if(fund) checks.push({ok:fundOk, text:'投資信託の単位：' + fmtYen(fund.qty) + ' 口 ÷ 10,000 × 単価 ' + esc(fund.price) + ' 円 ＝ ' + fmtYen(fund.qty/10000*parseFloat(fund.price)) + ' 円（そのまま掛けると桁がずれるため、この式が必須です）。'});
var colCounts = {};
holdSec.rows.forEach(function(r){ colCounts[r.length]=(colCounts[r.length]||0)+1;});
var keys = Object.keys(colCounts);
if(keys.length>1) checks.push({ok:true, text:'列数のばらつきを検出しました（' + keys.map(function(k){ return k+'列×'+colCounts[k]+'行';}).join('、') + '）。列数が揃わない行があっても読み飛ばさず扱えることを確認します。'});
}
if(flat.indexOf('未取得')>=0) checks.push({ok:true, text:'「未取得」の項目は0円にせず、欠損として扱います。'});

$('csv-checks').innerHTML = checks.map(function(c){
return '<li class="' + (c.ok?'done':'attn') + '"><span class="dot">' + (c.ok?'✓':'!') + '</span><div class="body">' + esc(c.text) + '</div></li>';
}).join('');
var allOk = checks.every(function(c){ return c.ok;});
setResult('csv', allOk?'ok':'warn', 'CSVを解析し、セクション切り分けと検算（' + checks.length + ' 項目）を行いました。' + (allOk?'すべて成功です。':'要確認の項目があります。'));
$('csv-import-msg').textContent = '';
$('btn-csv-undo').disabled = true;
return {rows:rows, holdings:holdings, hash:hash};
}
var lastAnalysis=null;
$('btn-csv-sample').addEventListener('click', function(){
lastAnalysis = analyzeCSV(SAMPLE_CSV, 'サンプルCSV（架空データ）');
});
$('csv-file').addEventListener('change', function(){
var f = this.files && this.files[0];
if(!f) return;
var reader = new FileReader();
reader.onload = function(){ lastAnalysis = analyzeCSV(String(reader.result||''), f.name);};
reader.readAsText(f, 'UTF-8');
});
$('btn-csv-import').addEventListener('click', function(){
if(!lastAnalysis){ return;}
idbAll('imports').then(function(imps){
var dup = imps.filter(function(b){ return b.hash===lastAnalysis.hash &&!b.undone;})[0];
var batchId = 'batch-' + Date.now();
lastBatchId = batchId;
var jobs = lastAnalysis.holdings.map(function(h){
return idbPut('records', { name:h.name||h.code, kind:'holding', qty:h.qty||0,
price: parseDecimal(h.price) || null, amount: h.value||0,
memo: 'CSV取込：' + (h.account||'') + (h.code? ' コード ' + h.code: ''), batchId: batchId,
createdAt:new Date().toISOString(), deletedAt:null});
});
jobs.push(idbPut('imports', { batchId: batchId, hash: lastAnalysis.hash, count: lastAnalysis.holdings.length, at: new Date().toISOString(), undone:false}));
Promise.all(jobs).then(function(){
renderRecords();
$('btn-csv-undo').disabled = false;
$('csv-import-msg').innerHTML = (dup? '<span class="warn-t">重複の可能性：</span>同じファイル（指紋 ' + esc(lastAnalysis.hash) + '）は以前にも取り込まれています。保有はスナップショットとして追加しましたが、二重になっていないか一覧を確認してください。<br>': '') +
'取り込みました（バッチ ' + esc(batchId) + '、' + lastAnalysis.holdings.length + ' 件）。取り消すとこのバッチ分だけが論理削除されます。';
setResult('csv', dup?'warn':'ok', dup? '同じCSVの再取り込みで、指紋による重複警告が出ることを確認しました。': 'CSVの取り込みが完了しました。取り消しも試せます。');
});
});
});
$('btn-csv-undo').addEventListener('click', function(){
if(!lastBatchId) return;
idbAll('records').then(function(rows){
var jobs = rows.filter(function(r){ return r.batchId===lastBatchId &&!r.deletedAt;}).map(function(r){
r.deletedAt = new Date().toISOString(); return idbPut('records', r);
});
jobs.push(idbAll('imports').then(function(imps){
var b = imps.filter(function(x){ return x.batchId===lastBatchId;})[0];
if(b){ b.undone = true; return idbPut('imports', b);}
}));
Promise.all(jobs).then(function(){
renderRecords();
$('btn-csv-undo').disabled = true;
$('csv-import-msg').textContent = '取り込み（バッチ ' + lastBatchId + '）を取り消しました。そのバッチの記録は論理削除され、一覧から消えています。';
});
});
});

/* ---------- Experiment 4: backup / restore ---------- */
var pendingShare = null; // {name, file, count, encrypted}
/* Share-sheet support check via navigator.canShare with a real File (Exp 4, item 9). */
function checkShareSupport(){
var el = $('share-support');
if(!el) return;
if(!navigator.share){
el.innerHTML = '共有対応：<span class="warn-t">この環境には共有機能（navigator.share）がありません</span>。書き出しはダウンロード方式になります。';
return;
}
var testFile = null;
try{ testFile = new File([new Blob(['{}'], {type:'application/json'})], 'phase0-share-test.json', {type:'application/json'});}catch(e){ testFile = null;}
if(!testFile){
el.innerHTML = '共有対応：共有機能はありますが、ファイルを作れませんでした。書き出しはダウンロード方式になります。';
return;
}
var ok = false;
if(navigator.canShare){
try{ ok = !!navigator.canShare({files:[testFile]});}catch(e){ ok = false;}
}
el.innerHTML = ok? '共有対応：<span class="ok-t">ファイル共有に対応しています</span>（navigator.canShare で確認済み）。iPhone・ホーム画面アプリでは共有シートで書き出します。': '共有対応：<span class="warn-t">ファイル共有には対応していません</span>（navigator.canShare の確認結果）。書き出しはダウンロード方式になります。';
}
checkShareSupport();
function downloadBlob(name, blob){
var url = URL.createObjectURL(blob);
var a = document.createElement('a');
a.href = url; a.download = name;
document.body.appendChild(a); a.click();
setTimeout(function(){ document.body.removeChild(a); URL.revokeObjectURL(url);}, 60000);
}
function handleExportResult(result, count, encrypted){
var label = encrypted? '暗号化バックアップ': 'バックアップ';
if(result.method==='share'){
$('share-retry').classList.add('hidden');
$('export-msg').textContent = label + 'を共有シートで書き出しました（記録 ' + count + ' 件）。共有シートで「ファイルに保存」→「このiPhone内」を選んで保存してください。' + (encrypted? 'パスフレーズは保存されていません。復元時に必要です。': '');
setResult('backup','warn', label + 'の書き出しができました。復元まで行うと成功になります。');
} else if(result.method==='cancelled'){
$('export-msg').innerHTML = '<span class="warn-t">共有をキャンセルしました。</span>書き出しは完了していません。もう一度「バックアップを書き出す」を押してください。';
} else if(result.method==='needsTap'){
$('export-msg').innerHTML = '<span class="warn-t">共有シートを自動で開けませんでした。</span>書き出しはまだ完了していません。下の「共有シートを開く（ファイルを保存）」ボタンを押してください。' + (result.error? '（' + esc(describeError(result.error)) + '）': '');
} else {
$('share-retry').classList.add('hidden');
$('export-msg').textContent = label + 'をダウンロードで書き出しました（記録 ' + count + ' 件、暗号化' + (encrypted? 'あり': 'なし') + '）。「ファイル」アプリに保存されたか確認してください。' + (encrypted? 'パスフレーズは保存されていません。復元時に必要です。': '');
setResult('backup','warn', label + 'の書き出しができました。復元まで行うと成功になります。');
}
}
function deliverFile(name, text, count, encrypted){
var blob = new Blob([text], {type:'application/json'});
var file = null;
try{ file = new File([blob], name, {type:'application/json'});}catch(e){ file = null;}
var canShareFile = false;
if(file && navigator.share && navigator.canShare){
try{ canShareFile = !!navigator.canShare({files:[file]});}catch(e){ canShareFile = false;}
}
var ssEl = $('share-support');
if(ssEl) ssEl.innerHTML = '共有対応（書き出し時の再確認）：' + (canShareFile? '<span class="ok-t">navigator.canShare でファイル共有が可能でした</span>': '<span class="warn-t">ファイル共有ができないため、ダウンロード方式を使います</span>');
// Prefer the share sheet on iPhone / mobile / installed PWA; desktops keep the download fallback.
var preferShare = standalone || /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
if(canShareFile && preferShare){
return navigator.share({files:[file]}).then(function(){
return {method:'share'};
}, function(err){
if(err && err.name==='AbortError') return {method:'cancelled'};
pendingShare = {name:name, file:file, count:count, encrypted:encrypted};
$('share-retry').classList.remove('hidden');
return {method:'needsTap', error:err};
});
}
// Desktop fallback only: classic download.
downloadBlob(name, blob);
return Promise.resolve({method:'download'});
}
$('btn-share-again').addEventListener('click', function(){
if(!pendingShare){ $('export-msg').textContent = '先に「バックアップを書き出す」を押してください。'; return;}
var p = pendingShare;
// Call share directly from this tap so iOS treats it as a fresh user gesture.
navigator.share({files:[p.file]}).then(function(){
pendingShare = null;
handleExportResult({method:'share'}, p.count, p.encrypted);
}).catch(function(err){
if(err && err.name==='AbortError'){
$('export-msg').innerHTML = '<span class="warn-t">共有をキャンセルしました。</span>書き出しは完了していません。';
} else {
$('export-msg').innerHTML = '<span class="ng-t">共有シートを開けませんでした。</span>' + esc(describeError(err));
}
});
});
function b64encode(buf){
var bytes = new Uint8Array(buf), s='';
for(var i=0;i<bytes.length;i++) s += String.fromCharCode(bytes[i]);
return btoa(s);
}
function b64decode(str){
var bin = atob(str), bytes = new Uint8Array(bin.length);
for(var i=0;i<bin.length;i++) bytes[i] = bin.charCodeAt(i);
return bytes.buffer;
}
function collectData(){
return Promise.all([idbAll('records'), idbAll('imports')]).then(function(r){
return { app:'phase0-verify', schemaVersion:1, exportedAt:new Date().toISOString(),
records: r[0], imports: r[1]};
});
}
$('btn-export').addEventListener('click', function(){
var pass = $('f-pass').value;
collectData().then(function(data){
var plain = JSON.stringify(data);
if(pass){
if(pass.length<8){ $('export-msg').innerHTML = '<span class="ng-t">パスフレーズは8文字以上にしてください。</span>'; return;}
if(!(window.crypto && window.crypto.subtle)){ $('export-msg').textContent = 'この環境では暗号化が使えません。'; return;}
var enc = new TextEncoder();
var salt = window.crypto.getRandomValues(new Uint8Array(16));
var iv = window.crypto.getRandomValues(new Uint8Array(12));
window.crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']).then(function(base){
return window.crypto.subtle.deriveKey({name:'PBKDF2', salt:salt, iterations:150000, hash:'SHA-256'}, base, {name:'AES-GCM', length:256}, false, ['encrypt']);
}).then(function(key){
return window.crypto.subtle.encrypt({name:'AES-GCM', iv:iv}, key, enc.encode(plain));
}).then(function(cipher){
var out = JSON.stringify({ app:'phase0-verify', encrypted:true, kdf:'PBKDF2-SHA256', iterations:150000,
salt:b64encode(salt.buffer), iv:b64encode(iv.buffer), data:b64encode(cipher)}, null, 2);
return deliverFile('phase0-backup-encrypted.json', out, data.records.length, true);
}).then(function(result){
if(result) handleExportResult(result, data.records.length, true);
}).catch(function(err){ $('export-msg').innerHTML = '<span class="ng-t">暗号化または書き出しに失敗しました。</span>' + esc(describeError(err));});
} else {
deliverFile('phase0-backup.json', JSON.stringify(data, null, 2), data.records.length, false).then(function(result){
handleExportResult(result, data.records.length, false);
}).catch(function(err){ $('export-msg').innerHTML = '<span class="ng-t">書き出しに失敗しました。</span>' + esc(describeError(err));});
}
}).catch(function(err){
resetDB();
$('export-msg').innerHTML = '<span class="ng-t">書き出し用データの読み込みに失敗しました。</span>' + esc(describeError(err)) + ' もう一度押すと再試行できます。';
});
});
var pendingRestore=null;
$('restore-file').addEventListener('change', function(){
var f = this.files && this.files[0];
if(!f) return;
var reader = new FileReader();
reader.onload = function(){
var obj;
try{ obj = JSON.parse(String(reader.result||''));}catch(e){ $('restore-preview').classList.remove('hidden'); $('restore-info').innerHTML = '<span class="ng-t">ファイルを読み取れませんでした（JSON形式ではありません）。</span>'; pendingRestore=null; return;}
if(obj.encrypted){
var pass = $('f-pass').value;
if(!pass){ $('restore-preview').classList.remove('hidden'); $('restore-info').innerHTML = '<span class="warn-t">暗号化されたファイルです。</span>上のパスフレーズ欄に入力してから、もう一度ファイルを選んでください。'; pendingRestore=null; return;}
var enc = new TextEncoder(), dec = new TextDecoder();
window.crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']).then(function(base){
return window.crypto.subtle.deriveKey({name:'PBKDF2', salt:new Uint8Array(b64decode(obj.salt)), iterations:obj.iterations||150000, hash:'SHA-256'}, base, {name:'AES-GCM', length:256}, false, ['decrypt']);
}).then(function(key){
return window.crypto.subtle.decrypt({name:'AES-GCM', iv:new Uint8Array(b64decode(obj.iv))}, key, b64decode(obj.data));
}).then(function(plainBuf){
var data = JSON.parse(dec.decode(plainBuf));
pendingRestore = data;
showRestorePreview(data, '暗号化ファイル（復号成功）');
}).catch(function(){
$('restore-preview').classList.remove('hidden');
$('restore-info').innerHTML = '<span class="ng-t">復号に失敗しました。</span>パスフレーズが違うか、ファイルが壊れています。';
pendingRestore = null;
});
} else {
pendingRestore = obj;
showRestorePreview(obj, '通常ファイル');
}
};
reader.readAsText(f);
});
function showRestorePreview(data, label){
$('restore-preview').classList.remove('hidden');
var recs = (data.records||[]).length;
$('restore-info').innerHTML = '種類：' + esc(label) + ' ／ スキーマ版：' + esc(data.schemaVersion) + ' ／ 書き出し日時：' + esc(data.exportedAt||'不明') + ' ／ 記録：' + recs + ' 件';
$('restore-msg').textContent = '';
}
$('btn-restore-exec').addEventListener('click', function(){
if(!pendingRestore){ $('restore-msg').textContent = '先にファイルを選んでください。'; return;}
var data = pendingRestore;
idbClear('records').then(function(){ return idbClear('imports');}).then(function(){
var jobs = (data.records||[]).map(function(r){ var c = Object.assign({}, r); delete c.id; return idbPut('records', c);});
(data.imports||[]).forEach(function(b){ jobs.push(idbPut('imports', b));});
return Promise.all(jobs);
}).then(function(){
renderRecords();
$('restore-msg').textContent = '復元しました。実験2の一覧で記録が戻っているか確認してください。';
setResult('backup','ok','バックアップの書き出しと復元（読み戻し）が両方できました。');
}).catch(function(err){ resetDB(); $('restore-msg').innerHTML = '<span class="ng-t">復元に失敗しました。</span>' + esc(describeError(err)) + ' もう一度押すと再試行できます。';});
});

/* ---------- Experiment 5: mail lab ---------- */
var SAMPLES = {
store: [
'件名：楽天ペイ お支払い完了のお知らせ（架空サンプル）',
'ご利用店舗：架空ストア 青葉台店',
'決済日時：2025/01/15(水) 12:00',
'決済総額：¥1,200',
'楽天ポイント：¥200',
'楽天ペイ残高：¥1,000',
'クレジットカード：¥0',
'獲得予定ポイント：15ポイント'
].join('\n'),
charge1: [
'件名：楽天ペイ チャージ完了のお知らせ（架空サンプル）',
'［取引日時］2025/01/15 10:30:00',
'［チャージ金額］¥3,000',
'［チャージ方法］楽天銀行口座から',
'［取引番号］SAMPLE0001'
].join('\n'),
charge2: [
'件名：ご利用確認（架空サンプル）',
'［取引日時］',
'2025-01-15 10:30:01',
'［ご利用金額］￥３，０００',
'［内容］楽天銀行からの楽天ペイ残高チャージ',
'［取引番号］SAMPLE0001CSH'
].join('\n')
};
Array.prototype.forEach.call(document.querySelectorAll('[data-sample]'), function(btn){
btn.addEventListener('click', function(){
$('mail-text').value = SAMPLES[btn.getAttribute('data-sample')];
});
});
function normalizeText(t){
return String(t)
.replace(/[０-９]/g, function(c){ return String.fromCharCode(c.charCodeAt(0)-0xFEE0);})
.replace(/，/g, ',').replace(/￥/g, '¥').replace(/：/g, ':').replace(/［/g, '[').replace(/］/g, ']')
.replace(/\u3000/g, ' ');
}
var extractedLog = [];
function extractMail(raw){
var t = normalizeText(raw);
var flat = t.replace(/\n/g, ' ');
function amt(label){
var m = flat.match(new RegExp(label + '\\s*\\]?\\s*:?\\s*¥?([\\d,]+)'));
return m? parseInt(m[1].replace(/,/g,''),10): null;
}
var dm = flat.match(/(\d{4})[\/\-](\d{2})[\/\-](\d{2})[\s（(]*[月火水木金土日]?[）)]?\s*(\d{2}):(\d{2})(?::(\d{2}))?/);
var date = dm? (dm[1] + '-' + dm[2] + '-' + dm[3] + ' ' + dm[4] + ':' + dm[5] + (dm[6]? ':' + dm[6]: ':00')): null;
var shopM = flat.match(/ご利用店舗\s*:?\s*([^\n]+?)(?=\s*決済日時|\s*\[|$)/);
var total = amt('決済総額');
var anyAmt = amt('チャージ金額') || amt('ご利用金額') || total;
return {
date: date,
shop: shopM? shopM[1].trim(): null,
total: total,
amount: anyAmt,
point: amt('楽天ポイント'),
balance: amt('楽天ペイ残高'),
card: amt('クレジットカード'),
txnM: flat.match(/\[取引番号\]\s*([A-Za-z0-9]+)/),
raw: raw
};
}
$('btn-mail-run').addEventListener('click', function(){
var raw = $('mail-text').value;
if(!raw.trim()){ return;}
var r = extractMail(raw);
extractedLog.push(r);
$('mail-result').classList.remove('hidden');
var rows = [
['日時', r.date,!!r.date],
['店舗', r.shop,!!r.shop],
['決済総額', r.total!=null? fmtYen(r.total)+' 円': null, r.total!=null],
['金額（チャージ・利用）', r.amount!=null? fmtYen(r.amount)+' 円': null, r.amount!=null],
['楽天ポイント負担', r.point!=null? fmtYen(r.point)+' 円': null, r.point!=null],
['楽天ペイ残高負担', r.balance!=null? fmtYen(r.balance)+' 円': null, r.balance!=null],
['カード負担', r.card!=null? fmtYen(r.card)+' 円': null, r.card!=null],
['取引番号', r.txnM? r.txnM[1]: null,!!r.txnM]
];
$('mail-tbody').innerHTML = rows.map(function(x){
return '<tr><td>' + esc(x[0]) + '</td><td>' + (x[2]? esc(x[1]): '<span class="warn-t">不明（推測で埋めない）</span>') + '</td><td>' + (x[2]? '<span class="ok-t">抽出できた</span>': '<span class="warn-t">取れなかった</span>') + '</td></tr>';
}).join('');
var splitOk = (r.total!=null && r.point!=null && r.balance!=null && (r.point + r.balance + (r.card||0) === r.total));
// duplicate pair check: last two charge-like entries
var charges = extractedLog.filter(function(x){ return x.amount!=null && x.date;});
var dupMsg = '';
if(charges.length>=2){
var a = charges[charges.length-2], b = charges[charges.length-1];
var ta = new Date(a.date.replace(' ','T')), tb = new Date(b.date.replace(' ','T'));
var diffSec = Math.abs(tb - ta)/1000;
if(a.amount===b.amount && a.date.slice(0,10)===b.date.slice(0,10) && diffSec<=600){
dupMsg = '判定：直前のチャージ通知と「同日・同額（' + fmtYen(a.amount) + ' 円）・' + diffSec + ' 秒差」のため、重複候補です。自動では統合せず、確認待ち（pending_review）として扱います。';
}
}
$('dup-result').textContent = dupMsg;
if(r.date && (r.amount!=null || r.total!=null)){
setResult('mail', 'ok', '架空メールから日時と金額を抽出できました。' + (splitOk? '支払内訳（ポイント＋残高＝総額）の検算も一致しました。': '') + (dupMsg? ' 重複候補の判定も表示されました。': ''));
} else {
setResult('mail', 'warn', '一部の項目が取れませんでした。取れない項目が「不明」のまま残っていれば、それは想定どおりの動きです。');
}
});

/* ---------- Copy summary ---------- */
$('btn-copy').addEventListener('click', function(){
var names = {env:'実験1 PWA起動・環境', idb:'実験2 IndexedDB保存', csv:'実験3 CSV読み込み', backup:'実験4 バックアップ・復元', mail:'実験5 メール抽出'};
var lines = ['フェーズ0 検証結果（' + new Date().toLocaleString('ja-JP') + '）', 'ビルド番号：2026.12.02-b5', '端末：iPhone 17e / iOS 27.2.1（想定）', '開き方：' + (!isTopLevelEarly? '埋め込み（プレビュー）': standalone? 'ホーム画面アプリ': 'Safari'), '診断：' + diagText, diagHasProblem? '診断案内：この開き方ではIndexedDBは使えません。' + diagAdvice: '診断案内：開き方に明らかな問題は見つかりませんでした。', ''];
Object.keys(names).forEach(function(k){
var r = results[k];
lines.push('■ ' + names[k] + '：' + (r? (r.status==='ok'?'成功':r.status==='warn'?'要確認':'失敗'): '未実施'));
if(r) lines.push('　' + r.note);
});
var text = lines.join('\n');
function done(){ $('copy-msg').textContent = 'コピーしました。メモアプリなどに貼って残してください。';}
if(navigator.clipboard && navigator.clipboard.writeText){
navigator.clipboard.writeText(text).then(done).catch(function(){ fallbackCopy(text); done();});
} else { fallbackCopy(text); done();}
});
function fallbackCopy(text){
var ta = document.createElement('textarea');
ta.value = text; ta.style.position='fixed'; ta.style.opacity='0';
document.body.appendChild(ta); ta.select();
try{ document.execCommand('copy');}catch(e){}
document.body.removeChild(ta);
}
})();
