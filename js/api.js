var DrugAPI = (function () {
var LOC_MAIN = 'MAIN';
var LOC_EXT = 'EXT';
var LOC_LABEL = { MAIN: 'คลังหลัก', EXT: 'คลังยาภายนอก' };
var EXT_EDIT_BLOCKED_ = 'เบิกออกจากคลังภายนอกไปแล้ว แก้ไขใบนี้ไม่ได้';
var HISTORY_FROM_DATE_ = '2026-09-01';

var CATEGORIES = [
  'ยาเม็ด',
  'ยาสมุนไพร',
  'ยาน้ำ',
  'ยาฉีด',
  'ยาใช้ภายนอก',
  'ยาฉุกเฉิน',
  'ยาส่งต่อผู้ป่วยต่อเนื่อง',
  'เวชภัณฑ์ที่มิใช่ยา',
  'ยาแพทย์ออกหน่วย',
  'วัสดุทางการแพทย์',
  'วัคซีน'
];

var SHEET_DEFS = {
  Settings: ['key', 'value'],
  Items: ['id', 'code', 'name', 'form', 'category', 'valueCategory', 'packSize', 'unit', 'unitPrice', 'yearQuota', 'lowStock', 'active', 'notes'],
  Stock: ['id', 'itemId', 'location', 'qty', 'unitPrice', 'packSize', 'expiry', 'lotNote'],
  Receipts: ['id', 'number', 'date', 'source', 'kind', 'notes', 'totalValue', 'createdAt'],
  ReceiptLines: ['id', 'receiptId', 'itemId', 'qtyText', 'qty', 'unitPrice', 'amount', 'packSize', 'expiry', 'requestedQty', 'approvedQty', 'notes'],
  Transfers: ['id', 'date', 'notes', 'totalQty', 'totalValue', 'createdAt', 'location'],
  TransferLines: ['id', 'transferId', 'itemId', 'stockId', 'qty', 'unitPrice', 'amount', 'expiry'],
  ExtReceipts: ['id', 'date', 'notes', 'totalQty', 'totalValue', 'createdAt'],
  ExtReceiptLines: ['id', 'extReceiptId', 'itemId', 'fromStockId', 'toStockId', 'qty', 'unitPrice', 'amount', 'expiry', 'packSize', 'name', 'qtyUnit', 'packQty', 'unitsPerPack'],
  Adjustments: ['id', 'date', 'type', 'location', 'notes', 'totalValue', 'createdAt'],
  AdjustmentLines: ['id', 'adjustmentId', 'itemId', 'stockId', 'qty', 'unitPrice', 'amount', 'expiry'],
  Movements: ['id', 'date', 'type', 'location', 'itemId', 'stockId', 'qtyChange', 'unitPrice', 'amount', 'refId', 'notes'],
  MonthlyRequests: ['monthKey', 'itemId', 'qty'],
  ClimateLogs: ['id', 'date', 'slot', 'temperature', 'humidity', 'recordedBy', 'recordedAt', 'notes'],
  Seq: ['name', 'n']
};

var SEQ_CACHE_ = null;
var SETTINGS_CACHE_ = null;
var SETTINGS_DIRTY_ = false;
var ITEMS_INDEX_CACHE_ = null;
var STOCK_VIEW_CACHE_ = {};

function invalidateStockCaches_() {
  ITEMS_INDEX_CACHE_ = null;
  STOCK_VIEW_CACHE_ = {};
}

function resetCaches_() {
  SEQ_CACHE_ = null;
  SETTINGS_CACHE_ = null;
  SETTINGS_DIRTY_ = false;
  invalidateStockCaches_();
}

function getItemsIndex_() {
  if (!ITEMS_INDEX_CACHE_) ITEMS_INDEX_CACHE_ = indexById_(readObjects_('Items'));
  return ITEMS_INDEX_CACHE_;
}

function getItemLowStockThreshold_(it, settings) {
  settings = settings || readSettings_();
  var custom = num_(it.lowStock);
  if (custom > 0) return custom;
  var def = num_(settings.defaultLowStock);
  return def > 0 ? def : 10;
}

function enrichStockRow_(s, items, settings) {
  settings = settings || readSettings_();
  var it = items[s.itemId] || {};
  return Object.assign({}, s, {
    name: it.name || '',
    category: it.category || '',
    form: it.form || '',
    packSize: preferSpacedPack_(String(s.packSize || it.packSize || '')),
    amount: round2_(num_(s.qty) * num_(s.unitPrice)),
    locationLabel: LOC_LABEL[s.location] || s.location,
    expiryLabel: formatDate_(s.expiry),
    nearExpiry: isNearExpiry_(s.expiry, settings),
    lowStockThreshold: stockLowThreshold_(s, it, settings)
  });
}

function stockLowThreshold_(s, it, settings) {
  var base = getItemLowStockThreshold_(it, settings);
  if (!s || s.location !== LOC_EXT || packKey_(s.packSize) !== packKey_('เม็ด')) return base;
  var units = unitsPerPack_(it && it.packSize);
  if (!(units > 1)) return base;
  return base * units;
}

function normalizeLoc_(loc) {
  return loc === LOC_EXT ? LOC_EXT : LOC_MAIN;
}

function stockMissMsg_(loc) {
  return loc === LOC_EXT ? 'ไม่พบสต็อกคลังภายนอก' : 'ไม่พบสต็อกคลังหลัก';
}

function transferLocation_(tr) {
  return normalizeLoc_(tr && tr.location);
}

function resolveTransferLocation_(tr, moves) {
  if (tr && tr.location) return normalizeLoc_(tr.location);
  if (tr && moves) {
    for (var i = 0; i < moves.length; i++) {
      var m = moves[i];
      if (m.refId === tr.id && m.type === 'ISSUE' && m.location === LOC_EXT) return LOC_EXT;
    }
  }
  return LOC_MAIN;
}

function reportLocation_(p) {
  return p && p.location === LOC_EXT ? LOC_EXT : LOC_MAIN;
}

function calcMainStockValue_(stock) {
  var total = 0;
  (stock || []).forEach(function (s) {
    if (s.location !== LOC_MAIN) return;
    var q = num_(s.qty);
    if (q <= 0) return;
    total += round2_(q * num_(s.unitPrice));
  });
  return round2_(total);
}

function sortStockRows_(rows) {
  rows.sort(function (a, b) {
    var ae = a.expiry || '9999-99-99';
    var be = b.expiry || '9999-99-99';
    return String(a.name).localeCompare(String(b.name), 'th') ||
      String(a.packSize || '').localeCompare(String(b.packSize || ''), 'th') ||
      ae.localeCompare(be) ||
      String(a.category).localeCompare(String(b.category), 'th');
  });
  return rows;
}

function markFefoRecommend_(rows) {
  var earliest = {};
  rows.forEach(function (s) {
    if (!s.expiry) return;
    if (!earliest[s.itemId] || s.expiry < earliest[s.itemId]) earliest[s.itemId] = s.expiry;
  });
  rows.forEach(function (s) {
    s.fefoRecommend = !!(s.expiry && earliest[s.itemId] === s.expiry);
  });
  return rows;
}

function callApi(name, payload) {
  ensureDb_();
  var fns = {
    bootstrap: apiBootstrap_,
    saveSettings: apiSaveSettings_,
    saveOptionLists: apiSaveOptionLists_,
    saveItem: apiSaveItem_,
    deleteItem: apiDeleteItem_,
    saveLowStockSettings: apiSaveLowStockSettings_,
    saveStockLots: apiSaveStockLots_,
    listItems: apiListItems_,
    listStock: apiListStock_,
    listStockAll: apiListStockAll_,
    saveReceipt: apiSaveReceipt_,
    listReceipts: apiListReceipts_,
    getReceipt: apiGetReceipt_,
    saveTransfer: apiSaveTransfer_,
    listTransfers: apiListTransfers_,
    getTransfer: apiGetTransfer_,
    deleteTransfer: apiDeleteTransfer_,
    saveExtReceipt: apiSaveExtReceipt_,
    listExtReceipts: apiListExtReceipts_,
    getExtReceipt: apiGetExtReceipt_,
    deleteExtReceipt: apiDeleteExtReceipt_,
    saveExtOpening: apiSaveExtOpening_,
    listExtOpenings: apiListExtOpenings_,
    deleteExtOpening: apiDeleteExtOpening_,
    monthReport: apiMonthReport_,
    moneyReport: apiMoneyReport_,
    itemTrendReport: apiItemTrendReport_,
    importSeed: apiImportSeed_,
    parseQty: function (p) { return parseQty_(p && p.text); },
    searchItems: apiSearchItems_,
    login: apiLogin_,
    listUsers: apiListUsers_,
    addUser: apiAddUser_,
    removeUser: apiRemoveUser_,
    listClimateLogs: apiListClimateLogs_,
    saveClimateLog: apiSaveClimateLog_,
    deleteClimateLog: apiDeleteClimateLog_,
    climateReport: apiClimateReport_
  };
  if (!fns[name]) throw new Error('ไม่พบคำสั่ง: ' + name);
  var result = fns[name](payload || {});
  flushSeq_();
  flushSettings_();
  return result;
}

function parseJsonList_(raw) {
  try {
    if (!raw) return null;
    var arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(arr) ? arr.map(function (x) { return String(x || '').trim(); }).filter(Boolean) : null;
  } catch (e) {
    return null;
  }
}

function listCategories_() {
  var custom = parseJsonList_(readSettings_().listCategories);
  return custom && custom.length ? custom : CATEGORIES.slice();
}

var DEFAULT_RECEIPT_KINDS_ = ['ยา', 'เวชภัณฑ์'];

function listReceiptKinds_() {
  var custom = parseJsonList_(readSettings_().listReceiptKinds);
  return custom && custom.length ? custom : DEFAULT_RECEIPT_KINDS_.slice();
}

function apiSaveOptionLists_(p) {
  if (p.categories) setSetting_('listCategories', JSON.stringify(p.categories));
  if (p.packSizes) setSetting_('listPackSizes', JSON.stringify(p.packSizes));
  if (p.forms) setSetting_('listForms', JSON.stringify(p.forms));
  if (p.receiptKinds && p.receiptKinds.length) setSetting_('listReceiptKinds', JSON.stringify(p.receiptKinds));
  return {
    ok: true,
    categories: listCategories_(),
    packSizes: parseJsonList_(readSettings_().listPackSizes) || [],
    forms: parseJsonList_(readSettings_().listForms) || [],
    receiptKinds: listReceiptKinds_()
  };
}

function apiBootstrap_() {
  var settings = readSettings_();
  var items = normalizeItemPacks_(readObjects_('Items'), false);
  var stock = readObjects_('Stock').filter(function (s) {
    return num_(s.qty) > 0 && (s.location === LOC_MAIN || s.location === LOC_EXT);
  });
  var receipts = filterHistoryDocs_(readObjects_('Receipts'));
  var allMoves = readObjects_('Movements');
  var transfers = filterHistoryDocs_(readObjects_('Transfers')).filter(function (t) {
    return resolveTransferLocation_(t, allMoves) === LOC_MAIN;
  });
  var dash = buildDashboard_(items, stock, receipts, transfers);
  return {
    settings: settings,
    categories: listCategories_(),
    packSizes: parseJsonList_(settings.listPackSizes) || [],
    forms: parseJsonList_(settings.listForms) || [],
    receiptKinds: listReceiptKinds_(),
    locations: LOC_LABEL,
    itemCount: items.filter(function (i) { return i.active !== '0'; }).length,
    imported: String(settings.imported) === '1',
    storageMode: (typeof RemoteDB !== 'undefined' && RemoteDB.enabled()) ? 'gas' : 'local',
    dashboard: dash,
    recentReceipts: receipts.slice(-8).reverse(),
    recentTransfers: transfers.slice(-8).reverse()
  };
}

function apiSaveSettings_(p) {
  var keys = [
    'unitName', 'unitSub',
    'approverName', 'approverPosition',
    'requesterName', 'requesterPosition',
    'receiverName', 'receiverPosition',
    'issuerName', 'issuerPosition',
    'gasWebAppUrl',
    'logoDataUrl',
    'historyFromDate',
    'climateWeekendAlert'
  ];
  keys.forEach(function (k) {
    if (p[k] !== undefined) setSetting_(k, String(p[k]));
  });
  return { ok: true, settings: readSettings_() };
}

function sha256hex_(ascii) {
  function rr(v, n) { return (v >>> n) | (v << (32 - n)); }
  var maxWord = Math.pow(2, 32);
  var i, j;
  var result = '';
  var words = [];
  var asciiBitLength = ascii.length * 8;
  var hash = [];
  var k = [];
  var isComposite = {};
  var primeCounter = 0;
  for (var candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (i = 0; i < 313; i += candidate) isComposite[i] = candidate;
      hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
    }
  }
  ascii += '\x80';
  while (ascii.length % 64 - 56) ascii += '\x00';
  for (i = 0; i < ascii.length; i++) {
    j = ascii.charCodeAt(i);
    if (j >> 8) return '';
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = (asciiBitLength / maxWord) | 0;
  words[words.length] = asciiBitLength;
  for (j = 0; j < words.length;) {
    var w = words.slice(j, j += 16);
    var oldHash = hash.slice();
    hash = hash.slice(0, 8);
    for (i = 0; i < 64; i++) {
      var w15 = w[i - 15], w2 = w[i - 2];
      var a = hash[0], e = hash[4];
      var temp1 = hash[7]
        + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25))
        + ((e & hash[5]) ^ ((~e) & hash[6]))
        + k[i]
        + (w[i] = (i < 16) ? w[i] : (
          w[i - 16] + (rr(w15, 7) ^ rr(w15, 18) ^ (w15 >>> 3)) + w[i - 7] + (rr(w2, 17) ^ rr(w2, 19) ^ (w2 >>> 10))
        ) | 0);
      var temp2 = (rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash = [(temp1 + temp2) | 0].concat(hash);
      hash[4] = (hash[4] + temp1) | 0;
    }
    for (i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
  }
  for (i = 0; i < 8; i++) {
    for (j = 3; j + 1; j--) {
      var b = (hash[i] >> (j * 8)) & 255;
      result += (b < 16 ? '0' : '') + b.toString(16);
    }
  }
  return result;
}

function utf8Bytes_(s) {
  return unescape(encodeURIComponent(String(s || '')));
}

function hashPassword_(password, salt) {
  return sha256hex_(utf8Bytes_(String(salt || '') + '\n' + String(password || '')));
}

function randomSalt_() {
  var s = '';
  for (var i = 0; i < 16; i++) s += ('0' + Math.floor(Math.random() * 256).toString(16)).slice(-2);
  return s;
}

function parseUserRecords_(settings) {
  var fallback = [{ username: 'Napatsorn', salt: '', passHash: '' }];
  try {
    var raw = settings.loginUsers;
    if (!raw) return fallback;
    var arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (typeof arr === 'string') {
      try { arr = JSON.parse(arr); } catch (e2) { arr = [arr]; }
    }
    if (!Array.isArray(arr)) return fallback;
    var out = [];
    arr.forEach(function (u) {
      if (u && typeof u === 'object') {
        var name = String(u.username || u.u || '').trim();
        if (!name) return;
        out.push({
          username: name,
          salt: String(u.salt || u.s || ''),
          passHash: String(u.passHash || u.h || '')
        });
      } else {
        var n = String(u || '').trim();
        if (n) out.push({ username: n, salt: '', passHash: '' });
      }
    });
    return out.length ? out : fallback;
  } catch (e) {
    return fallback;
  }
}

function parseUsers_(settings) {
  return parseUserRecords_(settings).map(function (u) { return u.username; });
}

function writeUserRecords_(rows) {
  setSetting_('loginUsers', JSON.stringify((rows || []).map(function (u) {
    return { username: u.username, salt: u.salt || '', passHash: u.passHash || '' };
  })));
}

function userPublicList_(rows) {
  return (rows || []).map(function (u) {
    return { username: u.username, hasPassword: !!u.passHash };
  });
}

function apiListUsers_() {
  return { users: userPublicList_(parseUserRecords_(readSettings_())) };
}

function apiLogin_(p) {
  var name = String(p.username || '').trim();
  var pass = String(p.password || '');
  if (!name) throw new Error('กรุณาใส่ Username');
  var rows = parseUserRecords_(readSettings_());
  var rec = null;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].username).toLowerCase() === name.toLowerCase()) {
      rec = rows[i];
      break;
    }
  }
  if (!rec) throw new Error('Username ไม่ถูกต้อง');
  if (!rec.passHash) {
    if (pass.length < 4) throw new Error('ผู้ใช้นี้ยังไม่มีรหัสผ่าน — ตั้งรหัสอย่างน้อย 4 ตัว');
    rec.salt = randomSalt_();
    rec.passHash = hashPassword_(pass, rec.salt);
    writeUserRecords_(rows);
  } else if (hashPassword_(pass, rec.salt) !== rec.passHash) {
    throw new Error('รหัสผ่านไม่ถูกต้อง');
  }
  setSetting_('lastLoginUser', rec.username);
  return { ok: true, username: rec.username };
}

