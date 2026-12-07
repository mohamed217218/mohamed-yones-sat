/* محرر قنوات محمد يونس — نواة قراءة وحفظ ملفات القنوات
   الصيغ المدعومة: CHMax / Qmax (.chl)  و  صن بلص db15 (.bin)
   مستقل: بيشتغل في المتصفح (global SatCore) وفي Node للاختبار. */
(function (root) {
  'use strict';

  var FORMATS = {
    chmax:   { id: 'chmax',   label: 'CHMax / Qmax',       ext: 'chl', read: true,  write: true  },
    sunplus: { id: 'sunplus', label: 'صن بلص db15',        ext: 'bin', read: true,  write: true  },
    tll:     { id: 'tll',     label: 'LG TLL',             ext: 'TLL', read: false, write: false },
    samsung: { id: 'samsung', label: 'Samsung Channel_list', ext: 'zip', read: false, write: false },
    twin:    { id: 'twin',    label: 'توين (db)',          ext: 'db',  read: false, write: false },
    unknown: { id: 'unknown', label: 'غير معروف',          ext: '',    read: false, write: false }
  };

  /* ---------------- كشف الصيغة ---------------- */
  function sniff(bytes) {
    if (!bytes || !bytes.length) return { format: 'unknown', reason: 'الملف فاضي' };
    if (bytes.length > 5 && bytes[0] === 0x64 && bytes[1] === 0x62 && bytes[2] === 0x31 && bytes[3] === 0x35)
      return { format: 'sunplus', reason: '' };
    var head = '';
    var n = Math.min(bytes.length, 4096);
    for (var i = 0; i < n; i++) head += String.fromCharCode(bytes[i]);
    if (head.indexOf('{"Type"') === 0 || head.indexOf('{ "Type"') === 0) {
      if (head.indexOf('"Type":"index"') > -1 || head.indexOf('"Type": "index"') > -1)
        return { format: 'chmax', reason: '' };
      return { format: 'chmax', reason: 'بنية CHMax غير مفهومة' };
    }
    if (head.indexOf('PK\u0003\u0004') === 0) return { format: 'samsung', reason: '' };
    if (head.indexOf('SQLite format 3') === 0) return { format: 'twin', reason: '' };
    return { format: 'unknown', reason: 'الملف ده مش صيغة أعرف أقراها' };
  }

  /* ---------------- CHMax / Qmax ---------------- */
  function parseChl(text) {
    var objs = [], i = 0, len = text.length;
    while (i < len) {
      var c = text.charCodeAt(i);
      if (c === 32 || c === 10 || c === 13 || c === 9) { i++; continue; }
      if (c !== 123) throw new Error('بنية CHMax غير مفهومة (متوقع { عند ' + i + ')');
      var depth = 0, inStr = false, esc = false, j = i;
      for (; j < len; j++) {
        var ch = text.charCodeAt(j);
        if (inStr) {
          if (esc) esc = false;
          else if (ch === 92) esc = true;
          else if (ch === 34) inStr = false;
        } else {
          if (ch === 34) inStr = true;
          else if (ch === 123 || ch === 91) depth++;
          else if (ch === 125 || ch === 93) { depth--; if (depth === 0) { j++; break; } }
        }
      }
      var obj;
      try { obj = JSON.parse(text.slice(i, j)); }
      catch (e) { throw new Error('بنية CHMax غير مفهومة (JSON غير صالح عند ' + i + ')'); }
      objs.push(obj);
      i = j;
    }
    if (!objs.length) throw new Error('الملف فاضي');
    if (objs[0].Type !== 'index') throw new Error('أول كائن مش فهرس (Type=index)');
    var m = buildModel(objs);
    m.fmt = 'chmax';
    return m;
  }

  function buildModel(objs) {
    var model = { fmt: 'chmax', objs: objs, header: objs[0], sats: [], tps: [], chs: [], favs: [], tpById: {} };
    for (var k = 0; k < objs.length; k++) {
      var o = objs[k];
      if (o.Type === 'sat') model.sats.push(o);
      else if (o.Type === 'tp') { model.tps.push(o); model.tpById[o.Index] = o; }
      else if (o.Type === 'ch') model.chs.push(o);
      else if (o.Type === 'fav') model.favs.push(o);
    }
    return model;
  }

  function serializeChl(model) {
    var out = [], objs = model.objs;
    for (var k = 0; k < objs.length; k++) out.push(JSON.stringify(objs[k]));
    return out.join('');
  }

  function renumber(model) {
    var tv = 0, rd = 0, sat = 0, tp = 0, fav = 0;
    for (var k = 0; k < model.objs.length; k++) {
      var o = model.objs[k];
      if (o.Type === 'ch') o.Index = (o.TVType === 'TV') ? tv++ : rd++;
    }
    for (k = 0; k < model.sats.length; k++) model.sats[k].Index = sat++;
    for (k = 0; k < model.tps.length; k++) model.tps[k].Index = tp++;
    for (k = 0; k < model.favs.length; k++) model.favs[k].Index = fav++;
    var h = model.header;
    h.Sat = model.sats.length; h.TP = model.tps.length;
    h.ChTV = tv; h.CHRadio = rd; h.FAV = model.favs.length;
    return model;
  }

  // بيبني ملف db15 جديد من أي قائمة قنوات (سجلاتها الأصلية موجودة في _rec)
  // headerModel: ملف db15 نستخدم هيدره وقياسات القالب بتاعته
  function buildDb15(chs, headerModel) {
    if (!headerModel || headerModel.fmt !== 'db15') throw new Error('محتاج ملف db15 كقالب');
    var src = headerModel.bytes;
    var tpMap = {}, tps = [], satSet = {};
    for (var i = 0; i < chs.length; i++) {
      var c = chs[i];
      var sn = (c._sat || '').trim() || 'UNKNOWN';
      var key = sn + '|' + (c._freq || 0) + '|' + (c._sr || 0);
      if (!(key in tpMap)) { tpMap[key] = tps.length; tps.push({ sat: sn, freq: c._freq || 0, sr: c._sr || 0 }); satSet[sn] = 1; }
    }
    var headLen = headerModel.tpStart;
    var tpRec = headerModel.tpRec || DB15_TP_REC, chRec = headerModel.chRec || DB15_REC;
    var chanStart = headLen + tpRec * tps.length;
    var out = new Uint8Array(chanStart + chRec * chs.length);
    out.set(src.subarray(0, headLen), 0);
    var tpl = src.subarray(headerModel.tpStart, headerModel.tpStart + tpRec);
    var satList = headerModel.satNames || [];
    for (var t = 0; t < tps.length; t++) {
      var o = headLen + tpRec * t, T = tps[t];
      out.set(tpl, o);
      if (satList.length) {
        // التركيب التاني: سجل التردد بيشاور على جدول الأقمار (صفر-الأساس)
        var si = satList.indexOf(T.sat); if (si < 0) si = 0;
        out[o + 20] = si & 255; out[o + 21] = (si >> 8) & 255;
      } else {
        for (var q = 0; q < 16; q++) out[o + q] = (q < T.sat.length) ? (T.sat.charCodeAt(q) & 255) : 0;
      }
      out[o + 16] = T.freq & 255; out[o + 17] = (T.freq >> 8) & 255;
      out[o + 18] = T.sr & 255;  out[o + 19] = (T.sr >> 8) & 255;
      out[o + 22] = t & 255;     out[o + 23] = (t >> 8) & 255;
    }
    var tv = 0, rd = 0;
    for (var k = 0; k < chs.length; k++) {
      var ch = chs[k];
      if (!ch._rec) throw new Error('سجل القناة ناقص — اقرأ الملف من جديد');
      var ro = chanStart + chRec * k;
      out.set(ch._rec, ro);
      var key2 = ((ch._sat || '').trim() || 'UNKNOWN') + '|' + (ch._freq || 0) + '|' + (ch._sr || 0);
      var ti = tpMap[key2] || 0;
      out[ro + 0x2C] = ti & 255; out[ro + 0x2D] = (ti >> 8) & 255;
      if (ch.TVType === 'TV') tv++; else rd++;
    }
    writeU32(out, DB15_HDR + 4, tps.length);
    writeU32(out, DB15_HDR + 8, tv);
    writeU32(out, DB15_HDR + 12, rd);
    writeU32(out, DB15_HDR + 16, Object.keys(satSet).length);
    return out;
  }

  // دمج ملفين db15 وإرجاع بايتات ملف جديد
  function mergeDb15Bytes(a, b) {
    var r = mergeDb15(a, b);
    r.bytes = buildDb15(r.chs, a);
    return r;
  }

  /* ---------------- تحويل db15 → CHMax ---------------- */
  function db15ToChl(model) {
    if (model.fmt !== 'db15') throw new Error('التحويل ده من db15 لـ CHMax');
    var satIndex = {}, sats = [];
    var tpIndex = {}, tps = [];
    var chs = [];
    for (var i = 0; i < model.chs.length; i++) {
      var c = model.chs[i];
      var sn = (c._sat || '').trim() || 'قمر غير معروف';
      if (!(sn in satIndex)) {
        satIndex[sn] = sats.length;
        sats.push({ Type: 'sat', Index: sats.length, Name: sn, Angle: 0, Band: 'KU' });
      }
      var key = sn + '|' + c._freq + '|' + c._sr;
      if (!(key in tpIndex)) {
        tpIndex[key] = tps.length;
        tps.push({ Type: 'tp', Index: tps.length, SatIndex: satIndex[sn],
          Freq: c._freq || 0, SR: c._sr || 0, Pol: 'H', FEC: 'auto' });
      }
      chs.push({
        Type: 'ch', TVType: (c.TVType === 'TV') ? 'TV' : 'Radio',
        Index: 0, TPIndex: tpIndex[key], SID: c._sid || 0, Name: c.Name,
        VideoPID: c._vpid || 0, PcrPID: c._vpid || 0, PmtPID: 0, TTXPID: 8191,
        CA: 0, Lock: 0, Skip: 0, Hide: 0, VideoType: 'MPEG-2',
        t2miPg: 0, t2miPlpId: 0, t2miPayloadPid: 0, Provider: '',
        Audio: c._apid ? [{ PID: c._apid, Type: 'MPEG-1', Lang: 'ara', DolbyAC3: 0 }] : [],
        Sub: []
      });
    }
    var favs = [];
    for (var f = 0; f < 16; f++) favs.push({ Type: 'fav', Index: f, Name: '', TVChs: [], RadioChs: [] });
    var tv = 0, rd = 0;
    for (var k = 0; k < chs.length; k++) chs[k].Index = (chs[k].TVType === 'TV') ? tv++ : rd++;
    var header = { Type: 'index', Ver: 1, Sat: sats.length, TP: tps.length,
      ChTV: tv, CHRadio: rd, FAV: favs.length };
    var objs = [header].concat(sats, tps, chs, favs);
    var m = buildModel(objs);
    m.fmt = 'chmax';
    return m;
  }

  // تحويل CHMax → db15 باستخدام ملف db15 كقالب (سجلات القنوات بتتبني من سجل القالب)
  function chlToDb15(chl, tpl) {
    if (!chl || chl.fmt !== 'chmax') throw new Error('المصدر لازم يكون CHMax (.chl)');
    if (!tpl || tpl.fmt !== 'db15') throw new Error('محتاج ملف db15 كقالب');
    if (!tpl.chs.length || !tpl.chs[0]._rec) throw new Error('ملف القالب مفيهوش قنوات');
    var tplRec = tpl.chs[0]._rec;
    var out = [], bad = [];
    for (var i = 0; i < chl.chs.length; i++) {
      var c = chl.chs[i];
      var tp = chl.tpById[c.TPIndex];
      var sat = tp ? chl.sats[tp.SatIndex] : null;
      var enc = encodeIso6(c.Name || '') || encodeIso6Lenient(c.Name || '');
      var tplRoom = tpl.nameLen || DB15_NAME_LEN, tplOff = tpl.nameOff || DB15_NAME_OFF;
      if (!enc || enc.length > tplRoom) { bad.push(c.Name || '(بدون اسم)'); continue; }
      var rec = new Uint8Array(tplRec);
      for (var k = 0; k < tplRoom; k++) rec[tplOff + k] = (k < enc.length) ? enc[k] : 0;
      rec[0x2E] = (c.SID || 0) & 255; rec[0x2F] = ((c.SID || 0) >> 8) & 255;
      writeU32(rec, 0x38, c.VideoPID || 0);
      var ap = (c.Audio && c.Audio.length) ? (c.Audio[0].PID || 0) : 0;
      writeU32(rec, 0x40, ap);
      out.push({ TVType: (c.TVType === 'TV') ? 'TV' : 'Radio', Name: c.Name, _rec: rec,
        _pre: [], _room: tplRoom,
        _sat: sat ? String(sat.Name).trim() : '', _freq: tp ? tp.Freq : 0, _sr: tp ? tp.SR : 0 });
    }
    return { bytes: buildDb15(out, tpl), count: out.length, skipped: bad };
  }

  /* ---------------- دمج قائمتين db15 ---------------- */
  function mergeDb15(a, b) {
    if (a.fmt !== 'db15' || b.fmt !== 'db15') throw new Error('الدمج ده لملفات db15');
    var seen = {}, out = [], added = 0, dup = 0;
    function keyOf(c) { return (c.Name || '').trim() + '@' + c._freq + '/' + c._sr; }
    for (var i = 0; i < a.chs.length; i++) { seen[keyOf(a.chs[i])] = 1; out.push(a.chs[i]); }
    for (var j = 0; j < b.chs.length; j++) {
      var c2 = b.chs[j], k = keyOf(c2);
      if (seen[k]) { dup++; continue; }
      seen[k] = 1; out.push(c2); added++;
    }
    return { chs: out, added: added, dup: dup };
  }

  /* ---------------- صن بلص db15 ---------------- */
  // جدول ISO-8859-6 (الترميز اللي بتستخدمه ملفات صن بلص للأسماء العربية)
  var ISO6_BYTES = {0x20:0x20,0xa0:0xa0,0xa4:0xa4,0xac:0x60c,0xad:0xad,0xbb:0x61b,0xbf:0x61f,
    0xc1:0x621,0xc2:0x622,0xc3:0x623,0xc4:0x624,0xc5:0x625,0xc6:0x626,0xc7:0x627,0xc8:0x628,
    0xc9:0x629,0xca:0x62a,0xcb:0x62b,0xcc:0x62c,0xcd:0x62d,0xce:0x62e,0xcf:0x62f,0xd0:0x630,
    0xd1:0x631,0xd2:0x632,0xd3:0x633,0xd4:0x634,0xd5:0x635,0xd6:0x636,0xd7:0x637,0xd8:0x638,
    0xd9:0x639,0xda:0x63a,0xe0:0x640,0xe1:0x641,0xe2:0x642,0xe3:0x643,0xe4:0x644,0xe5:0x645,
    0xe6:0x646,0xe7:0x647,0xe8:0x648,0xe9:0x649,0xea:0x64a,0xeb:0x64b,0xec:0x64c,0xed:0x64d,
    0xee:0x64e,0xef:0x64f,0xf0:0x650,0xf1:0x651,0xf2:0x652};
  var ISO6_CODE = {};
  (function () {
    for (var b in ISO6_BYTES) ISO6_CODE[ISO6_BYTES[b]] = +b;
    for (var d = 0x30; d <= 0x39; d++) ISO6_CODE[d] = d;   // 0-9
    for (var u = 0x41; u <= 0x5a; u++) ISO6_CODE[u] = u;   // A-Z
    for (var l = 0x61; l <= 0x7a; l++) ISO6_CODE[l] = l;   // a-z
    ' .-_/|:()[]+&!?\'"#@*%.,'.split('').forEach(function (ch) { ISO6_CODE[ch.charCodeAt(0)] = ch.charCodeAt(0); });
  })();

  function decodeIso6(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i];
      if (b >= 0x20 && b < 0x7F) { out += String.fromCharCode(b); continue; }
      var code = ISO6_BYTES[b];
      out += (code === undefined) ? '\uFFFD' : String.fromCharCode(code);
    }
    return out;
  }
  // بيرجّع مصفوفة بايتات، أو null لو فيه حرف مش موجود في ترميز صن بلص
  function encodeIso6(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var b = ISO6_CODE[str.charCodeAt(i)];
      if (b === undefined) return null;
      out.push(b);
    }
    return out;
  }

  // تحويل حروف لاتينية مش موجودة في ISO-8859-6 لأقرب حرف مدعوم
  var LATIN_FOLD = { 'à':'a','á':'a','â':'a','ã':'a','ä':'a','å':'a','ā':'a','ă':'a','ą':'a',
    'À':'A','Á':'A','Â':'A','Ã':'A','Ä':'A','Å':'A','Ā':'A','Ă':'A','Ą':'A',
    'ç':'c','ć':'c','č':'c','ĉ':'c','ċ':'c','Ç':'C','Ć':'C','Č':'C','Ĉ':'C',
    'è':'e','é':'e','ê':'e','ë':'e','ē':'e','ĕ':'e','ė':'e','ę':'e','ě':'e',
    'È':'E','É':'E','Ê':'E','Ë':'E','Ē':'E','Ĕ':'E','Ė':'E','Ę':'E','Ě':'E',
    'ì':'i','í':'i','î':'i','ï':'i','ī':'i','ĭ':'i','į':'i','ı':'i',
    'Ì':'I','Í':'I','Î':'I','Ï':'I','Ī':'I','Ĭ':'I','Į':'I','İ':'I',
    'ñ':'n','ń':'n','ň':'n','Ñ':'N','Ń':'N','Ň':'N',
    'ò':'o','ó':'o','ô':'o','õ':'o','ö':'o','ø':'o','ō':'o','ő':'o',
    'Ò':'O','Ó':'O','Ô':'O','Õ':'O','Ö':'O','Ø':'O','Ō':'O','Ő':'O',
    'ù':'u','ú':'u','û':'u','ü':'u','ū':'u','ŭ':'u','ů':'u','ű':'u','ų':'u',
    'Ù':'U','Ú':'U','Û':'U','Ü':'U','Ū':'U','Ŭ':'U','Ů':'U','Ű':'U','Ų':'U',
    'ý':'y','ÿ':'y','Ý':'Y','Ÿ':'Y',
    'ş':'s','ś':'s','š':'s','ș':'s','Ş':'S','Ś':'S','Š':'S','Ș':'S',
    'ţ':'t','ť':'t','ț':'t','Ţ':'T','Ť':'T','Ț':'T',
    'ğ':'g','ģ':'g','Ğ':'G','Ģ':'G',
    'ł':'l','ĺ':'l','ľ':'l','Ł':'L','Ĺ':'L','Ľ':'L',
    'ř':'r','ŕ':'r','Ř':'R','Ŕ':'R',
    'ž':'z','ź':'z','ż':'z','Ž':'Z','Ź':'Z','Ż':'Z',
    'đ':'d','ð':'d','Đ':'D','Ð':'D','þ':'p','Þ':'P','æ':'ae','Æ':'AE','œ':'oe','Œ':'OE','ß':'ss',
    '«':'"','»':'"','“':'"','”':'"','‘':"'",'’':"'",'–':'-','—':'-','…':'.','\u00a0':' ','\u200f':'','\u200e':'' };
  // بيرجّع بايتات ISO-8859-6 مع تحويل الحروف اللاتينية؛ بيسيب الحروف اللي ملهاش مقابل
  function encodeIso6Lenient(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i), b = ISO6_CODE[str.charCodeAt(i)];
      if (b === undefined && LATIN_FOLD[ch] !== undefined) {
        var f = LATIN_FOLD[ch];
        for (var k = 0; k < f.length; k++) { var bb = ISO6_CODE[f.charCodeAt(k)]; if (bb !== undefined) out.push(bb); }
        continue;
      }
      if (b === undefined) return null;      // حرف مالوش مقابل خالص
      out.push(b);
    }
    return out;
  }

  var DB15_MAGIC = 'db15';
  var DB15_HDR = 0x04;      // أول عدد في الهيدر

  /* فيه أكتر من تركيب لملفات db15. الفرق في مقاسات السجلات ومكان الاسم،
     والباقي (ترقيم التردد عند +0x2C، SID عند +0x2E، VideoPID +0x38، AudioPID +0x40)
     واحد في الاتنين — لأن خانة الاسم بتخلص عند +44 في الحالتين. */
  // التركيب الأول: تردد 32 بايت، قناة 88 بايت، مفيش جدول أقمار (اسم القمر جوه سجل التردد)
  var DB15_A = { id: 'A', satRec: 0, tpRec: 32, chRec: 88, nameOff: 3, nameLen: 41,
    satTable: false, tpSatOff: -1, tpFreqOff: 16, tpSrOff: 18, tpNameLen: 16 };
  // التركيب التاني (ملف محمد): هيدر 24 بايت، قمر 36، تردد 36، قناة 92، وفيه جدول أقمار
  // الاسم بيبدأ عند +2 (42 بايت) وبيسبقه أحياناً بايتات تحكّم صغيرة بنحتفظ بيها
  var DB15_B = { id: 'B', satRec: 36, tpRec: 36, chRec: 92, nameOff: 2, nameLen: 42,
    satTable: true, satNameOff: 5, satNameLen: 19, tpSatOff: 20, tpFreqOff: 16, tpSrOff: 18, tpNameLen: 16, hdr: 24 };
  // أسماء ثابتة للاستخدام القديم (التركيب الأول)
  var DB15_REC = DB15_A.chRec;
  var DB15_NAME_OFF = DB15_A.nameOff;
  var DB15_NAME_LEN = DB15_A.nameLen;
  var DB15_TP_REC = DB15_A.tpRec;

  function u32(d, o) { return (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0; }
  function u16(d, o) { return d[o] | (d[o + 1] << 8); }
  function writeU32(d, o, v) { d[o] = v & 255; d[o + 1] = (v >>> 8) & 255; d[o + 2] = (v >>> 16) & 255; d[o + 3] = (v >>> 24) & 255; }

  // بيختار التركيب: لو الملف مقاسه بالظبط 24 + 36×أقمار + 36×تردد + 92×قناة يبقى التركيب التاني
  function db15Layout(d, nTP, nTV, nRadio, nSat) {
    var total = nTV + nRadio;
    if (nSat > 0 && d.length === DB15_B.hdr + DB15_B.satRec * nSat +
        DB15_B.tpRec * nTP + DB15_B.chRec * total) return DB15_B;
    return DB15_A;
  }

  function readRawName(d, off, len) {
    var raw = [];
    for (var k = 0; k < len && d[off + k] !== 0; k++) raw.push(d[off + k]);
    return raw;
  }
  // في التركيب التاني الاسم بيسبقه ساعات بايتات تحكّم (< 0x20). بنفصلها ونحتفظ بيها زي ما هي
  function splitCtrl(raw) {
    var p = 0;
    while (p < raw.length && raw[p] < 0x20) p++;
    return p;
  }

  // اسم القناة: ISO-8859-6، ولو فيه بايت مش معروف بنجرّب UTF-8 (بعض الملفات بتخلط الترميزين)
  function decodeDb15Name(raw) {
    // لو البايتات كلها UTF-8 سليمة وفيها حروف عربي/غير إنجليزي، نقراها UTF-8 على طول.
    // غير كده ISO-8859-6 (ترميز صن بلص) — من غير أي اختيار من المستخدم.
    var hasHigh = false;
    for (var i = 0; i < raw.length; i++) if (raw[i] >= 0x80) { hasHigh = true; break; }
    if (hasHigh && typeof TextDecoder !== 'undefined') {
      try {
        var u = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(raw));
        if (u && u.indexOf('\uFFFD') === -1 && /[^\u0000-\u024F]/.test(u)) return u;
      } catch (e) {}
    }
    var s = decodeIso6(raw);
    if (s.indexOf('\uFFFD') === -1) return s;
    try {
      if (typeof TextDecoder !== 'undefined') {
        var u2 = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(raw));
        if (u2 && u2.indexOf('\uFFFD') === -1) return u2;
      }
    } catch (e) {}
    return s;
  }

  function parseDb15(bytes) {
    var d = bytes;
    if (d.length < 0x40) throw new Error('الملف صغير جداً. لم نعرف نوعه.');
    if (String.fromCharCode(d[0], d[1], d[2], d[3]) !== DB15_MAGIC) throw new Error('مش ملف db15');
    var nTP = u32(d, DB15_HDR + 4), nTV = u32(d, DB15_HDR + 8), nRadio = u32(d, DB15_HDR + 12),
        nSat = u32(d, DB15_HDR + 16);
    var total = nTV + nRadio;
    if (!(total > 0) || total > 200000) throw new Error('أعداد القنوات في الملف غير منطقية');
    var L = db15Layout(d, nTP, nTV, nRadio, nSat);
    var chanStart = d.length - L.chRec * total;
    if (chanStart < 0x10) throw new Error('حجم الملف لا يطابق بياناته');
    var tpStart = chanStart - L.tpRec * nTP;
    if (tpStart < 0x10) throw new Error('حجم الملف لا يطابق بياناته');
    var satStart = tpStart - L.satRec * nSat;
    if (satStart < 0x10) throw new Error('حجم الملف لا يطابق بياناته');
    var satNames = [];
    if (L.satTable) {
      for (var s = 0; s < nSat; s++) {
        var so = satStart + L.satRec * s + L.satNameOff;
        satNames.push(decodeIso6(readRawName(d, so, L.satNameLen)).trim());
      }
    }
    var model = { fmt: 'db15', layout: L.id, bytes: d, nTP: nTP, nTV: nTV, nRadio: nRadio, nSat: nSat,
      chanStart: chanStart, tpStart: tpStart, tpRec: L.tpRec, chRec: L.chRec,
      nameOff: L.nameOff, nameLen: L.nameLen, satNames: satNames, chs: [], dirty: {} };
    for (var i = 0; i < total; i++) {
      var off = chanStart + L.chRec * i;
      var nOff = off + L.nameOff;
      var raw = readRawName(d, nOff, L.nameLen);
      var pfx = L.satTable ? splitCtrl(raw) : 0;
      var name = decodeDb15Name(raw.slice(pfx));
      var tpi = u16(d, off + 0x2C);
      var sat = '', freq = 0, sr = 0;
      if (tpi < nTP) {
        var t = tpStart + L.tpRec * tpi;
        if (L.satTable) {
          var si = u16(d, t + L.tpSatOff);
          sat = satNames[si] || '';
          freq = u16(d, t + L.tpFreqOff); sr = u16(d, t + L.tpSrOff);
        } else {
          sat = decodeIso6(readRawName(d, t, L.tpNameLen)).trim();
          freq = u16(d, t + L.tpFreqOff); sr = u16(d, t + L.tpSrOff);
        }
      }
      model.chs.push({
        i: i, TVType: (i < nTV) ? 'TV' : 'Radio', Index: i - (i < nTV ? 0 : nTV),
        Name: name, _off: off, _nameOff: nOff, _pre: raw.slice(0, pfx),
        _room: L.nameLen - pfx, _tpi: tpi, _sat: sat, _freq: freq, _sr: sr,
        _vpid: u32(d, off + 0x38), _apid: u32(d, off + 0x40), _sid: u16(d, off + 0x2E),
        _rec: d.slice(off, off + L.chRec),
        Hide: 0, Lock: 0, Skip: 0, _ro: (name.indexOf('\uFFFD') > -1)
      });
    }
    return model;
  }

  // بيكتب اسم قناة داخل سجل (بعد بايتات التحكّم الأصلية، والباقي أصفار)
  function writeDb15Name(d, ch, name) {
    var enc = encodeIso6(name);
    if (!enc) throw new Error('اسم "' + name + '" فيه حرف مش مدعوم في ترميز صن بلص');
    var pre = ch._pre || [];
    var room = (ch._room || DB15_NAME_LEN);
    if (enc.length > room) throw new Error('الاسم أطول من ' + room + ' بايت');
    for (var k = 0; k < pre.length + room; k++) {
      var v = 0;
      if (k < pre.length) v = pre[k];
      else if (k - pre.length < enc.length) v = enc[k - pre.length];
      d[ch._nameOff + k] = v;
    }
  }

  // بترتّب سجلات القنوات من جديد حسب ترتيب model.chs (مع الأسماء المعدّلة)
  // بترجّع Uint8Array جديدة. الأصل ما بيتغيّرش. لو مفيش تغيير في الترتيب/العدد
  // الناتج بيبقى مطابق للأصل بايت-ببايت (مع الأسماء المعدّلة).
  function rebuildDb15(model) {
    if (model.fmt !== 'db15') throw new Error('rebuildDb15 بيشتغل على db15 بس');
    var src = model.bytes, R = model.chRec;
    var n = model.chs.length;
    // 1) نبدأ من نسخة، ونكتب الأسماء المعدّلة في مكانها القديم الأول
    var base = new Uint8Array(src);
    for (var i = 0; i < n; i++) {
      var ch = model.chs[i];
      if (ch._edited) writeDb15Name(base, ch, ch.Name);
    }
    // 2) نجمع السجلات بترتيبها الجديد
    var recs = [];
    var tv = 0, rd = 0;
    for (var j = 0; j < n; j++) {
      var c = model.chs[j];
      recs.push(base.subarray(c._off, c._off + R));
      if (c.TVType === 'TV') tv++; else rd++;
    }
    if (tv + rd !== n) throw new Error('عدد القنوات مش مظبوط');
    // 3) نكتب السجلات في نفس المنطقة
    var out = new Uint8Array(base);         // نفس الحجم: ترتيب بس
    for (var m = 0; m < n; m++) out.set(recs[m], model.chanStart + R * m);
    // 4) تحديث أعداد التلفزيون/الراديو في الهيدر
    writeU32(out, DB15_HDR + 8, tv);
    writeU32(out, DB15_HDR + 12, rd);
    model.bytes = out;
    for (var q = 0; q < n; q++) {
      var cc = model.chs[q];
      cc._off = model.chanStart + R * q;
      cc._nameOff = cc._off + model.nameOff;
      cc.i = q;
      cc.TVType = (q < tv) ? 'TV' : 'Radio';
      cc.Index = (q < tv) ? q : (q - tv);
      cc._edited = false;
      cc._rec = out.slice(cc._off, cc._off + R);
    }
    model.nTV = tv; model.nRadio = rd;
    return out;
  }

  // حذف قناة من db15: بيشيل سجلها ويقلّل العدد. بترجّع ملف جديد أصغر بسجل واحد.
  function deleteDb15Channel(model, ch) {
    var idx = model.chs.indexOf(ch);
    if (idx < 0) throw new Error('القناة مش موجودة');
    var R = model.chRec;
    model.chs.splice(idx, 1);
    var base = new Uint8Array(model.bytes);
    var head = base.subarray(0, model.chanStart);
    var tail = new Uint8Array(head.length + R * model.chs.length);
    tail.set(head, 0);
    var tv = 0, rd = 0;
    for (var i = 0; i < model.chs.length; i++) {
      var c = model.chs[i];
      tail.set(base.subarray(c._off, c._off + R), model.chanStart + R * i);
      if (c.TVType === 'TV') tv++; else rd++;
    }
    writeU32(tail, DB15_HDR + 8, tv);
    writeU32(tail, DB15_HDR + 12, rd);
    model.bytes = tail;
    for (var q = 0; q < model.chs.length; q++) {
      var cc = model.chs[q];
      cc._off = model.chanStart + R * q;
      cc._nameOff = cc._off + model.nameOff;
      cc.i = q; cc.TVType = (q < tv) ? 'TV' : 'Radio';
      cc.Index = (q < tv) ? q : (q - tv);
      cc._rec = tail.slice(cc._off, cc._off + R);
    }
    model.nTV = tv; model.nRadio = rd;
    return tail;
  }

  // حذف مجموعة قنوات مرة واحدة (بناء واحد للملف بدل بناء لكل قناة)
  function deleteDb15Channels(model, list) {
    var gone = {}, n = 0, k, idx;
    for (k = 0; k < list.length; k++) {
      idx = model.chs.indexOf(list[k]);
      if (idx >= 0) { gone[idx] = true; n++; }
    }
    if (!n) return model.bytes;
    var R = model.chRec;
    var base = new Uint8Array(model.bytes);
    var head = base.subarray(0, model.chanStart);
    var keep = [];
    for (var i = 0; i < model.chs.length; i++) if (!gone[i]) keep.push(model.chs[i]);
    model.chs = keep;
    var tail = new Uint8Array(head.length + R * model.chs.length);
    tail.set(head, 0);
    var tv = 0, rd = 0;
    for (var j = 0; j < model.chs.length; j++) {
      var c = model.chs[j];
      tail.set(base.subarray(c._off, c._off + R), model.chanStart + R * j);
      if (c.TVType === 'TV') tv++; else rd++;
    }
    writeU32(tail, DB15_HDR + 8, tv);
    writeU32(tail, DB15_HDR + 12, rd);
    model.bytes = tail;
    for (var q = 0; q < model.chs.length; q++) {
      var cc = model.chs[q];
      cc._off = model.chanStart + R * q;
      cc._nameOff = cc._off + model.nameOff;
      cc.i = q; cc.TVType = (q < tv) ? 'TV' : 'Radio';
      cc.Index = (q < tv) ? q : (q - tv);
      cc._rec = tail.slice(cc._off, cc._off + R);
    }
    model.nTV = tv; model.nRadio = rd;
    return tail;
  }

  // بترجّع نسخة جديدة من الملف بالبايت مع الأسماء المعدّلة — الأصل ما بيتغيّرش
  function patchDb15(model) {
    var out = new Uint8Array(model.bytes);   // نسخة
    for (var i = 0; i < model.chs.length; i++) {
      var ch = model.chs[i];
      if (!ch._edited) continue;
      writeDb15Name(out, ch, ch.Name);
    }
    return out;
  }

  /* ---------------- معلومات مساعدة ---------------- */
  function satNameOf(model, ch) {
    if (model.fmt === 'db15') return ch._sat || '—';
    var tp = model.tpById[ch.TPIndex];
    if (!tp) return '—';
    var s = model.sats[tp.SatIndex];
    return s ? String(s.Name).trim() : '—';
  }
  function tpOf(model, ch) {
    if (model.fmt === 'db15') return ch._freq ? (ch._freq + ' / ' + ch._sr) : '—';
    var tp = model.tpById[ch.TPIndex];
    if (!tp) return '—';
    return tp.Freq + ' / ' + tp.SR + ' / ' + tp.Pol;
  }
  function stats(model) {
    var tv = 0, rd = 0, hidden = 0, locked = 0, skipped = 0;
    for (var k = 0; k < model.chs.length; k++) {
      var c = model.chs[k];
      if (c.TVType === 'TV') tv++; else rd++;
      if (c.Hide) hidden++;
      if (c.Lock) locked++;
      if (c.Skip) skipped++;
    }
    var s = { fmt: model.fmt, tv: tv, radio: rd, total: model.chs.length,
      hidden: hidden, locked: locked, skipped: skipped };
    if (model.fmt === 'db15') { s.sats = model.nSat; s.tps = model.nTP; s.layout = model.layout; }
    else { s.sats = model.sats.length; s.tps = model.tps.length; }
    return s;
  }

  /* ---------------- تعديلات ---------------- */
  function setName(model, ch, name) {
    if (name === undefined || name === null) return;
    ch.Name = String(name);
    ch._edited = true;
  }
  function setFlag(ch, key, val) {
    if (['Hide', 'Lock', 'Skip'].indexOf(key) === -1) return;
    if (ch._off !== undefined) return;      // مش مدعوم في db15 لسه
    ch[key] = val ? 1 : 0;
  }

  /* أعلام الإخفاء/القفل في db15:
     مكان البت مش معروف لحد ما نقارن تصديرين من نفس الريسيفر (ملف عادي + ملف بعد إخفاء قناة وقفل تانية).
     أول ما يتأكد، بيتكتب هنا سطر زي:
        DB15_FLAGS = { Hide: { byte: 0, bit: 0x02 }, Lock: { byte: 0, bit: 0x04 } };
     ووقتها setDb15Flag بيبدأ يشتغل، والواجهة بتفعّل الزراير. لحد ساعتها مفيش أي كتابة. */
  var DB15_FLAGS = null;
  function setDb15Flags(map) { DB15_FLAGS = map || null; return DB15_FLAGS; }
  function db15FlagsKnown() { return !!(DB15_FLAGS && DB15_FLAGS.Hide && DB15_FLAGS.Lock); }
  function setDb15Flag(model, ch, key, val) {
    if (!model || model.fmt !== 'db15' || !db15FlagsKnown()) return false;
    var f = DB15_FLAGS[key];
    if (!f || ch._off === undefined) return false;
    var o = ch._off + f.byte;
    var cur = model.bytes[o];
    var v = val ? (cur | f.bit) : (cur & ~f.bit);
    if (v === cur) return false;
    var out = new Uint8Array(model.bytes);
    out[o] = v;
    model.bytes = out;
    ch[key] = val ? 1 : 0;
    return true;
  }
  function removeChannel(model, ch) {
    if (model.fmt === 'db15') return false;
    var i = model.objs.indexOf(ch);
    if (i > -1) model.objs.splice(i, 1);
    var j = model.chs.indexOf(ch);
    if (j > -1) model.chs.splice(j, 1);
    renumber(model);
    return true;
  }
  function moveChannel(model, ch, toPos) {
    if (model.fmt === 'db15') return false;
    var tv = model.chs.filter(function (c) { return c.TVType === 'TV'; });
    var rd = model.chs.filter(function (c) { return c.TVType !== 'TV'; });
    var same = (ch.TVType === 'TV') ? tv : rd;
    var from = same.indexOf(ch);
    if (from === -1) return false;
    var to = Math.max(0, Math.min(same.length - 1, toPos - 1));
    if (to === from) return false;
    same.splice(from, 1); same.splice(to, 0, ch);
    var ordered = tv.concat(rd);
    var slots = [];
    for (var k = 0; k < model.objs.length; k++) if (model.objs[k].Type === 'ch') slots.push(k);
    for (k = 0; k < slots.length; k++) model.objs[slots[k]] = ordered[k];
    model.chs = ordered; renumber(model);
    return true;
  }

  var api = {
    FORMATS: FORMATS, sniff: sniff,
    parseChl: parseChl, serializeChl: serializeChl, serialize: serializeChl,
    parseDb15: parseDb15, patchDb15: patchDb15,
    rebuildDb15: rebuildDb15, deleteDb15Channel: deleteDb15Channel, deleteDb15Channels: deleteDb15Channels,
    db15ToChl: db15ToChl, mergeDb15: mergeDb15, buildDb15: buildDb15, mergeDb15Bytes: mergeDb15Bytes, chlToDb15: chlToDb15,
    encodeIso6: encodeIso6, decodeIso6: decodeIso6, encodeIso6Lenient: encodeIso6Lenient,
    renumber: renumber, satNameOf: satNameOf, tpOf: tpOf, stats: stats,
    setName: setName, setFlag: setFlag, removeChannel: removeChannel, moveChannel: moveChannel,
    setDb15Flag: setDb15Flag, setDb15Flags: setDb15Flags, db15FlagsKnown: db15FlagsKnown,
    buildModel: buildModel,
    DB15_NAME_LEN: DB15_NAME_LEN
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SatCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