function apiAddUser_(p) {
  var name = String(p.username || '').trim().replace(/\s+/g, ' ');
  var pass = String(p.password || '');
  if (!name) throw new Error('กรุณาใส่ Username');
  if (name.length < 2) throw new Error('Username สั้นเกินไป');
  if (pass.length < 4) throw new Error('รหัสผ่านอย่างน้อย 4 ตัว');
  var rows = parseUserRecords_(readSettings_());
  if (rows.some(function (u) { return String(u.username).toLowerCase() === name.toLowerCase(); })) {
    throw new Error('มี Username นี้แล้ว');
  }
  var salt = randomSalt_();
  rows.push({ username: name, salt: salt, passHash: hashPassword_(pass, salt) });
  writeUserRecords_(rows);
  return { ok: true, users: userPublicList_(rows) };
}

function apiRemoveUser_(p) {
  var name = String(p.username || '').trim();
  var rows = parseUserRecords_(readSettings_()).filter(function (u) {
    return String(u.username).toLowerCase() !== name.toLowerCase();
  });
  if (!rows.length) throw new Error('ต้องมีผู้ใช้อย่างน้อย 1 คน');
  writeUserRecords_(rows);
  return { ok: true, users: userPublicList_(rows) };
}

function apiListItems_() {
  var items = normalizeItemPacks_(readObjects_('Items'), false);
  var itemMap = indexById_(items);
  var stock = readObjects_('Stock').filter(function (s) {
    return s.location === LOC_MAIN && num_(s.qty) > 0;
  });
  var byItem = {};
  stock.forEach(function (s) {
    if (!byItem[s.itemId]) byItem[s.itemId] = [];
    var it = itemMap[s.itemId] || {};
    byItem[s.itemId].push({
      stockId: s.id,
      qty: round4_(num_(s.qty)),
      unitPrice: num_(s.unitPrice),
      packSize: preferSpacedPack_(String(s.packSize || it.packSize || '')),
      expiry: s.expiry || '',
      expiryLabel: formatDate_(s.expiry),
      nearExpiry: isNearExpiry_(s.expiry, readSettings_()),
      amount: round2_(num_(s.qty) * num_(s.unitPrice))
    });
  });
  Object.keys(byItem).forEach(function (id) {
    byItem[id].sort(function (a, b) {
      return String(a.expiry || '9999-99-99').localeCompare(String(b.expiry || '9999-99-99'));
    });
  });
  var enriched = items.map(function (it) {
    var lots = byItem[it.id] || [];
    var stockQty = round4_(lots.reduce(function (s, l) { return s + num_(l.qty); }, 0));
    var stockValue = round2_(lots.reduce(function (s, l) { return s + num_(l.amount); }, 0));
    return Object.assign({}, it, {
      lots: lots,
      stockQty: stockQty,
      stockValue: stockValue
    });
  });
  return { items: enriched };
}

function apiSearchItems_(p) {
  var q = String(p.q || '').toLowerCase().trim();
  var items = normalizeItemPacks_(readObjects_('Items'), false).filter(function (i) { return i.active !== '0'; });
  if (!q) return { items: items.slice(0, 40) };
  return {
    items: items.filter(function (i) {
      return (i.name + ' ' + i.code + ' ' + i.packSize + ' ' + i.category).toLowerCase().indexOf(q) >= 0;
    }).slice(0, 40)
  };
}

function apiSaveItem_(p) {
  var rows = readObjects_('Items');
  var item;
  if (p.id) {
    item = findById_(rows, p.id);
    if (!item) throw new Error('ไม่พบรายการ');
  } else {
    item = { id: nextId_('I'), active: '1', lowStock: 0, yearQuota: 0, unitPrice: 0, code: '', form: '', notes: '', unit: '' };
    rows.push(item);
  }
  item.name = String(p.name || '').trim();
  if (!item.name) throw new Error('กรุณาใส่ชื่อรายการ');
  item.code = String(p.code || '').trim();
  item.form = String(p.form || '').trim();
  item.category = p.category || 'ยาเม็ด';
  item.valueCategory = valueCategoryOf_(item.category);
  item.packSize = preferSpacedPack_(String(p.packSize || '').trim());
  item.unit = String(p.unit || item.packSize || '').trim();
  item.unitPrice = num_(p.unitPrice);
  item.yearQuota = 0;
  if (p.lowStock != null && p.lowStock !== '') item.lowStock = Math.max(0, Math.round(num_(p.lowStock)));
  else if (!p.id) item.lowStock = 0;
  item.active = p.active === false || p.active === '0' ? '0' : '1';
  item.notes = String(p.notes || '');
  writeObjects_('Items', rows);
  return { ok: true, item: item };
}

function apiDeleteItem_(p) {
  var id = String(p.id || '');
  if (!id) throw new Error('ไม่พบรายการ');
  var rows = readObjects_('Items');
  var item = findById_(rows, id);
  if (!item) throw new Error('ไม่พบรายการ');
  var hasStock = readObjects_('Stock').some(function (s) {
    return s.itemId === id && num_(s.qty) > 0;
  });
  if (hasStock) {
    throw new Error('ไม่สามารถลบได้ — ยังมียอดคงเหลือในคลัง กรุณาเบิกหรือปรับยอดให้เป็น 0 ก่อน');
  }
  item.active = '0';
  writeObjects_('Items', rows);
  return { ok: true, id: id };
}

function apiSaveLowStockSettings_(p) {
  var defaultLow = Math.max(1, Math.round(num_(p.defaultLowStock) || 10));
  setSetting_('defaultLowStock', String(defaultLow));
  var warnMonths = Math.max(1, Math.min(60, Math.round(num_(p.expiryWarnMonths) || 6)));
  setSetting_('expiryWarnMonths', String(warnMonths));
  var rows = readObjects_('Items');
  (p.items || []).forEach(function (row) {
    var item = findById_(rows, row.id);
    if (!item) return;
    item.lowStock = Math.max(0, Math.round(num_(row.lowStock)));
  });
  writeObjects_('Items', rows);
  return { ok: true, defaultLowStock: defaultLow, expiryWarnMonths: warnMonths, settings: readSettings_() };
}

function applyReceiveMovementDelta_(moves, stockId, delta, itemId, rLines, receipts) {
  if (Math.abs(delta) < 1e-9) return false;
  var recvM = moves.filter(function (m) { return m.stockId === stockId && m.type === 'RECEIVE'; })[0];
  if (!recvM) return false;
  var newQty = round4_(num_(recvM.qtyChange) + delta);
  if (newQty < -1e-9) return false;
  recvM.qtyChange = Math.max(0, newQty);
  recvM.amount = round2_(recvM.qtyChange * num_(recvM.unitPrice));
  var line = rLines.filter(function (l) { return l.receiptId === recvM.refId && l.itemId === itemId; })[0];
  if (line) {
    line.qty = recvM.qtyChange;
    line.approvedQty = recvM.qtyChange;
    line.amount = recvM.amount;
  }
  var rec = findById_(receipts, recvM.refId);
  if (rec) {
    rec.totalValue = round2_(rLines.filter(function (l) { return l.receiptId === rec.id; })
      .reduce(function (s, l) { return s + num_(l.amount); }, 0));
  }
  return true;
}

function apiSaveStockLots_(p) {
  var itemId = String(p.itemId || '');
  if (!itemId) throw new Error('ไม่พบรายการ');
  var items = readObjects_('Items');
  var item = findById_(items, itemId);
  if (!item) throw new Error('ไม่พบรายการ');
  var stock = readObjects_('Stock');
  var moves = readObjects_('Movements');
  var receipts = readObjects_('Receipts');
  var rLines = readObjects_('ReceiptLines');
  var todayIso = new Date().toISOString().slice(0, 10);
  var defaultPrice = num_(item.unitPrice);
  var lots = p.lots || [];
  (p.removeStockIds || []).forEach(function (sid) {
    var row = findById_(stock, sid);
    if (!row || row.itemId !== itemId) return;
    var oldQty = num_(row.qty);
    if (oldQty > 0) {
      moves.push(movement_('COUNT', todayIso, LOC_MAIN, itemId, row.id, -oldQty, num_(row.unitPrice),
        round2_(-oldQty * num_(row.unitPrice)), '', 'ลบล็อตจากทะเบียน'));
    }
    row.qty = 0;
  });
  lots.forEach(function (lot) {
    var qty = num_(lot.qty);
    var expiry = toIsoDate_(lot.expiry);
    var stockId = String(lot.stockId || '');
    if (stockId) {
      var row = findById_(stock, stockId);
      if (!row || row.itemId !== itemId) throw new Error('ไม่พบล็อตสต็อก');
      var oldQty = num_(row.qty);
      row.expiry = expiry;
      if (lot.packSize != null && String(lot.packSize).trim()) {
        row.packSize = preferSpacedPack_(String(lot.packSize));
      }
      if (qty <= 0) {
        if (oldQty > 0) {
          moves.push(movement_('COUNT', todayIso, LOC_MAIN, itemId, row.id, -oldQty, num_(row.unitPrice),
            round2_(-oldQty * num_(row.unitPrice)), '', 'ลบล็อตจากทะเบียน'));
        }
        row.qty = 0;
      } else {
        var delta = round4_(qty - oldQty);
        row.qty = round4_(qty);
        if (Math.abs(delta) > 1e-9) {
          if (!applyReceiveMovementDelta_(moves, row.id, delta, itemId, rLines, receipts)) {
            moves.push(movement_('COUNT', todayIso, LOC_MAIN, itemId, row.id, delta, num_(row.unitPrice),
              round2_(delta * num_(row.unitPrice)), '', 'แก้ไขยอดจากทะเบียน'));
          }
        }
      }
      return;
    }
    if (qty <= 0) return;
    var unitPrice = num_(lot.unitPrice != null ? lot.unitPrice : defaultPrice);
    var lotPack = preferSpacedPack_(String(lot.packSize || item.packSize || ''));
    var added = addStock_(stock, itemId, LOC_MAIN, qty, unitPrice, expiry, 'ทะเบียน', lotPack);
    moves.push(movement_('COUNT', todayIso, LOC_MAIN, itemId, added.id, qty, unitPrice,
      round2_(qty * unitPrice), '', 'เพิ่มล็อตจากทะเบียน'));
  });
  stock = stock.filter(function (s) { return num_(s.qty) > 0; });
  writeObjects_('Stock', stock);
  writeObjects_('Movements', moves);
  writeObjects_('ReceiptLines', rLines);
  writeObjects_('Receipts', receipts);
  return { ok: true };
}

function apiListStock_(p) {
  var loc = p.location || LOC_MAIN;
  var cacheKey = loc || '__ALL__';
  if (STOCK_VIEW_CACHE_[cacheKey]) return { stock: STOCK_VIEW_CACHE_[cacheKey] };
  var items = getItemsIndex_();
  var stock = readObjects_('Stock').filter(function (s) {
    return num_(s.qty) > 0 && s.location === (loc || LOC_MAIN);
  });
  var rows = markFefoRecommend_(sortStockRows_(stock.map(function (s) { return enrichStockRow_(s, items); })));
  STOCK_VIEW_CACHE_[cacheKey] = rows;
  return { stock: rows };
}

function apiListStockAll_() {
  return {
    MAIN: apiListStock_({ location: LOC_MAIN }).stock,
    EXT: apiListStock_({ location: LOC_EXT }).stock
  };
}

function receiptLinePricing_(line, item, qty) {
  var amount = round2_(num_(line.amount != null && line.amount !== '' ? line.amount : 0));
  var price = num_(line.unitPrice != null && line.unitPrice !== '' ? line.unitPrice : item.unitPrice);
  if (qty > 0 && amount > 0) {
    // ยอดเงินตามใบโรงพยาบาลคือค่าจริง — เก็บราคาต่อหน่วยแบบไม่ปัด 2 ตำแหน่ง
    // ไม่งั้นตอนเบิก qty × ราคาที่ปัดแล้ว จะเพี้ยนจากยอดใบรับ (เช่น 175.00 → 60 × 2.92 = 175.20)
    price = Math.round(amount / qty * 1e8) / 1e8;
  } else if (qty > 0 && price > 0) {
    amount = round2_(qty * price);
  }
  return { qty: qty, unitPrice: price, amount: amount };
}

function appendReceiptLines_(rec, lines, items, stock, rLines, moves) {
  lines.forEach(function (line) {
    var item = line.itemId ? findById_(items, line.itemId) : null;
    if (!item && line.name) {
      item = {
        id: nextId_('I'),
        code: String(line.code || ''),
        name: String(line.name).trim(),
        form: String(line.form || ''),
        category: line.category || (rec.kind === 'เวชภัณฑ์' ? 'เวชภัณฑ์ที่มิใช่ยา' : 'ยาเม็ด'),
        valueCategory: line.valueCategory || (rec.kind === 'เวชภัณฑ์' ? 'เวชภัณฑ์ที่ไม่ใช่ยา' : 'ยา'),
        packSize: preferSpacedPack_(String(line.packSize || '')),
        unit: String(line.unit || line.packSize || ''),
        unitPrice: num_(line.unitPrice),
        yearQuota: 0,
        lowStock: 0,
        active: '1',
        notes: ''
      };
      items.push(item);
    }
    if (!item) throw new Error('ไม่พบรายการยา');
    var parsed = parseQty_(line.qtyText || line.qty);
    var qty = num_(line.approvedQty != null && line.approvedQty !== '' ? line.approvedQty : parsed.packs);
    if (qty <= 0) return;
    var pricing = receiptLinePricing_(line, item, qty);
    var price = pricing.unitPrice;
    var amount = pricing.amount;
    var linePack = preferSpacedPack_(String(line.packSize || item.packSize || ''));
    rec.totalValue = round2_(num_(rec.totalValue) + amount);
    rLines.push({
      id: nextId_('RL'),
      receiptId: rec.id,
      itemId: item.id,
      qtyText: parsed.raw || String(qty),
      qty: qty,
      unitPrice: price,
      amount: amount,
      packSize: linePack,
      expiry: toIsoDate_(line.expiry),
      requestedQty: num_(line.requestedQty != null ? line.requestedQty : qty),
      approvedQty: qty,
      notes: String(line.notes || '')
    });
    item.unitPrice = price;
    if (!item.packSize && linePack) item.packSize = linePack;
    if (line.code) item.code = String(line.code).trim();
    var lot = addStock_(stock, item.id, LOC_MAIN, qty, price, toIsoDate_(line.expiry), rec.number, linePack);
    moves.push(movement_('RECEIVE', rec.date, LOC_MAIN, item.id, lot.id, qty, price, amount, rec.id, rec.number));
  });
}

function apiSaveReceipt_(p) {
  if (p.id) return apiUpdateReceipt_(p);
  if (!p.date) throw new Error('กรุณาใส่วันที่รับ');
  var lines = (p.lines || []).filter(function (l) { return l.itemId || l.name; });
  if (!lines.length) throw new Error('กรุณาเพิ่มอย่างน้อย 1 รายการ');
  var items = readObjects_('Items');
  var stock = readObjects_('Stock');
  var receipts = readObjects_('Receipts');
  var rLines = readObjects_('ReceiptLines');
  var moves = readObjects_('Movements');
  var rec = {
    id: nextId_('R'),
    number: String(p.number || '').trim(),
    date: toIsoDate_(p.date),
    source: String(p.source || 'โรงพยาบาลคลองท่อม'),
    kind: p.kind || 'ยา',
    notes: String(p.notes || ''),
    totalValue: 0,
    createdAt: nowIso_()
  };
  appendReceiptLines_(rec, lines, items, stock, rLines, moves);
  rec.totalValue = round2_(rec.totalValue);
  receipts.push(rec);
  writeObjects_('Items', items);
  writeObjects_('Stock', stock);
  writeObjects_('Receipts', receipts);
  writeObjects_('ReceiptLines', rLines);
  writeObjects_('Movements', moves);
  if (p.billImage) {
    try { DB.setReceiptImage(rec.id, String(p.billImage)); } catch (e) { /* ignore */ }
  }
  return { ok: true, receipt: rec };
}

function apiUpdateReceipt_(p) {
  if (!p.id) throw new Error('ไม่พบใบรับ');
  if (!p.date) throw new Error('กรุณาใส่วันที่รับ');
  var lines = (p.lines || []).filter(function (l) { return l.itemId || l.name; });
  if (!lines.length) throw new Error('กรุณาเพิ่มอย่างน้อย 1 รายการ');
  var items = readObjects_('Items');
  var stock = readObjects_('Stock');
  var receipts = readObjects_('Receipts');
  var rLines = readObjects_('ReceiptLines');
  var moves = readObjects_('Movements');
  var rec = findById_(receipts, p.id);
  if (!rec) throw new Error('ไม่พบใบรับ');

  moves.filter(function (m) { return m.refId === rec.id && m.type === 'RECEIVE'; }).forEach(function (m) {
    var st = findById_(stock, m.stockId);
    if (!st) throw new Error('ไม่พบสต็อกที่เกี่ยวข้อง — ไม่สามารถแก้ไขใบรับนี้ได้');
    var recvQty = num_(m.qtyChange);
    if (num_(st.qty) < recvQty - 1e-9) {
      var it = findById_(items, m.itemId) || {};
      throw new Error('ไม่สามารถแก้ไขได้ — ' + (it.name || 'รายการ') + ' ถูกเบิกหรือใช้ไปแล้วบางส่วน');
    }
    st.qty = round4_(num_(st.qty) - recvQty);
  });
  stock = stock.filter(function (s) { return num_(s.qty) > 0; });
  moves = moves.filter(function (m) { return !(m.refId === rec.id && m.type === 'RECEIVE'); });
  rLines = rLines.filter(function (l) { return l.receiptId !== rec.id; });

  rec.number = String(p.number || '').trim();
  rec.date = toIsoDate_(p.date);
  rec.source = String(p.source || 'โรงพยาบาลคลองท่อม');
  rec.kind = p.kind || 'ยา';
  rec.notes = String(p.notes || '');
  if (p.billImage != null && String(p.billImage) !== '') {
    try { DB.setReceiptImage(rec.id, String(p.billImage)); } catch (e) { /* ignore */ }
  }
  rec.totalValue = 0;

  appendReceiptLines_(rec, lines, items, stock, rLines, moves);
  rec.totalValue = round2_(rec.totalValue);
  writeObjects_('Items', items);
  writeObjects_('Stock', stock);
  writeObjects_('Receipts', receipts);
  writeObjects_('ReceiptLines', rLines);
  writeObjects_('Movements', moves);
  return { ok: true, receipt: rec };
}

function apiListReceipts_() {
  return {
    receipts: filterHistoryDocs_(readObjects_('Receipts')).slice().reverse().map(function (r) {
      var hasImg = false;
      try { hasImg = !!(DB.getReceiptImage(r.id) || r.billImage); } catch (e) { hasImg = !!r.billImage; }
      return {
        id: r.id,
        number: r.number,
        date: r.date,
        source: r.source,
        kind: r.kind,
        notes: r.notes,
        totalValue: r.totalValue,
        createdAt: r.createdAt,
        hasImage: hasImg
      };
    })
  };
}

function apiGetReceipt_(p) {
  var rec = findById_(readObjects_('Receipts'), p.id);
  if (!rec) throw new Error('ไม่พบใบรับ');
  var billImage = '';
  try { billImage = DB.getReceiptImage(rec.id) || rec.billImage || ''; } catch (e) { billImage = rec.billImage || ''; }
  var items = indexById_(readObjects_('Items'));
  var lines = readObjects_('ReceiptLines').filter(function (l) { return l.receiptId === rec.id; }).map(function (l) {
    var it = items[l.itemId] || {};
    return Object.assign({}, l, {
      name: it.name || '',
      code: it.code || '',
      packSize: preferSpacedPack_(String(l.packSize || it.packSize || '')),
      category: it.category || ''
    });
  });
  return { receipt: Object.assign({}, rec, { billImage: billImage }), lines: lines };
}

function apiSaveTransfer_(p) {
  if (!p.date) throw new Error('กรุณาใส่วันที่เบิก');
  var loc = normalizeLoc_(p.location);
  var lines = (p.lines || []).filter(function (l) { return l.stockId && num_(l.qty) > 0; });
  if (!lines.length && !p.id) throw new Error(loc === LOC_EXT ? 'กรุณาเลือกรายการจากคลังภายนอก' : 'กรุณาเลือกรายการจากคลังหลัก');
  var stock = readObjects_('Stock');
  var items = indexById_(readObjects_('Items'));
  var heads = readObjects_('Transfers');
  var tLines = readObjects_('TransferLines');
  var moves = readObjects_('Movements');

  if (p.id) {
    var upd = apiUpdateTransfer_(p, lines, stock, items, heads, tLines, moves);
    writeObjects_('Stock', stock);
    writeObjects_('Transfers', heads);
    writeObjects_('TransferLines', upd.tLines);
    writeObjects_('Movements', upd.moves);
    return {
      ok: true,
      transfer: upd.transfer,
      returnedQty: upd.returnedQty,
      returnedCount: upd.returnedCount,
      extInbound: extInboundQty_(upd.moves, upd.transfer.id)
    };
  }

  var tr = {
    id: nextId_('T'),
    date: toIsoDate_(p.date),
    notes: String(p.notes || ''),
    totalQty: 0,
    totalValue: 0,
    location: loc,
    createdAt: nowIso_()
  };
  applyTransferLines_(tr, lines, stock, items, tLines, moves);
  heads.push(tr);
  writeObjects_('Stock', stock);
  writeObjects_('Transfers', heads);
  writeObjects_('TransferLines', tLines);
  writeObjects_('Movements', moves);
  return { ok: true, transfer: tr, extInbound: extInboundQty_(moves, tr.id) };
}

function returnStockQty_(stock, line, qty, location) {
  qty = round4_(num_(qty));
  if (qty <= 0) return null;
  var st = findById_(stock, line.stockId);
  if (st) {
    st.qty = round4_(num_(st.qty) + qty);
    return st;
  }
  st = {
    id: line.stockId || nextId_('S'),
    itemId: line.itemId,
    location: normalizeLoc_(location),
    qty: qty,
    unitPrice: num_(line.unitPrice),
    packSize: preferSpacedPack_(String(line.packSize || '')),
    expiry: line.expiry || '',
    lotNote: ''
  };
  stock.push(st);
  return st;
}

function pushTransferLineRecord_(tr, line, stock, items, tLines) {
  var from = findById_(stock, line.stockId);
  var loc = transferLocation_(tr);
  if (!from || from.location !== loc) throw new Error(stockMissMsg_(loc));
  var qty = num_(line.qty);
  var price = num_(from.unitPrice);
  var amount = round2_(qty * price);
  tLines.push({
    id: nextId_('TL'),
    transferId: tr.id,
    itemId: from.itemId,
    stockId: from.id,
    qty: qty,
    approvedQty: qty,
    unitPrice: price,
    amount: amount,
    expiry: from.expiry || '',
    packSize: preferSpacedPack_(String(from.packSize || (items[from.itemId] || {}).packSize || '')),
    name: (items[from.itemId] || {}).name || line.name || ''
  });
  tr.totalQty = round4_(num_(tr.totalQty) + qty);
  tr.totalValue = round2_(num_(tr.totalValue) + amount);
}

function apiUpdateTransfer_(p, lines, stock, items, heads, tLines, moves) {
  var tr = findById_(heads, p.id);
  if (!tr) throw new Error('ไม่พบใบเบิก');
  var loc = resolveTransferLocation_(tr, moves);
  tr.location = loc;
  var oldLines = tLines.filter(function (l) { return l.transferId === tr.id; });
  var editDate = toIsoDate_(p.date);
  var returnedQty = 0;
  var returnedCount = 0;
  var replayExt = loc === LOC_MAIN && (moves || []).some(function (m) {
    return m && m.refId === tr.id && m.type === 'TRANSFER_IN' && m.location === LOC_EXT;
  });
  moves = reverseExtInbound_(stock, moves, tr.id);

  oldLines.forEach(function (old) {
    var oldQty = num_(old.qty);
    var newLine = lines.filter(function (l) { return l.stockId === old.stockId; })[0];
    var newQty = newLine ? num_(newLine.qty) : 0;
    var returnQty = round4_(oldQty - newQty);
    if (returnQty > 1e-9) {
      returnStockQty_(stock, old, returnQty, loc);
      returnedQty = round4_(returnedQty + returnQty);
      returnedCount += 1;
    }
  });

  lines.forEach(function (line) {
    var old = oldLines.filter(function (o) { return o.stockId === line.stockId; })[0];
    var oldQty = old ? num_(old.qty) : 0;
    var issueQty = round4_(num_(line.qty) - oldQty);
    if (issueQty <= 1e-9) return;
    var from = findById_(stock, line.stockId);
    if (!from || from.location !== loc) throw new Error(stockMissMsg_(loc));
    if (issueQty > num_(from.qty) + 1e-9) {
      throw new Error('จำนวนเกินคงเหลือ: ' + ((items[from.itemId] || {}).name || from.itemId));
    }
    from.qty = round4_(num_(from.qty) - issueQty);
  });

  tLines = tLines.filter(function (l) { return l.transferId !== tr.id; });
  moves = moves.filter(function (m) {
    return !(m.refId === tr.id && (m.type === 'ISSUE' || m.type === 'RETURN'));
  });

  tr.date = editDate;
  tr.notes = String(p.notes || '');
  tr.totalQty = 0;
  tr.totalValue = 0;
  lines.forEach(function (line) {
    pushTransferLineRecord_(tr, line, stock, items, tLines);
  });
  // เก็บยอดเบิกทั้งใบ ไม่ใช่แค่ส่วนต่าง — ไม่งั้นสรุปรายเดือนหายหลังแก้ไข
  tLines.forEach(function (l) {
    if (l.transferId !== tr.id) return;
    var qty = num_(l.qty);
    if (qty <= 0) return;
    var price = num_(l.unitPrice);
    moves.push(movement_('ISSUE', tr.date, loc, l.itemId, l.stockId, -qty, price, num_(l.amount) || round2_(qty * price), tr.id, ''));
  });
  if (replayExt) {
    tLines.forEach(function (l) {
      if (l.transferId !== tr.id) return;
      var qty = num_(l.qty);
      if (qty <= 0) return;
      var from = findById_(stock, l.stockId);
      if (!from) return;
      postMainWithdrawToExt_(tr, from, items[from.itemId] || {}, qty, stock, moves);
    });
  }
  return { transfer: tr, tLines: tLines, moves: moves, returnedQty: returnedQty, returnedCount: returnedCount };
}

var EXT_INBOUND_BLOCKED_ = 'แก้ไขหรือลบไม่ได้ — ยาที่เข้าคลังภายนอกถูกเบิกออกไปแล้วบางส่วน';

function mainToExtParts_(from, item, packQty) {
  var pack = preferSpacedPack_(String((from && from.packSize) || (item && item.packSize) || ''));
  var spec = withdrawSpec_(pack, item && item.form);
  var price = num_(from && from.unitPrice);
  var packs = round4_(num_(packQty));
  if (spec.split) {
    var tablets = round4_(packs * spec.units);
    var split = splitTabletMove_(tablets, price, spec.units);
    return { extQty: split.tablets, extPrice: split.tabletPrice, extPack: 'เม็ด', amount: split.amount };
  }
  return { extQty: packs, extPrice: price, extPack: pack, amount: round2_(packs * price) };
}

function postMainWithdrawToExt_(tr, from, item, packQty, stock, moves) {
  var parts = mainToExtParts_(from, item, packQty);
  if (!(parts.extQty > 0)) return;
  var to = addStock_(stock, from.itemId, LOC_EXT, parts.extQty, parts.extPrice, from.expiry || '', 'เบิกจากคลังหลัก', parts.extPack);
  moves.push(movement_('TRANSFER_IN', tr.date, LOC_EXT, from.itemId, to.id, parts.extQty, parts.extPrice, parts.amount, tr.id, 'เบิกจากคลังหลัก'));
}

function reverseExtInbound_(stock, moves, refId) {
  var inbound = (moves || []).filter(function (m) {
    return m && m.refId === refId && m.type === 'TRANSFER_IN' && m.location === LOC_EXT;
  });
  inbound.forEach(function (m) {
    var q = num_(m.qtyChange);
    if (q <= 1e-9) return;
    var st = findById_(stock, m.stockId);
    if (!st || st.location !== LOC_EXT || num_(st.qty) + 1e-9 < q) throw new Error(EXT_INBOUND_BLOCKED_);
  });
  inbound.forEach(function (m) {
    var q = num_(m.qtyChange);
    if (q <= 1e-9) return;
    var st = findById_(stock, m.stockId);
    st.qty = round4_(num_(st.qty) - q);
  });
  return (moves || []).filter(function (m) {
    return !(m && m.refId === refId && m.type === 'TRANSFER_IN' && m.location === LOC_EXT);
  });
}

function extInboundQty_(moves, refId) {
  return round4_((moves || []).reduce(function (sum, m) {
    if (!m || m.refId !== refId || m.type !== 'TRANSFER_IN' || m.location !== LOC_EXT) return sum;
    return sum + num_(m.qtyChange);
  }, 0));
}

function applyTransferLines_(tr, lines, stock, items, tLines, moves) {
  var loc = transferLocation_(tr);
  lines.forEach(function (line) {
    var from = findById_(stock, line.stockId);
    if (!from || from.location !== loc) throw new Error(stockMissMsg_(loc));
    var qty = num_(line.qty);
    if (qty > num_(from.qty) + 1e-9) throw new Error('จำนวนเกินคงเหลือ: ' + ((items[from.itemId] || {}).name || from.itemId));
    var price = num_(from.unitPrice);
    var amount = round2_(qty * price);
    from.qty = round4_(num_(from.qty) - qty);
    tLines.push({
      id: nextId_('TL'),
      transferId: tr.id,
      itemId: from.itemId,
      stockId: from.id,
      qty: qty,
      approvedQty: qty,
      unitPrice: price,
      amount: amount,
      expiry: from.expiry || '',
      packSize: preferSpacedPack_(String(from.packSize || (items[from.itemId] || {}).packSize || '')),
      name: (items[from.itemId] || {}).name || ''
    });
    moves.push(movement_('ISSUE', tr.date, loc, from.itemId, from.id, -qty, price, amount, tr.id, ''));
    if (loc === LOC_MAIN) postMainWithdrawToExt_(tr, from, items[from.itemId] || {}, qty, stock, moves);
    tr.totalQty = round4_(num_(tr.totalQty) + qty);
    tr.totalValue = round2_(num_(tr.totalValue) + amount);
  });
}

function apiListTransfers_(p) {
  var want = p && p.location ? normalizeLoc_(p.location) : '';
  var moves = want ? readObjects_('Movements') : null;
  return {
    transfers: filterHistoryDocs_(readObjects_('Transfers')).filter(function (t) {
      if (!want) return true;
      return resolveTransferLocation_(t, moves) === want;
    }).slice().sort(function (a, b) {
      return String(b.createdAt || b.date || '').localeCompare(String(a.createdAt || a.date || ''));
    })
  };
}

function apiDeleteTransfer_(p) {
  if (!p.id) throw new Error('ไม่พบใบเบิก');
  var stock = readObjects_('Stock');
  var heads = readObjects_('Transfers');
  var tLines = readObjects_('TransferLines');
  var moves = readObjects_('Movements');
  var tr = findById_(heads, p.id);
  if (!tr) throw new Error('ไม่พบใบเบิก');
  var loc = resolveTransferLocation_(tr, moves);
  var oldLines = tLines.filter(function (l) { return l.transferId === tr.id; });
  var returnedQty = 0;
  var returnedCount = 0;
  moves = reverseExtInbound_(stock, moves, tr.id);

  oldLines.forEach(function (old) {
    var qty = num_(old.qty);
    if (qty <= 1e-9) return;
    returnStockQty_(stock, old, qty, loc);
    returnedQty = round4_(returnedQty + qty);
    returnedCount += 1;
  });

  tLines = tLines.filter(function (l) { return l.transferId !== tr.id; });
  // คืนสต็อกแล้ว — ตัดเคลื่อนไหวของใบนี้ออกทั้งก้อน ไม่ใส่รายการคืนซ้ำ
  moves = moves.filter(function (m) {
    return !(m.refId === tr.id && (m.type === 'ISSUE' || m.type === 'RETURN'));
  });
  heads = heads.filter(function (h) { return h.id !== tr.id; });

  writeObjects_('Stock', stock);
  writeObjects_('Transfers', heads);
  writeObjects_('TransferLines', tLines);
  writeObjects_('Movements', moves);
  return { ok: true, id: p.id, returnedQty: returnedQty, returnedCount: returnedCount };
}

function apiGetTransfer_(p) {
  var tr = findById_(readObjects_('Transfers'), p.id);
  if (!tr) throw new Error('ไม่พบใบเบิก');
  tr = Object.assign({}, tr, { location: resolveTransferLocation_(tr, readObjects_('Movements')) });
  var items = indexById_(readObjects_('Items'));
  var lines = readObjects_('TransferLines').filter(function (l) { return l.transferId === tr.id; }).map(function (l, idx) {
    var it = items[l.itemId] || {};
    return Object.assign({}, l, {
      no: idx + 1,
      name: l.name || it.name || '',
      packSize: l.packSize || it.packSize || '',
      approvedQty: num_(l.approvedQty != null ? l.approvedQty : l.qty),
      expiryLabel: formatDate_(l.expiry)
    });
  });
  return { transfer: tr, lines: lines, settings: readSettings_() };
}

function unitsPerPack_(pack) {
  var spec = withdrawSpec_(pack, '');
  return spec.split ? spec.units : 1;
}

function withdrawSpec_(pack, form) {
  var compact = String(pack || '').replace(/\s+/g, '').replace(/[’′]/g, "'");
  var formU = String(form || '').toUpperCase();
  var counted = compact.match(/(\d+(?:\.\d+)?)'s/i) ||
    compact.match(/(\d+(?:\.\d+)?)(เม็ด|แคปซูล|tablets?|tabs?)/i) ||
    compact.match(/(\d+(?:\.\d+)?)s$/i);
  var bulkForm = /CREAM|OINT|GEL|LOTION|SYR|SUSP|DROP|INJ|SPRAY|SOL/.test(formU);
  var bulkPack = /หลอด|ขวด|แกลอน/.test(compact) || /ml$/i.test(compact) || /มล|กรัม/.test(compact) || /^\d+(?:\.\d+)?g$/i.test(compact);
  var split = !!(counted && !bulkForm && !bulkPack && Number(counted[1]) > 1);
  var unit = 'หน่วย';
  if (split) unit = 'เม็ด';
  else if (/หลอด/.test(compact)) unit = 'หลอด';
  else if (/ขวด|แกลอน/.test(compact) || /ml$/i.test(compact) || /มล/.test(compact)) unit = 'ขวด';
  else if (/ซอง/.test(compact)) unit = 'ซอง';
  else if (/ถุง/.test(compact)) unit = 'ถุง';
  else if (/กล่อง/.test(compact)) unit = 'กล่อง';
  else if (/แพค|แพ็ค/.test(compact)) unit = 'แพค';
  else if (/ม้วน/.test(compact)) unit = 'ม้วน';
  else if (/ชิ้น/.test(compact)) unit = 'ชิ้น';
  else if (/ก้อน/.test(compact)) unit = 'ก้อน';
  else if (/CREAM|OINT|GEL|LOTION/.test(formU)) unit = 'หลอด';
  else if (bulkForm) unit = 'ขวด';
  return { unit: unit, units: split ? Number(counted[1]) : 1, split: split };
}

function splitTabletMove_(tablets, packPrice, units) {
  units = units > 1 ? units : 1;
  tablets = round4_(tablets);
  var packQty = units > 1 ? round4_(tablets / units) : tablets;
  // ห้ามปัดราคาต่อเม็ดเหลือ 4 ตำแหน่ง — เม็ดจำนวนมาก × ราคาที่ถูกตัด ทำให้ยอดเงินเพี้ยนเป็นสตางค์สะสมในรายงาน
  var tabletPrice = units > 1 ? Math.round(num_(packPrice) / units * 1e8) / 1e8 : num_(packPrice);
  return {
    tablets: tablets,
    packQty: packQty,
    tabletPrice: tabletPrice,
    amount: round2_(tablets * tabletPrice),
    units: units
  };
}

function tabletsAvailable_(packs, units) {
  packs = num_(packs);
  if (!(units > 1)) return round4_(packs);
  var n = Math.floor(round4_(packs * units) + 1e-4);
  while (n > 0 && round4_(n / units) > packs + 1e-9) n--;
  return n;
}

function lineCountsTablets_(line) {
  if (String(line.qtyUnit || '') === 'tablet') return true;
  if (String(line.qtyUnit || '') === 'pack') return false;
  var units = num_(line.unitsPerPack) || unitsPerPack_(line.packSize);
  if (!(units > 1)) return false;
  if (line.packQty != null && line.packQty !== '') return true;
  var packAmt = round2_(num_(line.qty) * num_(line.unitPrice));
  var tabAmt = round2_(num_(line.qty) * (num_(line.unitPrice) / units));
  return Math.abs(num_(line.amount) - tabAmt) + 0.009 < Math.abs(num_(line.amount) - packAmt);
}

function extLineMainPacks_(line) {
  if (lineCountsTablets_(line)) {
    if (line.packQty != null && line.packQty !== '') return num_(line.packQty);
    var units = num_(line.unitsPerPack) || unitsPerPack_(line.packSize);
    if (!(units > 0)) units = 1;
    return round4_(num_(line.qty) / units);
  }
  return num_(line.qty);
}

function applyExtReceiptLines_(rec, lines, stock, items, eLines, moves) {
  var seen = {};
  lines.forEach(function (line) {
    if (seen[line.stockId]) throw new Error('รายการซ้ำในใบเดียวกัน');
    seen[line.stockId] = 1;
    var from = findById_(stock, line.stockId);
    if (!from || from.location !== LOC_MAIN) throw new Error('ไม่พบสต็อกคลังหลัก');
    var item = items[from.itemId] || {};
    var pack = preferSpacedPack_(String(from.packSize || item.packSize || ''));
    var spec = withdrawSpec_(pack, item.form);
    var units = spec.units;
    var name = item.name || from.itemId;
    if (spec.split && Math.abs(num_(line.qty) - Math.round(num_(line.qty))) > 1e-6) {
      throw new Error('จำนวนเม็ดต้องเป็นจำนวนเต็ม: ' + name);
    }
    var split = splitTabletMove_(line.qty, from.unitPrice, units);
    if (split.packQty > num_(from.qty) + 1e-9) {
      var maxT = tabletsAvailable_(from.qty, units);
      throw new Error((spec.split ? 'จำนวนเม็ดเกินคงเหลือ (สูงสุด ' + maxT + ' เม็ด): ' : 'จำนวน' + spec.unit + 'เกินคงเหลือ (สูงสุด ' + maxT + ' ' + spec.unit + '): ') + name);
    }
  });
  lines.forEach(function (line) {
    var from = findById_(stock, line.stockId);
    var price = num_(from.unitPrice);
    var item = items[from.itemId] || {};
    var pack = preferSpacedPack_(String(from.packSize || item.packSize || ''));
    var spec = withdrawSpec_(pack, item.form);
    var units = spec.units;
    var split = splitTabletMove_(line.qty, price, units);
    var asTablets = spec.split;
    var extQty = asTablets ? split.tablets : split.packQty;
    var extPrice = asTablets ? split.tabletPrice : price;
    var extPack = asTablets ? 'เม็ด' : pack;
    from.qty = round4_(num_(from.qty) - split.packQty);
    var to = addStock_(stock, from.itemId, LOC_EXT, extQty, extPrice, from.expiry || '', asTablets ? ('โอนจากคลังหลัก ' + pack) : 'โอนจากคลังหลัก', extPack);
    eLines.push({
      id: nextId_('ERL'),
      extReceiptId: rec.id,
      itemId: from.itemId,
      fromStockId: from.id,
      toStockId: to.id,
      qty: extQty,
      qtyUnit: asTablets ? 'tablet' : 'pack',
      packQty: split.packQty,
      unitsPerPack: units,
      unitPrice: price,
      amount: split.amount,
      expiry: from.expiry || '',
      packSize: pack,
      name: (items[from.itemId] || {}).name || ''
    });
    moves.push(movement_('TRANSFER_OUT', rec.date, LOC_MAIN, from.itemId, from.id, -split.packQty, price, split.amount, rec.id, ''));
    moves.push(movement_('TRANSFER_IN', rec.date, LOC_EXT, from.itemId, to.id, extQty, extPrice, split.amount, rec.id, ''));
    rec.totalQty = round4_(num_(rec.totalQty) + extQty);
    rec.totalValue = round2_(num_(rec.totalValue) + split.amount);
  });
}

function apiUpdateExtReceipt_(p, lines, stock, items, heads, eLines, moves) {
  var rec = findById_(heads, p.id);
  if (!rec) throw new Error('ไม่พบใบรับคลังภายนอก');
  var oldLines = eLines.filter(function (l) { return l.extReceiptId === rec.id; });
  var needBack = {};
  oldLines.forEach(function (old) {
    var q = num_(old.qty);
    if (q <= 0) return;
    needBack[old.toStockId] = round4_((needBack[old.toStockId] || 0) + q);
  });
  Object.keys(needBack).forEach(function (id) {
    var st = findById_(stock, id);
    if (!st || st.location !== LOC_EXT || num_(st.qty) + 1e-9 < needBack[id]) {
      throw new Error(EXT_EDIT_BLOCKED_);
    }
  });
  var giveBack = {};
  oldLines.forEach(function (old) {
    giveBack[old.fromStockId] = round4_((giveBack[old.fromStockId] || 0) + extLineMainPacks_(old));
  });
  var seen = {};
  lines.forEach(function (line) {
    if (seen[line.stockId]) throw new Error('รายการซ้ำในใบเดียวกัน');
    seen[line.stockId] = 1;
    var from = findById_(stock, line.stockId);
    var have = (from && from.location === LOC_MAIN ? num_(from.qty) : 0) + (giveBack[line.stockId] || 0);
    if (!from || from.location !== LOC_MAIN) throw new Error('ไม่พบสต็อกคลังหลัก');
    var item = items[from.itemId] || {};
    var pack = preferSpacedPack_(String(from.packSize || item.packSize || ''));
    var spec = withdrawSpec_(pack, item.form);
    var units = spec.units;
    var name = item.name || from.itemId;
    if (spec.split && Math.abs(num_(line.qty) - Math.round(num_(line.qty))) > 1e-6) {
      throw new Error('จำนวนเม็ดต้องเป็นจำนวนเต็ม: ' + name);
    }
    var split = splitTabletMove_(line.qty, from.unitPrice, units);
    if (split.packQty > have + 1e-9) {
      var maxT = tabletsAvailable_(have, units);
      throw new Error((spec.split ? 'จำนวนเม็ดเกินคงเหลือ (สูงสุด ' + maxT + ' เม็ด): ' : 'จำนวน' + spec.unit + 'เกินคงเหลือ (สูงสุด ' + maxT + ' ' + spec.unit + '): ') + name);
    }
  });
  oldLines.forEach(function (old) {
    var q = num_(old.qty);
    if (q <= 0) return;
    var to = findById_(stock, old.toStockId);
    to.qty = round4_(num_(to.qty) - q);
    returnStockQty_(stock, {
      stockId: old.fromStockId,
      itemId: old.itemId,
      unitPrice: old.unitPrice,
      packSize: old.packSize,
      expiry: old.expiry
    }, extLineMainPacks_(old), LOC_MAIN);
  });
  eLines = eLines.filter(function (l) { return l.extReceiptId !== rec.id; });
  moves = moves.filter(function (m) {
    return !(m.refId === rec.id && (m.type === 'TRANSFER_OUT' || m.type === 'TRANSFER_IN'));
  });
  rec.date = toIsoDate_(p.date);
  rec.notes = String(p.notes || '');
  rec.totalQty = 0;
  rec.totalValue = 0;
  if (lines.length) applyExtReceiptLines_(rec, lines, stock, items, eLines, moves);
  return { receipt: rec, eLines: eLines, moves: moves };
}

function apiSaveExtReceipt_(p) {
  if (!p.date) throw new Error('กรุณาใส่วันที่รับเข้า');
  var lines = (p.lines || []).filter(function (l) { return l.stockId && num_(l.qty) > 0; });
  if (!lines.length && !p.id) throw new Error('กรุณาเลือกรายการจากคลังหลัก');
  var stock = readObjects_('Stock');
  var items = indexById_(readObjects_('Items'));
  var heads = readObjects_('ExtReceipts');
  var eLines = readObjects_('ExtReceiptLines');
  var moves = readObjects_('Movements');
  if (p.id) {
    var upd = apiUpdateExtReceipt_(p, lines, stock, items, heads, eLines, moves);
    writeObjects_('Stock', stock);
    writeObjects_('ExtReceipts', heads);
    writeObjects_('ExtReceiptLines', upd.eLines);
    writeObjects_('Movements', upd.moves);
    return { ok: true, receipt: upd.receipt };
  }
  var rec = {
    id: nextId_('ER'),
    date: toIsoDate_(p.date),
    notes: String(p.notes || ''),
    totalQty: 0,
    totalValue: 0,
    createdAt: nowIso_()
  };
  applyExtReceiptLines_(rec, lines, stock, items, eLines, moves);
  heads.push(rec);
  writeObjects_('Stock', stock);
  writeObjects_('ExtReceipts', heads);
  writeObjects_('ExtReceiptLines', eLines);
  writeObjects_('Movements', moves);
  return { ok: true, receipt: rec };
}

function apiListExtReceipts_() {
  return {
    receipts: filterHistoryDocs_(readObjects_('ExtReceipts')).slice().sort(function (a, b) {
      return String(b.createdAt || b.date || '').localeCompare(String(a.createdAt || a.date || ''));
    })
  };
}

function apiGetExtReceipt_(p) {
  var rec = findById_(readObjects_('ExtReceipts'), p.id);
  if (!rec) throw new Error('ไม่พบใบรับคลังภายนอก');
  var items = indexById_(readObjects_('Items'));
  var lines = readObjects_('ExtReceiptLines').filter(function (l) { return l.extReceiptId === rec.id; }).map(function (l, idx) {
    var it = items[l.itemId] || {};
    return Object.assign({}, l, {
      no: idx + 1,
      stockId: l.fromStockId,
      name: l.name || it.name || '',
      packSize: l.packSize || it.packSize || '',
      expiryLabel: formatDate_(l.expiry)
    });
  });
  return { receipt: rec, lines: lines, settings: readSettings_() };
}

function apiDeleteExtReceipt_(p) {
  if (!p.id) throw new Error('ไม่พบใบรับคลังภายนอก');
  var stock = readObjects_('Stock');
  var heads = readObjects_('ExtReceipts');
  var eLines = readObjects_('ExtReceiptLines');
  var moves = readObjects_('Movements');
  var rec = findById_(heads, p.id);
  if (!rec) throw new Error('ไม่พบใบรับคลังภายนอก');
  var oldLines = eLines.filter(function (l) { return l.extReceiptId === rec.id; });
  var needBack = {};
  oldLines.forEach(function (old) {
    var q = num_(old.qty);
    if (q <= 0) return;
    needBack[old.toStockId] = round4_((needBack[old.toStockId] || 0) + q);
  });
  Object.keys(needBack).forEach(function (id) {
    var st = findById_(stock, id);
    if (!st || st.location !== LOC_EXT || num_(st.qty) + 1e-9 < needBack[id]) {
      throw new Error(EXT_EDIT_BLOCKED_);
    }
  });
  oldLines.forEach(function (old) {
    var q = num_(old.qty);
    if (q <= 0) return;
    var to = findById_(stock, old.toStockId);
    to.qty = round4_(num_(to.qty) - q);
    returnStockQty_(stock, {
      stockId: old.fromStockId,
      itemId: old.itemId,
      unitPrice: old.unitPrice,
      packSize: old.packSize,
      expiry: old.expiry
    }, extLineMainPacks_(old), LOC_MAIN);
  });
  eLines = eLines.filter(function (l) { return l.extReceiptId !== rec.id; });
  moves = moves.filter(function (m) {
    return !(m.refId === rec.id && (m.type === 'TRANSFER_OUT' || m.type === 'TRANSFER_IN'));
  });
  heads = heads.filter(function (h) { return h.id !== rec.id; });
  writeObjects_('Stock', stock);
  writeObjects_('ExtReceipts', heads);
  writeObjects_('ExtReceiptLines', eLines);
  writeObjects_('Movements', moves);
  return { ok: true, id: p.id };
}

function extOpeningParts_(item, qty) {
  var pack = preferSpacedPack_(String(item.packSize || ''));
  var spec = withdrawSpec_(pack, item.form);
  var n = num_(qty);
  var name = item.name || item.id;
  if (!(n > 0)) throw new Error('จำนวนต้องมากกว่า 0: ' + name);
  if (spec.split && Math.abs(n - Math.round(n)) > 1e-6) throw new Error('จำนวนเม็ดต้องเป็นจำนวนเต็ม: ' + name);
  var price = num_(item.unitPrice);
  var split = splitTabletMove_(n, price, spec.units);
  return {
    extQty: spec.split ? split.tablets : n,
    extPrice: spec.split ? split.tabletPrice : price,
    extPack: spec.split ? 'เม็ด' : pack,
    amount: spec.split ? split.amount : round2_(n * price),
    unit: spec.unit
  };
}

function apiSaveExtOpening_(p) {
  if (!p.date) throw new Error('กรุณาใส่วันที่');
  var lines = (p.lines || []).filter(function (l) { return l.itemId && num_(l.qty) > 0; });
  if (!lines.length) throw new Error('กรุณาเพิ่มรายการ');
  var items = indexById_(readObjects_('Items'));
  var stock = readObjects_('Stock');
  var moves = readObjects_('Movements');
  var id = nextId_('EO');
  var date = toIsoDate_(p.date);
  var totalQty = 0;
  var totalValue = 0;
  var seen = {};
  var lots = [];
  lines.forEach(function (line) {
    var item = items[line.itemId];
    if (!item) throw new Error('ไม่พบรายการยา');
    var expiry = toIsoDate_(line.expiry);
    var lotKey = item.id + '|' + expiry;
    if (seen[lotKey]) throw new Error('รายการซ้ำ: ' + item.name);
    seen[lotKey] = 1;
    var q = extOpeningParts_(item, line.qty);
    var lot = addStock_(stock, item.id, LOC_EXT, q.extQty, q.extPrice, expiry, 'ยอดยกมาคลังภายนอก', q.extPack);
    lots.push({
      stockId: lot.id,
      delta: q.extQty,
      row: {
        id: lot.id, itemId: lot.itemId, location: lot.location, qty: lot.qty,
        unitPrice: lot.unitPrice, packSize: lot.packSize, expiry: lot.expiry || '', lotNote: lot.lotNote || ''
      }
    });
    moves.push(movement_('EXT_OPENING', date, LOC_EXT, item.id, lot.id, q.extQty, q.extPrice, q.amount, id, 'ยอดยกมาคลังภายนอก'));
    totalQty = round4_(totalQty + q.extQty);
    totalValue = round2_(totalValue + q.amount);
  });
  writeObjects_('Stock', stock);
  writeObjects_('Movements', moves);
  if (typeof RemoteDB !== 'undefined' && RemoteDB.holdExtOpeningSave) {
    RemoteDB.holdExtOpeningSave({
      id: id,
      movements: moves.filter(function (m) { return m && m.refId === id && m.type === 'EXT_OPENING'; }),
      lots: lots
    });
  }
  return { ok: true, id: id, date: date, totalQty: totalQty, totalValue: totalValue };
}

function apiListExtOpenings_() {
  var groups = {};
  readObjects_('Movements').forEach(function (m) {
    if (!m || m.type !== 'EXT_OPENING' || m.location !== LOC_EXT) return;
    var id = m.refId || m.id;
    if (!groups[id]) groups[id] = { id: id, date: m.date || '', totalQty: 0, totalValue: 0, lines: 0 };
    groups[id].totalQty = round4_(groups[id].totalQty + num_(m.qtyChange));
    groups[id].totalValue = round2_(groups[id].totalValue + num_(m.amount));
    groups[id].lines += 1;
  });
  var openings = Object.keys(groups).map(function (k) { return groups[k]; });
  openings.sort(function (a, b) {
    return String(b.date || '').localeCompare(String(a.date || '')) || String(b.id).localeCompare(String(a.id));
  });
  return { openings: openings };
}

function apiDeleteExtOpening_(p) {
  if (!p.id) throw new Error('ไม่พบรายการยอดยกมา');
  var stock = readObjects_('Stock');
  var moves = readObjects_('Movements');
  var mine = moves.filter(function (m) { return m.type === 'EXT_OPENING' && m.refId === p.id; });
  if (!mine.length) throw new Error('ไม่พบรายการยอดยกมา');
  var need = {};
  mine.forEach(function (m) {
    need[m.stockId] = round4_((need[m.stockId] || 0) + num_(m.qtyChange));
  });
  Object.keys(need).forEach(function (id) {
    var st = findById_(stock, id);
    if (!st || st.location !== LOC_EXT || num_(st.qty) + 1e-9 < need[id]) {
      throw new Error('ลบไม่ได้ — ยอดนี้ถูกเบิกไปแล้วบางส่วน');
    }
  });
  var lots = mine.map(function (m) {
    return { stockId: m.stockId, delta: -num_(m.qtyChange) };
  });
  mine.forEach(function (m) {
    var st = findById_(stock, m.stockId);
    st.qty = round4_(num_(st.qty) - num_(m.qtyChange));
  });
  moves = moves.filter(function (m) { return !(m.type === 'EXT_OPENING' && m.refId === p.id); });
  writeObjects_('Stock', stock);
  writeObjects_('Movements', moves);
  if (typeof RemoteDB !== 'undefined' && RemoteDB.holdExtOpeningDelete) {
    RemoteDB.holdExtOpeningDelete({ id: p.id, lots: lots });
  }
  return { ok: true, id: p.id };
}

function reportPeriodReceive_(m, ch, loc) {
  if (loc === LOC_EXT) return m.type === 'TRANSFER_IN' && ch > 0 ? ch : 0;
  return m.type === 'RECEIVE' && ch > 0 ? ch : 0;
}

function reportPeriodIssue_(m, ch) {
  if (!(ch < 0) || !m) return 0;
  if (m.type === 'ISSUE') return -ch;
  if (m.location === LOC_MAIN && m.type === 'TRANSFER_OUT') return -ch;
  return 0;
}

function issueMoney_(m, qty) {
  if (m && (m.type === 'ISSUE' || m.type === 'TRANSFER_OUT') && num_(m.amount) > 0) return round2_(num_(m.amount));
  return round2_(num_(qty) * num_(m && m.unitPrice));
}

function reportIssueGroups_(moves, itemMap, stockById, loc, range) {
  var byDate = {};
  (moves || []).forEach(function (m) {
    if (!m || m.location !== loc || !itemMap[m.itemId]) return;
    if (!shouldCountMovement_(m)) return;
    var d = toIsoDate_(m.date);
    if (!d || d < range.start || d > range.end) return;
    var qty = reportPeriodIssue_(m, num_(m.qtyChange));
    if (!(qty > 0)) return;
    var lot = moveReportLot_(m, stockById, itemMap);
    var price = num_(m.unitPrice);
    if (!byDate[d]) byDate[d] = {};
    var rowKey = reportRowKey_(m.itemId, lot.packSize, price);
    var row = byDate[d][rowKey];
    if (!row) {
      var it = itemMap[m.itemId];
      row = byDate[d][rowKey] = {
        name: it.name || '',
        packSize: reportLotPack_(lot.packSize, it),
        unitPrice: price,
        issued: 0,
        issuedValue: 0
      };
    }
    row.issued = round4_(row.issued + qty);
    row.issuedValue = round2_(row.issuedValue + issueMoney_(m, qty));
  });
  return Object.keys(byDate).sort().map(function (d) {
    var rows = Object.keys(byDate[d]).map(function (k) { return byDate[d][k]; });
    rows.sort(function (a, b) {
      return String(a.name).localeCompare(String(b.name), 'th') ||
        String(a.packSize).localeCompare(String(b.packSize), 'th') ||
        num_(a.unitPrice) - num_(b.unitPrice);
    });
    return {
      date: d,
      label: formatDate_(d),
      rows: rows,
      totalQty: round4_(rows.reduce(function (s, r) { return s + r.issued; }, 0)),
      totalValue: round2_(rows.reduce(function (s, r) { return s + r.issuedValue; }, 0))
    };
  });
}

function reportRowKey_(itemId, packSize, unitPrice) {
  return String(itemId) + '|' + packKey_(packSize) + '|' + round2_(num_(unitPrice));
}

function reportLotPack_(packSize, item) {
  return preferSpacedPack_(String(packSize || (item && item.packSize) || ''));
}

function moveReportLot_(m, stockById, items) {
  var st = stockById[m.stockId];
  var it = items[m.itemId] || {};
  return {
    packSize: preferSpacedPack_(String((st && st.packSize) || it.packSize || '')),
    unitPrice: num_(m.unitPrice) || (st ? num_(st.unitPrice) : num_(it.unitPrice))
  };
}

/** วันตามที่หน้าเบิกแสดง — ไม่เลื่อนวันที่ที่มีเวลาต่อท้ายไปวันถัดไป */
function slipDay_(v) {
  var s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return toIsoDate_(v);
}

/** ยอดเบิกในสรุป = ใบเบิกจากคลังเท่านั้น ไม่เอารายการเคลื่อนไหวที่ซ้ำหรือเกินมาบวก */
function alignSlipIssues_(moves, transfers, tLines) {
  var heads = indexById_(transfers || []);
  var locHint = {};
  (moves || []).forEach(function (m) {
    if (m && m.refId && m.type === 'ISSUE' && m.location) locHint[m.refId] = m.location;
  });
  var out = [];
  (moves || []).forEach(function (m) {
    if (!m || m.type === 'ISSUE' || m.type === 'RETURN') return;
    out.push(Object.assign({}, m));
  });
  var grouped = {};
  (tLines || []).forEach(function (l) {
    if (!l || !heads[l.transferId] || !(num_(l.qty) > 0)) return;
    var key = String(l.id || '') || (String(l.transferId) + '|' + String(l.stockId || '') + '|' + String(l.itemId || ''));
    grouped[key] = l;
  });
  var byTransfer = {};
  Object.keys(grouped).forEach(function (k) {
    var l = grouped[k];
    var same = String(l.transferId) + '|' + String(l.stockId || '') + '|' + String(l.itemId || '');
    if (!byTransfer[l.transferId]) byTransfer[l.transferId] = { order: [], seen: {} };
    if (byTransfer[l.transferId].seen[same]) return;
    byTransfer[l.transferId].seen[same] = 1;
    byTransfer[l.transferId].order.push(l);
  });
  Object.keys(byTransfer).forEach(function (tid) {
    var tr = heads[tid];
    var lines = byTransfer[tid].order;
    var day = slipDay_(tr.date);
    var loc = tr.location ? normalizeLoc_(tr.location) : (locHint[tid] || LOC_MAIN);
    var prepared = lines.map(function (l) {
      var qty = num_(l.qty);
      var price = num_(l.unitPrice);
      var amt = num_(l.amount);
      if (!(amt > 0)) amt = round2_(qty * price);
      return { line: l, qty: qty, price: price, amt: amt };
    });
    var sumAmt = prepared.reduce(function (s, row) { return s + row.amt; }, 0);
    var target = round2_(num_(tr.totalValue));
    var scale = (target > 0 && sumAmt > 0 && Math.abs(sumAmt - target) > 0.009) ? (target / sumAmt) : 1;
    prepared.forEach(function (row) {
      var amt = scale === 1 ? round2_(row.amt) : round2_(row.amt * scale);
      out.push({
        id: row.line.id || ('iss-' + tid),
        date: day || toIsoDate_(tr.date),
        type: 'ISSUE',
        location: loc,
        itemId: row.line.itemId,
        stockId: row.line.stockId || '',
        qtyChange: -row.qty,
        unitPrice: row.qty ? (amt / row.qty) : row.price,
        amount: amt,
        refId: tid,
        notes: ''
      });
    });
  });
  return out;
}

function reportMoves_() {
  return alignSlipIssues_(
    readObjects_('Movements'),
    readObjects_('Transfers'),
    readObjects_('TransferLines')
  );
}

function ensureReportRow_(map, itemId, packSize, unitPrice, items) {
  var it = items[itemId];
  if (!it) return null;
  var key = reportRowKey_(itemId, packSize, unitPrice);
  if (!map[key]) {
    map[key] = {
      item: {
        id: it.id,
        name: it.name,
        category: it.category,
        packSize: preferSpacedPack_(String(packSize || it.packSize || '')),
        unitPrice: num_(unitPrice) || num_(it.unitPrice)
      },
      opening: 0,
      received: 0,
      issued: 0,
      adjusted: 0,
      periodChange: 0,
      periodChangeValue: 0,
      remain: 0,
      receivedValue: 0,
      issuedValue: 0,
      adjustedValue: 0,
      remainValue: 0,
      openingValue: 0
    };
  }
  return map[key];
}

function apiMonthReport_(p) {
  var loc = reportLocation_(p);
  var rr = reportRange_(p);
  var range = { start: rr.start, end: rr.end };
  var items = normalizeItemPacks_(readObjects_('Items'), false).filter(function (i) { return i.active !== '0'; });
  var itemMap = indexById_(items);
  var stock = readObjects_('Stock');
  var stockById = indexById_(stock);
  var moves = reportMoves_();
  var byKey = {};
  stock.forEach(function (s) {
    if (s.location !== loc || !itemMap[s.itemId]) return;
    var row = ensureReportRow_(byKey, s.itemId, reportLotPack_(s.packSize, itemMap[s.itemId]), s.unitPrice, itemMap);
    if (!row) return;
    row.remain += num_(s.qty);
    row.remainValue += num_(s.qty) * num_(s.unitPrice);
  });
  moves.forEach(function (m) {
    if (m.location !== loc || !itemMap[m.itemId]) return;
    if (!shouldCountMovement_(m)) return;
    var lot = moveReportLot_(m, stockById, itemMap);
    var row = ensureReportRow_(byKey, m.itemId, lot.packSize, lot.unitPrice, itemMap);
    if (!row) return;
    var d = m.date;
    var ch = num_(m.qtyChange);
    if (skipExtOpeningPeriod_(m, d, range.end, function () {
      row.remain -= ch;
      row.remainValue -= ch * num_(m.unitPrice);
    })) return;
    if (d > range.end) {
      row.remain -= ch;
      row.remainValue -= ch * num_(m.unitPrice);
    } else if (d >= range.start && d <= range.end) {
      var price = num_(m.unitPrice);
      row.periodChange += ch;
      row.periodChangeValue += ch * price;
      row.received += reportPeriodReceive_(m, ch, loc);
      row.receivedValue += reportPeriodReceive_(m, ch, loc) * price;
      row.issued += reportPeriodIssue_(m, ch);
      row.issuedValue += issueMoney_(m, reportPeriodIssue_(m, ch));
    }
  });
  Object.keys(byKey).forEach(function (key) {
    var r = byKey[key];
    r.opening = round4_(r.remain - r.periodChange);
    r.openingValue = round2_(r.remainValue - r.periodChangeValue);
    r.adjusted = round4_(r.periodChange - r.received + r.issued);
    r.adjustedValue = round2_(r.periodChangeValue - r.receivedValue + r.issuedValue);
    r.remain = round4_(r.remain);
    r.received = round4_(r.received);
    r.issued = round4_(r.issued);
    r.receivedValue = round2_(r.receivedValue);
    r.issuedValue = round2_(r.issuedValue);
    r.remainValue = round2_(r.remainValue);
  });
  var allRows = Object.keys(byKey).map(function (k) { return byKey[k]; });
  var groups = [];
  CATEGORIES.forEach(function (cat) {
    var rows = allRows.filter(function (r) { return r.item.category === cat; })
      .filter(function (r) { return r.opening || r.received || r.issued || r.adjusted || r.remain; })
      .sort(function (a, b) {
        return String(a.item.name).localeCompare(String(b.item.name), 'th') ||
          String(a.item.packSize).localeCompare(String(b.item.packSize), 'th') ||
          num_(a.item.unitPrice) - num_(b.item.unitPrice);
      });
    if (rows.length) {
      groups.push({
        category: cat,
        rows: rows,
        totalValue: round2_(rows.reduce(function (s, r) { return s + r.remainValue; }, 0)),
        receivedValue: round2_(rows.reduce(function (s, r) { return s + r.receivedValue; }, 0)),
        issuedValue: round2_(rows.reduce(function (s, r) { return s + r.issuedValue; }, 0))
      });
    }
  });
  var extra = allRows.filter(function (r) { return CATEGORIES.indexOf(r.item.category) < 0; })
      .filter(function (r) { return r.opening || r.received || r.issued || r.adjusted || r.remain; })
      .sort(function (a, b) {
        return String(a.item.name).localeCompare(String(b.item.name), 'th') ||
          String(a.item.packSize).localeCompare(String(b.item.packSize), 'th');
      });
  if (extra.length) {
      groups.push({
        category: 'อื่น ๆ',
        rows: extra,
        totalValue: round2_(extra.reduce(function (s, r) { return s + r.remainValue; }, 0)),
        receivedValue: round2_(extra.reduce(function (s, r) { return s + r.receivedValue; }, 0)),
        issuedValue: round2_(extra.reduce(function (s, r) { return s + r.issuedValue; }, 0))
      });
  }
  var issueGroups = reportIssueGroups_(moves, itemMap, stockById, loc, range);
  var summary = {
    openingValue: round2_(allRows.reduce(function (s, r) { return s + r.openingValue; }, 0)),
    openingQty: round4_(allRows.reduce(function (s, r) { return s + r.opening; }, 0)),
    receivedValue: round2_(groups.reduce(function (s, g) { return s + g.receivedValue; }, 0)),
    issuedValue: round2_(groups.reduce(function (s, g) { return s + g.issuedValue; }, 0)),
    remainValue: round2_(groups.reduce(function (s, g) { return s + g.totalValue; }, 0)),
    receivedQty: round4_(allRows.reduce(function (s, r) { return s + r.received; }, 0)),
    issuedQty: round4_(allRows.reduce(function (s, r) { return s + r.issued; }, 0)),
    remainQty: round4_(allRows.reduce(function (s, r) { return s + r.remain; }, 0))
  };
  return {
    monthKey: rr.monthKey,
    label: rr.label,
    location: loc,
    locationLabel: LOC_LABEL[loc],
    range: range,
    settings: readSettings_(),
    summary: summary,
    groups: groups,
    issueGroups: issueGroups,
    grandTotal: summary.remainValue
  };
}

function apiMoneyReport_(p) {
  var loc = reportLocation_(p);
  var rr = reportRange_(p);
  var range = { start: rr.start, end: rr.end };
  var items = indexById_(normalizeItemPacks_(readObjects_('Items'), false));
  var stock = readObjects_('Stock');
  var moves = reportMoves_();
  var map = {};
  CATEGORIES.forEach(function (c) {
    map[c] = { category: c, opening: 0, receive: 0, used: 0, remain: 0, periodChange: 0 };
  });
  stock.forEach(function (s) {
    if (s.location !== loc) return;
    var it = items[s.itemId] || {};
    var cat = it.category || 'อื่น ๆ';
    if (!map[cat]) map[cat] = { category: cat, opening: 0, receive: 0, used: 0, remain: 0 };
    map[cat].remain += num_(s.qty) * num_(s.unitPrice);
  });
  moves.forEach(function (m) {
    if (m.location !== loc) return;
    if (!shouldCountMovement_(m)) return;
    var it = items[m.itemId] || {};
    var cat = it.category || 'อื่น ๆ';
    if (!map[cat]) map[cat] = { category: cat, opening: 0, receive: 0, used: 0, remain: 0, periodChange: 0 };
    var d = m.date;
    var ch = num_(m.qtyChange);
    var val = ch * num_(m.unitPrice);
    if (skipExtOpeningPeriod_(m, d, range.end, function () {
      map[cat].remain -= val;
    })) return;
    if (d > range.end) {
      map[cat].remain -= val;
    } else if (d >= range.start && d <= range.end) {
      var price = num_(m.unitPrice);
      map[cat].periodChange += ch * price;
      map[cat].receive += reportPeriodReceive_(m, ch, loc) * price;
      map[cat].used += issueMoney_(m, reportPeriodIssue_(m, ch));
    }
  });
  var rows = Object.keys(map).map(function (c) {
    var r = map[c];
    r.remain = round2_(r.remain);
    r.receive = round2_(r.receive);
    r.used = round2_(r.used);
    r.opening = round2_(r.remain - (r.periodChange || 0));
    return r;
  }).filter(function (r) { return r.opening || r.receive || r.used || r.remain; });
  return {
    monthKey: rr.monthKey,
    label: rr.label,
    location: loc,
    locationLabel: LOC_LABEL[loc],
    range: range,
    settings: readSettings_(),
    rows: rows,
    totals: {
      opening: round2_(rows.reduce(function (s, r) { return s + r.opening; }, 0)),
      receive: round2_(rows.reduce(function (s, r) { return s + r.receive; }, 0)),
      used: round2_(rows.reduce(function (s, r) { return s + r.used; }, 0)),
      remain: round2_(rows.reduce(function (s, r) { return s + r.remain; }, 0))
    }
  };
}

function apiImportSeed_(p) {
  if (typeof getSeedMedicine !== 'function') {
    throw new Error('ไม่พบชุดข้อมูลตั้งต้นในสคริปต์');
  }
  if (String(readSettings_().imported) === '1' && !p.force) {
    return { ok: false, message: 'นำเข้าไปแล้ว หากต้องการนำเข้าใหม่ให้ยืนยันทับข้อมูล' };
  }
  var med = getSeedMedicine();
  var quarter = getSeedQuarter();
  var money = getSeedMoney();
  var items = [];
  var stock = [];
  var moves = [];
  var reqs = [];
  var itemMap = {};
  function upsert(row, extra) {
    extra = extra || {};
    if (!row.name || row.name === 'วัสดุทางการแพทย์' || row.name === 'รายการยา') return;
    var key = [row.name, row.packSize || '', row.category || ''].join('|').toLowerCase();
    var item = itemMap[key];
    if (!item) {
      item = {
        id: nextId_('I'),
        code: '',
        name: row.name,
        form: '',
        category: row.category,
        valueCategory: valueCategoryOf_(row.category),
        packSize: preferSpacedPack_(row.packSize || ''),
        unit: extra.unit || preferSpacedPack_(row.packSize || ''),
        unitPrice: num_(row.unitPrice),
        yearQuota: 0,
        lowStock: 0,
        active: '1',
        notes: ''
      };
      items.push(item);
      itemMap[key] = item;
    } else {
      if (num_(row.unitPrice) && !num_(item.unitPrice)) item.unitPrice = num_(row.unitPrice);
      if (row.packSize) item.packSize = preferSpacedPack_(row.packSize);
    }
    var remain = num_(row.remain);
    var price = num_(row.unitPrice) || num_(item.unitPrice);
    if (remain > 0) {
      var lot = addStock_(stock, item.id, LOC_MAIN, remain, price, '', 'ยอดยกมา พ.ค.69', preferSpacedPack_(item.packSize || row.packSize || ''));
      var amt = round2_(remain * price);
      moves.push(movement_('OPENING', '2026-05-31', LOC_MAIN, item.id, lot.id, remain, price, amt, 'SEED', 'เปิดระบบ'));
    }
    if (num_(row.request) > 0) reqs.push({ monthKey: '2569-05', itemId: item.id, qty: num_(row.request) });
    return item;
  }
  med.forEach(function (r) { upsert(r); });
  quarter.forEach(function (r) { upsert(r, {}); });
  items = normalizeItemPacks_(items);
  writeObjects_('Items', items);
  writeObjects_('Stock', stock);
  writeObjects_('Movements', moves);
  writeObjects_('MonthlyRequests', reqs);
  writeObjects_('Receipts', []);
  writeObjects_('ReceiptLines', []);
  writeObjects_('Transfers', []);
  writeObjects_('TransferLines', []);
  writeObjects_('ExtReceipts', []);
  writeObjects_('ExtReceiptLines', []);
  writeObjects_('Adjustments', []);
  writeObjects_('AdjustmentLines', []);
  setSetting_('imported', '1');
  setSetting_('moneyOpenMonth', money.asOf);
  return {
    ok: true,
    itemCount: items.length,
    stockLots: stock.length,
    message: 'นำเข้า ' + items.length + ' รายการ จากไฟล์เดิมแล้ว'
  };
}

function buildDashboard_(items, stock, receipts, transfers) {
  var itemMap = indexById_(items);
  var mainVal = calcMainStockValue_(stock);
  var extVal = 0;
  var byCat = {};
  CATEGORIES.forEach(function (c) { byCat[c] = 0; });
  var expiry = [];
  var settings = readSettings_();
  stock.forEach(function (s) {
    var q = num_(s.qty);
    if (q <= 0) return;
    var amt = round2_(q * num_(s.unitPrice));
    var it = itemMap[s.itemId] || {};
    if (s.location === LOC_EXT) {
      extVal += amt;
      if (isNearExpiry_(s.expiry, settings)) {
        expiry.push({ name: it.name, expiry: formatDate_(s.expiry), qty: q, location: LOC_LABEL.EXT });
      }
      return;
    }
    if (s.location !== LOC_MAIN) return;
    var cat = it.category || 'อื่น ๆ';
    byCat[cat] = round2_((byCat[cat] || 0) + amt);
    if (isNearExpiry_(s.expiry, settings)) {
      expiry.push({ name: it.name, expiry: formatDate_(s.expiry), qty: q, location: LOC_LABEL.MAIN });
    }
  });
  var byValue = Object.keys(byCat).map(function (c) {
    return { category: c, value: round2_(byCat[c] || 0) };
  }).filter(function (x) { return x.value > 0; });
  return {
    mainValue: round2_(mainVal),
    extValue: round2_(extVal),
    totalValue: round2_(mainVal + extVal),
    byValue: byValue,
    expiry: expiry.slice(0, 12),
    receiptCount: receipts.length,
    transferCount: transfers.length
  };
}

function addStock_(stock, itemId, location, qty, price, expiry, lotNote, packSize) {
  expiry = expiry || '';
  price = num_(price);
  packSize = preferSpacedPack_(String(packSize || ''));
  var packKey = packKey_(packSize);
  var found = stock.filter(function (s) {
    return s.itemId === itemId && s.location === location && num_(s.unitPrice) === price &&
      String(s.expiry || '') === expiry && packKey_(s.packSize) === packKey;
  })[0];
  if (found) {
    found.qty = round4_(num_(found.qty) + num_(qty));
    if (packSize && !found.packSize) found.packSize = packSize;
    return found;
  }
  var row = {
    id: nextId_('S'),
    itemId: itemId,
    location: location,
    qty: round4_(num_(qty)),
    unitPrice: price,
    packSize: packSize,
    expiry: expiry,
    lotNote: lotNote || ''
  };
  stock.push(row);
  return row;
}

function movement_(type, date, location, itemId, stockId, qtyChange, price, amount, refId, notes) {
  return {
    id: nextId_('M'),
    date: toIsoDate_(date),
    type: type,
    location: location,
    itemId: itemId,
    stockId: stockId || '',
    qtyChange: num_(qtyChange),
    unitPrice: num_(price),
    amount: num_(amount),
    refId: refId || '',
    notes: notes || ''
  };
}

function parseQty_(text) {
  var raw = String(text == null ? '' : text).trim();
  if (!raw) return { packs: 0, size: 1, raw: '' };
  var m = raw.replace(/,/g, '').match(/^\s*(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d+(?:\.\d+)?)?/ );
  if (m) {
    return { packs: Number(m[1]), size: m[2] ? Number(m[2]) : 1, raw: raw };
  }
  var n = Number(raw.replace(/[^\d.]/g, ''));
  return { packs: isNaN(n) ? 0 : n, size: 1, raw: raw };
}

function preferSpacedPack_(v) {
  return String(v || '').trim();
}

function packKey_(v) {
  return String(v || '').replace(/\s+/g, '').toLowerCase();
}

function normalizeItemPacks_(items, persist) {
  if (persist == null) persist = true;
  var bestByKey = {};
  items.forEach(function (it) {
    var p = String(it.packSize || '').trim();
    if (!p) return;
    var k = packKey_(p);
    if (!bestByKey[k]) {
      bestByKey[k] = p;
      return;
    }
    var cur = bestByKey[k];
    var scNew = (p.match(/\s/g) || []).length;
    var scCur = (cur.match(/\s/g) || []).length;
    if (scNew > scCur) bestByKey[k] = p;
  });
  var changed = false;
  items.forEach(function (it) {
    var p = String(it.packSize || '').trim();
    if (!p) return;
    var pref = bestByKey[packKey_(p)];
    if (pref && pref !== p) {
      it.packSize = pref;
      changed = true;
    }
  });
  if (changed && persist) writeObjects_('Items', items);
  return items;
}

function valueCategoryOf_(cat) {
  if (cat === 'เวชภัณฑ์ที่มิใช่ยา') return 'เวชภัณฑ์ที่มิใช่ยา';
  if (String(cat).indexOf('วัคซีน') >= 0) return 'วัคซีน';
  if (String(cat).indexOf('วัสดุ') >= 0) return 'วัสดุทางการแพทย์';
  return cat || 'ยาเม็ด';
}

function ensureDb_() {
  var def = {
    unitName: 'โรงพยาบาลส่งเสริมสุขภาพตำบลบ้านทรายขาว',
    unitSub: 'ต.ทรายขาว อ.คลองท่อม จ.กระบี่',
    approverName: '',
    approverPosition: 'ผู้อำนวยการโรงพยาบาลส่งเสริมสุขภาพตำบล',
    requesterName: 'นายอรรถพร พิรุณรัตน์',
    requesterPosition: 'นักวิชาการสาธารณสุขชำนาญการ',
    receiverName: '',
    receiverPosition: '',
    issuerName: 'นางสาวสุภารัตน์ จงรักษ์',
    issuerPosition: '',
    imported: '0',
    loginUsers: '["Napatsorn"]',
    defaultLowStock: '10',
    expiryWarnMonths: '6',
    historyFromDate: HISTORY_FROM_DATE_
    ,logoDataUrl: ''
    ,climateWeekendAlert: '1'
  };
  var cur = readSettings_();
  var changed = false;
  Object.keys(def).forEach(function (k) {
    if (cur[k] == null || cur[k] === '') {
      cur[k] = def[k];
      changed = true;
    }
  });
  if (!cur.loginUsers) {
    cur.loginUsers = '["Napatsorn"]';
    changed = true;
  }
  if (changed) {
    SETTINGS_CACHE_ = cur;
    SETTINGS_DIRTY_ = true;
    flushSettings_();
  }
}

function readSettings_() {
  if (SETTINGS_CACHE_) return SETTINGS_CACHE_;
  SETTINGS_CACHE_ = DB.readSettingsObj();
  return SETTINGS_CACHE_;
}

function getSetting_(key, fallback) {
  var v = readSettings_()[key];
  return v == null || v === '' ? fallback : v;
}

function setSetting_(key, value) {
  var o = readSettings_();
  o[key] = value;
  SETTINGS_CACHE_ = o;
  SETTINGS_DIRTY_ = true;
}

function flushSettings_() {
  if (!SETTINGS_DIRTY_ || !SETTINGS_CACHE_) return;
  DB.writeSettingsObj(SETTINGS_CACHE_);
  SETTINGS_DIRTY_ = false;
}

function nextId_(prefix) {
  if (!SEQ_CACHE_) {
    SEQ_CACHE_ = DB.readSeqObj();
  }
  SEQ_CACHE_[prefix] = (SEQ_CACHE_[prefix] || 0) + 1;
  var n = String(SEQ_CACHE_[prefix]);
  return prefix + '-' + (n.length >= 4 ? n : ('0000' + n).slice(-4));
}

function flushSeq_() {
  if (!SEQ_CACHE_) return;
  DB.writeSeqObj(SEQ_CACHE_);
}

function readObjects_(name) {
  if (name === 'Settings') {
    var o = DB.readSettingsObj();
    return Object.keys(o).map(function (k) { return { key: k, value: o[k] }; });
  }
  if (name === 'Seq') {
    var seq = DB.readSeqObj();
    return Object.keys(seq).map(function (k) { return { name: k, n: seq[k] }; });
  }
  return DB.readObjects(name);
}

function writeObjects_(name, rows) {
  if (name === 'Settings') {
    var o = {};
    rows.forEach(function (r) { o[r.key] = r.value; });
    DB.writeSettingsObj(o);
    SETTINGS_CACHE_ = o;
    SETTINGS_DIRTY_ = false;
    return;
  }
  if (name === 'Seq') {
    var seq = {};
    rows.forEach(function (r) { seq[r.name] = r.n; });
    DB.writeSeqObj(seq);
    return;
  }
  DB.writeObjects(name, rows);
  if (name === 'Items' || name === 'Stock') invalidateStockCaches_();
}

function findById_(rows, id) {
  for (var i = 0; i < rows.length; i++) if (String(rows[i].id) === String(id)) return rows[i];
  return null;
}

function indexById_(rows) {
  var o = {};
  rows.forEach(function (r) { o[r.id] = r; });
  return o;
}

function num_(v) {
  if (v === '' || v == null) return 0;
  var n = Number(v);
  return isNaN(n) ? 0 : n;
}

function round2_(n) { return Math.round((num_(n) + Number.EPSILON) * 100) / 100; }
function round4_(n) { return Math.round((num_(n) + Number.EPSILON) * 10000) / 10000; }

function pad2_(n) { return ('0' + n).slice(-2); }

function nowIso_() {
  var d = new Date();
  return d.getFullYear() + '-' + pad2_(d.getMonth() + 1) + '-' + pad2_(d.getDate()) + ' ' + pad2_(d.getHours()) + ':' + pad2_(d.getMinutes()) + ':' + pad2_(d.getSeconds());
}

/** ปฏิทินวันในโซนไทย (+07) — กันวันที่จาก Sheets (UTC ISO) เลื่อนถอย 1 วัน */
function thaiCalendarIsoFromMs_(ms) {
  var t = Number(ms) + (7 * 60 * 60 * 1000);
  var u = new Date(t);
  return u.getUTCFullYear() + '-' + pad2_(u.getUTCMonth() + 1) + '-' + pad2_(u.getUTCDate());
}

function toIsoDate_(v) {
  if (!v) return '';
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v)) {
    return thaiCalendarIsoFromMs_(v.getTime());
  }
  var s = String(v).trim();
  var m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (m) {
    var y = Number(m[3]);
    if (y > 2400) y -= 543;
    if (y < 100) y += 2500 - 543;
    return y + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  }
  // วันที่อย่างเดียว YYYY-MM-DD — ใช้ตามที่พิมพ์ (ไม่แปลง timezone)
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // จาก Google Sheets / JSON: "2026-09-22T17:00:00.000Z" = เที่ยงคืนไทยของวันถัดไป
  if (/^\d{4}-\d{2}-\d{2}[T\s]/.test(s)) {
    var dt = new Date(s);
    if (!isNaN(dt.getTime())) return thaiCalendarIsoFromMs_(dt.getTime());
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return s;
}

function formatDate_(v) {
  var iso = toIsoDate_(v);
  if (!iso) return '';
  if (typeof ThDate !== 'undefined' && ThDate.formatDateLong) {
    var label = ThDate.formatDateLong(iso);
    if (label && label !== 'เลือกวันที่') return label;
  }
  var p = iso.split('-');
  if (p.length !== 3) return iso;
  return p[2] + '/' + p[1] + '/' + (Number(p[0]) + 543) + ' (ค.ศ. ' + p[0] + ')';
}

function getExpiryWarnMonths_(settings) {
  settings = settings || readSettings_();
  var n = Math.round(num_(settings.expiryWarnMonths));
  if (!n || n < 1) n = 6;
  return Math.min(60, n);
}

function todayIsoDate_() {
  return toIsoDate_(new Date());
}

function getHistoryFromDate_(settings) {
  settings = settings || readSettings_();
  return toIsoDate_(settings.historyFromDate) || HISTORY_FROM_DATE_;
}

function docInHistory_(dateIso) {
  var cut = getHistoryFromDate_();
  var d = toIsoDate_(dateIso);
  if (!cut) return true;
  return !!(d && d >= cut);
}

function filterHistoryDocs_(docs) {
  return (docs || []).filter(function (d) {
    return docInHistory_(d.date || d.createdAt);
  });
}

function skipExtOpeningPeriod_(m, d, rangeEnd, rollback) {
  if (!m || m.type !== 'EXT_OPENING') return false;
  if (d && rangeEnd && d > rangeEnd && rollback) rollback();
  return true;
}

function shouldCountMovement_(m) {
  if (!m) return false;
  var cut = getHistoryFromDate_();
  if (cut) {
    var d = toIsoDate_(m.date);
    if (!d || d < cut) return false;
  }
  if (m.type === 'OPENING') return false;
  if (String(m.refId || '') === 'SEED') return false;
  if (String(m.notes || '').indexOf('เปิดระบบ') >= 0) return false;
  return true;
}

function climateSlotLabel_(slot) {
  return slot === 'pm' ? '16:00 น.' : '08:30 น.';
}

function apiListClimateLogs_(p) {
  var from = toIsoDate_(p && p.from);
  var to = toIsoDate_(p && p.to);
  var rows = readObjects_('ClimateLogs').slice().filter(function (r) {
    var d = toIsoDate_(r.date);
    if (!d) return false;
    if (from && d < from) return false;
    if (to && d > to) return false;
    return true;
  }).sort(function (a, b) {
    var da = String(a.date || '');
    var db = String(b.date || '');
    if (da !== db) return db.localeCompare(da);
    return String(a.slot || '') === 'am' ? -1 : 1;
  });
  return { logs: rows };
}

function apiSaveClimateLog_(p) {
  var date = toIsoDate_(p && p.date);
  var slot = String((p && p.slot) || '').toLowerCase() === 'pm' ? 'pm' : 'am';
  var temp = Number(p && p.temperature);
  var hum = Number(p && p.humidity);
  if (!date) throw new Error('กรุณาเลือกวันที่');
  if (date > todayIsoDate_()) throw new Error('บันทึกวันล่วงหน้าไม่ได้ — เลือกวันนี้หรือวันที่ย้อนหลัง');
  if (isNaN(temp) || temp < -20 || temp > 60) throw new Error('อุณหภูมิไม่ถูกต้อง (°C)');
  if (isNaN(hum) || hum < 0 || hum > 100) throw new Error('ความชื้นไม่ถูกต้อง (%RH)');
  var rows = readObjects_('ClimateLogs');
  var existing = null;
  for (var i = 0; i < rows.length; i++) {
    if (toIsoDate_(rows[i].date) === date && rows[i].slot === slot) {
      existing = rows[i];
      break;
    }
  }
  var row = {
    id: existing ? existing.id : nextId_('CL'),
    date: date,
    slot: slot,
    temperature: String(Math.round(temp * 10) / 10),
    humidity: String(Math.round(hum * 10) / 10),
    recordedBy: String((p && p.recordedBy) || ''),
    recordedAt: new Date().toISOString(),
    notes: String((p && p.notes) || '')
  };
  if (existing) {
    rows = rows.map(function (r) { return r.id === existing.id ? row : r; });
  } else {
    rows.push(row);
  }
  writeObjects_('ClimateLogs', rows);
  if (typeof RemoteDB !== 'undefined' && RemoteDB.holdClimateUpsert) RemoteDB.holdClimateUpsert(row);
  return { ok: true, log: row };
}

function apiDeleteClimateLog_(p) {
  var id = String((p && p.id) || '');
  if (!id) throw new Error('ไม่พบรหัสรายการ');
  var all = readObjects_('ClimateLogs');
  var removed = null;
  for (var i = 0; i < all.length; i++) {
    if (all[i].id === id) { removed = all[i]; break; }
  }
  writeObjects_('ClimateLogs', all.filter(function (r) { return r.id !== id; }));
  if (typeof RemoteDB !== 'undefined' && RemoteDB.holdClimateDelete) RemoteDB.holdClimateDelete(id, removed);
  return { ok: true };
}

function apiClimateReport_(p) {
  var mode = String((p && p.mode) || 'day');
  var settings = readSettings_();
  var logs = readObjects_('ClimateLogs').slice().sort(function (a, b) {
    var da = String(a.date || '');
    var db = String(b.date || '');
    if (da !== db) return da.localeCompare(db);
    return String(a.slot || '') === 'am' ? -1 : 1;
  });

  function statsOf(list) {
    if (!list.length) {
      return { count: 0, avgTemp: null, minTemp: null, maxTemp: null, avgHum: null, minHum: null, maxHum: null };
    }
    var temps = list.map(function (r) { return Number(r.temperature); }).filter(function (n) { return !isNaN(n); });
    var hums = list.map(function (r) { return Number(r.humidity); }).filter(function (n) { return !isNaN(n); });
    function avg(arr) {
      if (!arr.length) return null;
      return Math.round((arr.reduce(function (s, x) { return s + x; }, 0) / arr.length) * 10) / 10;
    }
    return {
      count: list.length,
      avgTemp: avg(temps),
      minTemp: temps.length ? Math.min.apply(null, temps) : null,
      maxTemp: temps.length ? Math.max.apply(null, temps) : null,
      avgHum: avg(hums),
      minHum: hums.length ? Math.min.apply(null, hums) : null,
      maxHum: hums.length ? Math.max.apply(null, hums) : null
    };
  }

  var points = [];
  var title = '';
  var tableRows = [];

  if (mode === 'year') {
    var year = String((p && p.year) || new Date().getFullYear());
    title = 'ปี พ.ศ. ' + (Number(year) + 543);
    var byMonth = {};
    logs.forEach(function (r) {
      var d = toIsoDate_(r.date);
      if (!d || d.slice(0, 4) !== year) return;
      var mk = d.slice(0, 7);
      if (!byMonth[mk]) byMonth[mk] = [];
      byMonth[mk].push(r);
    });
    for (var m = 1; m <= 12; m++) {
      var mk2 = year + '-' + String(m).padStart(2, '0');
      var list = byMonth[mk2] || [];
      var st = statsOf(list);
      var label = m + '/' + (Number(year) + 543);
      points.push({
        key: mk2,
        label: label,
        temperature: st.avgTemp,
        humidity: st.avgHum,
        count: st.count
      });
      if (st.count) {
        tableRows.push({
          label: label,
          amTemp: '', amHum: '', pmTemp: '', pmHum: '',
          avgTemp: st.avgTemp, avgHum: st.avgHum, count: st.count
        });
      }
    }
  } else if (mode === 'month') {
    var monthKey = String((p && p.month) || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(monthKey)) {
      var now = new Date();
      monthKey = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
    }
    var y = Number(monthKey.slice(0, 4));
    var mo = Number(monthKey.slice(5, 7));
    title = 'เดือน ' + (['', 'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'][mo] || mo) + ' พ.ศ. ' + (y + 543);
    var daysInMonth = new Date(y, mo, 0).getDate();
    var byDay = {};
    logs.forEach(function (r) {
      var d = toIsoDate_(r.date);
      if (!d || d.slice(0, 7) !== monthKey) return;
      if (!byDay[d]) byDay[d] = { am: null, pm: null };
      byDay[d][r.slot === 'pm' ? 'pm' : 'am'] = r;
    });
    for (var day = 1; day <= daysInMonth; day++) {
      var dKey = monthKey + '-' + String(day).padStart(2, '0');
      var pair = byDay[dKey] || { am: null, pm: null };
      var dayLogs = [pair.am, pair.pm].filter(Boolean);
      var st2 = statsOf(dayLogs);
      points.push({
        key: dKey,
        label: String(day),
        temperature: st2.avgTemp,
        humidity: st2.avgHum,
        tempAm: pair.am ? Number(pair.am.temperature) : null,
        tempPm: pair.pm ? Number(pair.pm.temperature) : null,
        humAm: pair.am ? Number(pair.am.humidity) : null,
        humPm: pair.pm ? Number(pair.pm.humidity) : null,
        count: dayLogs.length
      });
      if (dayLogs.length) {
        tableRows.push({
          label: day + '/' + mo + '/' + (y + 543),
          amTemp: pair.am ? pair.am.temperature : '—',
          amHum: pair.am ? pair.am.humidity : '—',
          pmTemp: pair.pm ? pair.pm.temperature : '—',
          pmHum: pair.pm ? pair.pm.humidity : '—',
          avgTemp: st2.avgTemp,
          avgHum: st2.avgHum,
          count: dayLogs.length
        });
      }
    }
  } else {
    // day mode: last 14 days ending at selected date (or today)
    var end = toIsoDate_(p && p.date) || todayIsoDate_();
    var endDt = new Date(end + 'T12:00:00+07:00');
    var startDt = new Date(endDt.getTime());
    startDt.setDate(startDt.getDate() - 13);
    var start = toIsoDate_(startDt);
    title = 'รายวัน (14 วันล่าสุดถึง ' + end + ')';
    var byDay2 = {};
    logs.forEach(function (r) {
      var d = toIsoDate_(r.date);
      if (!d || d < start || d > end) return;
      if (!byDay2[d]) byDay2[d] = { am: null, pm: null };
      byDay2[d][r.slot === 'pm' ? 'pm' : 'am'] = r;
    });
    for (var i = 0; i < 14; i++) {
      var cur = new Date(startDt.getTime());
      cur.setDate(startDt.getDate() + i);
      var dKey2 = toIsoDate_(cur);
      var pair2 = byDay2[dKey2] || { am: null, pm: null };
      var dayLogs2 = [pair2.am, pair2.pm].filter(Boolean);
      var st3 = statsOf(dayLogs2);
      var dParts = dKey2.split('-');
      var label2 = Number(dParts[2]) + '/' + Number(dParts[1]);
      points.push({
        key: dKey2,
        label: label2,
        temperature: st3.avgTemp,
        humidity: st3.avgHum,
        tempAm: pair2.am ? Number(pair2.am.temperature) : null,
        tempPm: pair2.pm ? Number(pair2.pm.temperature) : null,
        humAm: pair2.am ? Number(pair2.am.humidity) : null,
        humPm: pair2.pm ? Number(pair2.pm.humidity) : null,
        count: dayLogs2.length
      });
      if (dayLogs2.length) {
        tableRows.push({
          label: label2 + '/' + (Number(dParts[0]) + 543),
          amTemp: pair2.am ? pair2.am.temperature : '—',
          amHum: pair2.am ? pair2.am.humidity : '—',
          pmTemp: pair2.pm ? pair2.pm.temperature : '—',
          pmHum: pair2.pm ? pair2.pm.humidity : '—',
          avgTemp: st3.avgTemp,
          avgHum: st3.avgHum,
          count: dayLogs2.length
        });
      }
    }
  }

  var allForStats = [];
  points.forEach(function (pt) {
    if (pt.tempAm != null) allForStats.push({ temperature: pt.tempAm, humidity: pt.humAm });
    if (pt.tempPm != null) allForStats.push({ temperature: pt.tempPm, humidity: pt.humPm });
    else if (pt.temperature != null && pt.count && mode === 'year') {
      allForStats.push({ temperature: pt.temperature, humidity: pt.humidity });
    }
  });
  // Prefer raw logs in range for accurate stats
  var rangeLogs = [];
  if (mode === 'year') {
    var yr = String((p && p.year) || new Date().getFullYear());
    rangeLogs = logs.filter(function (r) { return String(r.date || '').slice(0, 4) === yr; });
  } else if (mode === 'month') {
    var mk3 = String((p && p.month) || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(mk3)) {
      var nowMk = new Date();
      mk3 = nowMk.getFullYear() + '-' + String(nowMk.getMonth() + 1).padStart(2, '0');
    }
    rangeLogs = logs.filter(function (r) { return String(toIsoDate_(r.date) || '').slice(0, 7) === mk3; });
  } else {
    var end2 = toIsoDate_(p && p.date) || todayIsoDate_();
    var endDt2 = new Date(end2 + 'T12:00:00+07:00');
    var startDt2 = new Date(endDt2.getTime());
    startDt2.setDate(startDt2.getDate() - 13);
    var start2 = toIsoDate_(startDt2);
    rangeLogs = logs.filter(function (r) {
      var d = toIsoDate_(r.date);
      return d && d >= start2 && d <= end2;
    });
  }

  return {
    mode: mode,
    title: title,
    points: points,
    tableRows: tableRows,
    stats: statsOf(rangeLogs),
    unitName: settings.unitName || '',
    unitSub: settings.unitSub || '',
    logoDataUrl: settings.logoDataUrl || ''
  };
}

function isNearExpiry_(v, settings) {
  var iso = toIsoDate_(v);
  if (!iso) return false;
  var d = new Date(iso + 'T00:00:00+07:00');
  var limit = new Date();
  limit.setMonth(limit.getMonth() + getExpiryWarnMonths_(settings));
  return d.getTime() <= limit.getTime();
}

function currentMonthKey_() {
  var now = new Date();
  var y = now.getFullYear() + 543;
  var m = now.getMonth() + 1;
  return y + '-' + ('0' + m).slice(-2);
}

function monthRange_(monthKey) {
  var p = String(monthKey).split('-');
  var be = Number(p[0]);
  var m = Number(p[1]);
  var y = be - 543;
  var start = y + '-' + ('0' + m).slice(-2) + '-01';
  var endDate = new Date(y, m, 0);
  var end = y + '-' + ('0' + m).slice(-2) + '-' + ('0' + endDate.getDate()).slice(-2);
  return { start: start, end: end };
}

function monthLabel_(monthKey) {
  var months = ['', 'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
  var p = String(monthKey).split('-');
  return months[Number(p[1])] + ' ' + p[0];
}

function rangeLabel_(startIso, endIso) {
  if (typeof ThDate !== 'undefined' && ThDate.formatDateLong) {
    var a = ThDate.formatDateLong(startIso);
    var b = ThDate.formatDateLong(endIso);
    if (a && b && a !== 'เลือกวันที่' && b !== 'เลือกวันที่') return a + ' – ' + b;
  }
  return formatDate_(startIso) + ' – ' + formatDate_(endIso);
}

function reportRange_(p) {
  var start = toIsoDate_(p.rangeStart);
  var end = toIsoDate_(p.rangeEnd);
  if (start && end) {
    if (start > end) throw new Error('วันที่เริ่มต้องไม่เกินวันที่สิ้นสุด');
    return { start: start, end: end, label: rangeLabel_(start, end), monthKey: null };
  }
  var monthKey = p.monthKey || currentMonthKey_();
  var range = monthRange_(monthKey);
  return { start: range.start, end: range.end, label: monthLabel_(monthKey), monthKey: monthKey };
}

function listMonthKeysInRange_(startIso, endIso) {
  var keys = [];
  var seen = {};
  var sp = String(startIso).slice(0, 7).split('-');
  var ep = String(endIso).slice(0, 7).split('-');
  var y = Number(sp[0]);
  var m = Number(sp[1]);
  var endY = Number(ep[0]);
  var endM = Number(ep[1]);
  if (!y || !m || !endY || !endM) return keys;
  while (y < endY || (y === endY && m <= endM)) {
    var key = (y + 543) + '-' + ('0' + m).slice(-2);
    if (!seen[key]) {
      seen[key] = 1;
      keys.push(key);
    }
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return keys;
}

function itemTrendRange_(p) {
  var lookback = Math.round(num_(p.lookbackMonths));
  var result;
  if (lookback > 0) {
    lookback = Math.max(1, Math.min(60, lookback));
    var now = new Date();
    var endY = now.getFullYear();
    var endM = now.getMonth() + 1;
    var endD = now.getDate();
    var end = endY + '-' + ('0' + endM).slice(-2) + '-' + ('0' + endD).slice(-2);
    var startDate = new Date(now.getFullYear(), now.getMonth() - lookback + 1, 1);
    var start = startDate.getFullYear() + '-' + ('0' + (startDate.getMonth() + 1)).slice(-2) + '-01';
    result = {
      start: start,
      end: end,
      label: 'ย้อนหลัง ' + lookback + ' เดือน (ถึงวันนี้)',
      lookbackMonths: lookback
    };
  } else {
    var rr = reportRange_(p);
    result = {
      start: rr.start,
      end: rr.end,
      label: rr.label,
      lookbackMonths: 0
    };
  }
  var cut = getHistoryFromDate_();
  if (cut && result.start < cut) {
    result.start = cut;
    result.label = rangeLabel_(cut, result.end) + ' · นับประวัติตั้งแต่ ' +
      (typeof ThDate !== 'undefined' && ThDate.formatDateLong ? ThDate.formatDateLong(cut) : formatDate_(cut));
  }
  return result;
}

function computeItemPeriodStats_(itemId, rangeStart, rangeEnd, packFilter, itemMap, stock, stockById, moves, loc) {
  loc = loc === LOC_EXT ? LOC_EXT : LOC_MAIN;
  var byKey = {};
  stock.forEach(function (s) {
    if (s.location !== loc || s.itemId !== itemId) return;
    var row = ensureReportRow_(byKey, s.itemId, reportLotPack_(s.packSize, itemMap[s.itemId]), s.unitPrice, itemMap);
    if (!row) return;
    if (packFilter && packKey_(row.item.packSize) !== packKey_(packFilter)) return;
    row.remain += num_(s.qty);
    row.remainValue += num_(s.qty) * num_(s.unitPrice);
  });
  moves.forEach(function (m) {
    if (m.location !== loc || m.itemId !== itemId) return;
    if (!shouldCountMovement_(m)) return;
    var lot = moveReportLot_(m, stockById, itemMap);
    var row = ensureReportRow_(byKey, m.itemId, lot.packSize, lot.unitPrice, itemMap);
    if (!row) return;
    if (packFilter && packKey_(row.item.packSize) !== packKey_(packFilter)) return;
    var d = m.date;
    var ch = num_(m.qtyChange);
    if (skipExtOpeningPeriod_(m, d, rangeEnd, function () {
      row.remain -= ch;
      row.remainValue -= ch * num_(m.unitPrice);
    })) return;
    if (d > rangeEnd) {
      row.remain -= ch;
      row.remainValue -= ch * num_(m.unitPrice);
    } else if (d >= rangeStart && d <= rangeEnd) {
      var price = num_(m.unitPrice);
      row.periodChange += ch;
      row.periodChangeValue += ch * price;
      row.received += reportPeriodReceive_(m, ch, loc);
      row.receivedValue += reportPeriodReceive_(m, ch, loc) * price;
      row.issued += reportPeriodIssue_(m, ch);
      row.issuedValue += issueMoney_(m, reportPeriodIssue_(m, ch));
    }
  });
  var rows = Object.keys(byKey).map(function (k) { return byKey[k]; });
  rows.forEach(function (r) {
    r.opening = round4_(r.remain - r.periodChange);
    r.openingValue = round2_(r.remainValue - r.periodChangeValue);
    r.adjusted = round4_(r.periodChange - r.received + r.issued);
    r.adjustedValue = round2_(r.periodChangeValue - r.receivedValue + r.issuedValue);
    r.remain = round4_(r.remain);
    r.received = round4_(r.received);
    r.issued = round4_(r.issued);
    r.receivedValue = round2_(r.receivedValue);
    r.issuedValue = round2_(r.issuedValue);
    r.remainValue = round2_(r.remainValue);
  });
  return {
    issued: round4_(rows.reduce(function (s, r) { return s + r.issued; }, 0)),
    received: round4_(rows.reduce(function (s, r) { return s + r.received; }, 0)),
    adjusted: round4_(rows.reduce(function (s, r) { return s + r.adjusted; }, 0)),
    opening: round4_(rows.reduce(function (s, r) { return s + r.opening; }, 0)),
    remain: round4_(rows.reduce(function (s, r) { return s + r.remain; }, 0)),
    issuedValue: round2_(rows.reduce(function (s, r) { return s + r.issuedValue; }, 0)),
    receivedValue: round2_(rows.reduce(function (s, r) { return s + r.receivedValue; }, 0)),
    remainValue: round2_(rows.reduce(function (s, r) { return s + r.remainValue; }, 0)),
    openingValue: round2_(rows.reduce(function (s, r) { return s + r.openingValue; }, 0)),
    packs: rows.filter(function (r) {
      return r.opening || r.received || r.issued || r.adjusted || r.remain;
    })
  };
}

function apiItemTrendReport_(p) {
  var loc = reportLocation_(p);
  var itemId = String(p.itemId || '');
  if (!itemId) throw new Error('เลือกรายการยา');
  var items = normalizeItemPacks_(readObjects_('Items'), false).filter(function (i) { return i.active !== '0'; });
  var itemMap = indexById_(items);
  var it = itemMap[itemId];
  if (!it) throw new Error('ไม่พบรายการยา');
  var packFilter = p.packSize ? preferSpacedPack_(String(p.packSize)) : '';
  var range = itemTrendRange_(p);
  var monthKeys = listMonthKeysInRange_(range.start, range.end);
  if (!monthKeys.length) throw new Error('ช่วงวันที่ไม่ถูกต้อง');
  var stock = readObjects_('Stock');
  var stockById = indexById_(stock);
  var moves = reportMoves_();
  var packMap = {};
  var months = monthKeys.map(function (mk) {
    var mr = monthRange_(mk);
    // คำนวณครั้งเดียวต่อเดือน (เดิมยิง 2 รอบ: กรองแพ็ก + ทุกแพ็ก)
    var statsAll = computeItemPeriodStats_(itemId, mr.start, mr.end, '', itemMap, stock, stockById, moves, loc);
    statsAll.packs.forEach(function (pk) {
      var key = packKey_(pk.item.packSize) + '|' + round2_(pk.item.unitPrice);
      if (!packMap[key]) {
        packMap[key] = {
          packSize: pk.item.packSize,
          unitPrice: pk.item.unitPrice,
          issued: 0,
          received: 0,
          remain: 0,
          issuedValue: 0
        };
      }
      packMap[key].issued += pk.issued;
      packMap[key].received += pk.received;
      packMap[key].issuedValue += pk.issuedValue;
      packMap[key].remain = pk.remain;
    });
    var stats = statsAll;
    if (packFilter) {
      var matched = statsAll.packs.filter(function (pk) {
        return packKey_(pk.item.packSize) === packKey_(packFilter);
      });
      stats = {
        issued: round4_(matched.reduce(function (s, r) { return s + r.issued; }, 0)),
        received: round4_(matched.reduce(function (s, r) { return s + r.received; }, 0)),
        adjusted: round4_(matched.reduce(function (s, r) { return s + r.adjusted; }, 0)),
        opening: round4_(matched.reduce(function (s, r) { return s + r.opening; }, 0)),
        remain: round4_(matched.reduce(function (s, r) { return s + r.remain; }, 0)),
        issuedValue: round2_(matched.reduce(function (s, r) { return s + r.issuedValue; }, 0)),
        receivedValue: round2_(matched.reduce(function (s, r) { return s + r.receivedValue; }, 0)),
        remainValue: round2_(matched.reduce(function (s, r) { return s + r.remainValue; }, 0))
      };
    }
    return {
      monthKey: mk,
      label: monthLabel_(mk),
      shortLabel: String(mk).split('-')[1] + '/' + String(Number(String(mk).split('-')[0]) % 100),
      issued: stats.issued,
      received: stats.received,
      adjusted: stats.adjusted,
      opening: stats.opening,
      remain: stats.remain,
      issuedValue: stats.issuedValue,
      receivedValue: stats.receivedValue,
      remainValue: stats.remainValue
    };
  });
  var totalIssued = round4_(months.reduce(function (s, m) { return s + m.issued; }, 0));
  var totalReceived = round4_(months.reduce(function (s, m) { return s + m.received; }, 0));
  var totalIssuedValue = round2_(months.reduce(function (s, m) { return s + m.issuedValue; }, 0));
  var totalReceivedValue = round2_(months.reduce(function (s, m) { return s + m.receivedValue; }, 0));
  var monthCount = months.length;
  var avgIssued = monthCount ? round4_(totalIssued / monthCount) : 0;
  var avgReceived = monthCount ? round4_(totalReceived / monthCount) : 0;
  var lastMonth = months[months.length - 1] || {};
  var currentRemain = lastMonth.remain || 0;
  var currentRemainValue = lastMonth.remainValue || 0;
  var peak = { monthKey: '', label: '', issued: 0 };
  months.forEach(function (m) {
    if (m.issued > peak.issued) peak = { monthKey: m.monthKey, label: m.label, issued: m.issued };
  });
  var monthsWithIssue = months.filter(function (m) { return m.issued > 0; }).length;
  var monthsSupplyLeft = avgIssued > 0 ? round2_(currentRemain / avgIssued) : null;
  var packs = Object.keys(packMap).map(function (k) {
    var pk = packMap[k];
    pk.issued = round4_(pk.issued);
    pk.received = round4_(pk.received);
    pk.issuedValue = round2_(pk.issuedValue);
    pk.avgIssued = monthCount ? round4_(pk.issued / monthCount) : 0;
    pk.remain = round4_(pk.remain);
    return pk;
  }).sort(function (a, b) { return b.issued - a.issued; });
  var unitLabel = String(it.unit || it.packSize || 'หน่วย').trim() || 'หน่วย';
  return {
    item: {
      id: it.id,
      name: it.name,
      code: it.code || '',
      category: it.category || '',
      packSize: it.packSize || '',
      unit: unitLabel
    },
    packFilter: packFilter,
    location: loc,
    locationLabel: LOC_LABEL[loc],
    label: range.label,
    lookbackMonths: range.lookbackMonths,
    range: { start: range.start, end: range.end },
    months: months,
    packs: packs,
    summary: {
      totalIssued: totalIssued,
      totalReceived: totalReceived,
      totalIssuedValue: totalIssuedValue,
      totalReceivedValue: totalReceivedValue,
      avgIssuedPerMonth: avgIssued,
      avgReceivedPerMonth: avgReceived,
      monthCount: monthCount,
      monthsWithIssue: monthsWithIssue,
      peakIssueMonth: peak.label,
      peakIssueQty: peak.issued,
      currentRemain: currentRemain,
      currentRemainValue: currentRemainValue,
      monthsSupplyLeft: monthsSupplyLeft,
      unitLabel: unitLabel
    },
    settings: readSettings_()
  };
}

var MUTATION_APIS_ = {
  saveSettings: 1,
  saveOptionLists: 1,
  saveItem: 1,
  deleteItem: 1,
  saveLowStockSettings: 1,
  saveStockLots: 1,
  saveReceipt: 1,
  saveTransfer: 1,
  deleteTransfer: 1,
  saveExtReceipt: 1,
  deleteExtReceipt: 1,
  saveExtOpening: 1,
  deleteExtOpening: 1,
  importSeed: 1,
  addUser: 1,
  removeUser: 1,
  saveClimateLog: 1,
  deleteClimateLog: 1
};

return {
  api: function (name, payload) {
    var run = function () {
      try {
        return callApi(name, payload || {});
      } catch (err) {
        throw new Error(err && err.message ? err.message : String(err));
      }
    };
    if (typeof RemoteDB !== 'undefined' && RemoteDB.noteLocalMutation && MUTATION_APIS_[name]) {
      RemoteDB.noteLocalMutation();
    }
    if (typeof RemoteDB !== 'undefined' && RemoteDB.enabled()) {
      if (MUTATION_APIS_[name]) {
        var ready;
        if (RemoteDB.isLoaded && RemoteDB.isLoaded()) {
          ready = Promise.resolve(true);
        } else if (RemoteDB.hasSheetSnapshot && RemoteDB.hasSheetSnapshot()) {
          // มีแคชแล้ว — ไม่รอดึง Sheet ก่อนบันทึก
          if (RemoteDB.markLoadedFromCache) RemoteDB.markLoadedFromCache('cache-offline');
          ready = Promise.resolve(true);
        } else {
          ready = RemoteDB.ensureLoaded().catch(function () { return false; });
        }
        return ready.then(function () {
          var startedAt = Date.now();
          var result = run();
          // ซิงก์รูปบิลเฉพาะตอนบันทึกใบรับ — mutation อื่นข้ามรูปเพื่อให้เร็ว
          var syncOpts = (name === 'saveReceipt')
            ? { force: false, includeImages: true }
            : { force: false, skipImages: true };
          // ซิงก์พื้นหลังทุก mutation — ออฟไลน์จะค้างไว้ใน RemoteDB จนมีเน็ต
          RemoteDB.sync(syncOpts).then(function (r) {
            if (typeof notifySaveStatus === 'function') notifySaveStatus(r, startedAt);
          }, function (err) {
            if (typeof notifySaveStatus === 'function') notifySaveStatus({ failed: true, error: err }, startedAt);
          });
          return result;
        });
      }
      return Promise.resolve().then(run);
    }
    return Promise.resolve().then(run);
  },
  exportData: function () {
    return DB.exportAll();
  },
  toIsoDate: toIsoDate_,
  resetCaches: resetCaches_
};
})();
