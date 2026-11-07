/* 단어 데이터 + 학습 기록 저장소 */
(function (global) {
  'use strict';

  var VOCAB_KEY = 'jvocab.vocab.v1';
  var GRAM_KEY  = 'jvocab.grammar.v1';
  var PROG_KEY  = 'jvocab.progress.v1';
  var TIME_KEY  = 'jvocab.time.v1';
  var SESS_KEY  = 'jvocab.session.v1';
  var GSESS_KEY = 'jvocab.gsession.v1';
  var LAST_STUDY_KEY = 'jvocab.lastStudy.v1';  // 마지막으로 하던 학습(끝난 뒤에도 남는다)
  var DEV_KEY   = 'jvocab.device.v1';
  var EXAM_KEY  = 'jvocab.exams.v1';
  var MOVED_KEY = 'jvocab.moved.v1';          // 두 책에 같이 실린 단어: N3 쪽 키 -> N2 쪽 키
  var MOVED_BK_KEY = 'jvocab.movedBackup.v1'; // 옮기기 전 N3 쪽 학습 기록. 이 기기에만 남긴다
  var UNMOVED_KEY = 'jvocab.unmoved.v1';      // 옮겼다가 되돌린 단어: 원래 키 -> 옮겼던 키
  var AFFIX_KEY = 'jvocab.affixes.v1';
  var MARK_KEY  = 'jvocab.marks.v1';          // 주의할 단어: 키 -> { on, at }
  var STORY_KEY = 'jvocab.stories.v1';        // 문단 읽기: Day -> 글
  // 한자별 학습으로 공부한 단어. 한자 모드의 복습은 이 단어들만 다시 낸다.
  // 진도(레벨·복습일)는 단어 진도 하나로 쓰고, 여기엔 '한자 모드로 본 적이 있다'만 적는다.
  var KSEEN_KEY = 'jvocab.kanjiSeen.v1';      // 키 -> 마지막으로 한자 모드에서 본 시각

  var DAY_MS = 86400000;
  var HOUR_MS = 3600000;

  // 레벨별 다음 복습까지의 간격(일). 레벨이 오를수록 간격이 벌어지면서
  // 단기기억 → 장기기억으로 넘어간다.
  //
  // 2026년 12월 시험에 맞춘 값이다. Cepeda 외(2008)에 따르면 최적 간격은
  // 시험까지 남은 기간의 10~20% 이고, 9월 기준 약 95일 남았으므로 10~19일이다.
  // 그래서 최고 간격을 21일로 두었다. 시험이 멀어지면 이 값을 늘리면 된다.
  var INTERVALS = [0, 1, 3, 7, 14, 21];
  var MAX_LEVEL = INTERVALS.length - 1;
  var LONG_LEVEL = 4; // 이 레벨부터 장기기억

  // 하나라도 X 를 눌렀을 때 다시 만나는 간격. 연속으로 틀리면 조금씩 벌어진다.
  //   1회 1시간 → 2회 4시간 → 3회 이상 다음날
  // 둘 다 맞힌 단어에는 쓰지 않는다. 짧은 간격 반복은 같은 노력 대비 덜 남기
  // 때문에, 아직 확실히 모르는 단어에만 쓰는 것이 연구에 맞다.
  // 0 은 '시간이 아니라 다음날' 을 뜻한다 (아래 retryAt 참고).
  var RETRY_HOURS = [1, 4, 0];

  // 책에 쓰이는 품사 표기. CSV에서 품사 칸을 알아보는 데 쓴다.
  var POS_RE = /^(명|동|い형|な형|부|접속|감|연체|조수|접두|접미|명·동|형)$/;

  function today() {
    var d = new Date();
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
  }

  // 다음 복습 시각. 예전에는 날짜 번호(2만 남짓)로 저장했는데
  // 시간 단위 복습을 넣으면서 밀리초 시각으로 바꿨다.
  // 예전 기록은 숫자가 작으므로 그것으로 구분해 변환한다.
  function dueMs(r) {
    var d = r.due || 0;
    return d < 1e9 ? d * DAY_MS : d;
  }

  // 하루 이상 간격은 그 날 0시부터 복습할 수 있게 맞춘다.
  // 정확히 24시간 뒤로 두면 밤에 공부한 단어가 다음 날 밤에야 떠서,
  // 아침에 앱을 열었을 때 복습할 게 없어 보인다.
  function nextAt(days) {
    if (days <= 0) return Date.now();
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime() + days * DAY_MS;
  }

  // 틀린 횟수에 따른 다시 만날 시각. 마지막 단계는 시간이 아니라 다음날이다.
  function retryAt(miss) {
    var h = RETRY_HOURS[Math.min(miss, RETRY_HOURS.length) - 1];
    return h > 0 ? Date.now() + h * HOUR_MS : nextAt(1);
  }

  function read(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  // 올릴 거리가 생겼는지 알기 위해 마지막으로 바뀐 시각을 남긴다.
  // 자동 동기화를 하지 않으므로, 안 올린 것이 있으면 앱이 알려 줘야 한다.
  var CHANGED_KEY = 'jvocab.changedAt.v1';
  var SYNCED_KEYS = { };
  SYNCED_KEYS[PROG_KEY] = 1; SYNCED_KEYS[TIME_KEY] = 1;
  SYNCED_KEYS[SESS_KEY] = 1; SYNCED_KEYS[GSESS_KEY] = 1;
  SYNCED_KEYS[VOCAB_KEY] = 1; SYNCED_KEYS[GRAM_KEY] = 1;
  SYNCED_KEYS[EXAM_KEY] = 1;
  SYNCED_KEYS[MOVED_KEY] = 1; SYNCED_KEYS[AFFIX_KEY] = 1;
  SYNCED_KEYS[MARK_KEY] = 1; SYNCED_KEYS[STORY_KEY] = 1;
  SYNCED_KEYS[KSEEN_KEY] = 1; SYNCED_KEYS[UNMOVED_KEY] = 1;

  // 저장 공간이 꽉 차면 setItem 이 예외를 던진다. 예전에는 그것을 조용히 삼켰는데,
  // 그 바람에 이어하기가 저장되지 않는데도 아무 말이 없었다(실제로 그렇게 됐다).
  // 이제는 버려도 되는 것부터 비우고 한 번 더 해 보고, 그래도 안 되면 자취를 남긴다.
  var lastWriteErr = null;
  var DEAD_KEYS = ['jvocab.backup.prereset.v1'];   // 쓰지 않게 된 옛 백업

  function put(key, s) {
    localStorage.setItem(key, s);
    if (SYNCED_KEYS[key]) localStorage.setItem(CHANGED_KEY, String(Date.now()));
  }

  function write(key, val) {
    var s = JSON.stringify(val);
    try {
      put(key, s);
      return true;
    } catch (e) {
      if (makeRoom(s.length + key.length)) {
        try { put(key, s); return true; } catch (e2) {}
      }
      lastWriteErr = { key: key, at: Date.now(), need: s.length, err: String((e && e.name) || e) };
      return false;
    }
  }

  // 자리를 만든다. 지워도 되는 것부터, 그다음은 오래된 시험 기록.
  // 풀던 학습을 잃는 것보다 옛 기록이 줄어드는 편이 낫다.
  function makeRoom(need) {
    var freed = 0;
    DEAD_KEYS.forEach(function (k) {
      try {
        var v = localStorage.getItem(k);
        if (v) { localStorage.removeItem(k); freed += v.length + k.length; }
      } catch (e) {}
    });
    if (freed >= need) return true;
    try {
      var a = examArr(read(EXAM_KEY, []));
      if (a.length > 50) {
        a.sort(function (x, y) { return x.at - y.at; });
        localStorage.setItem(EXAM_KEY, JSON.stringify(a.slice(-Math.max(50, Math.floor(a.length / 2)))));
        return true;
      }
    } catch (e) {}
    return freed > 0;
  }

  // 지금 얼마나 쓰고 있는지. 한도는 크로미움 기준 5MB(문자 수).
  function storageInfo() {
    var used = 0;
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        used += k.length + (localStorage.getItem(k) || '').length;
      }
    } catch (e) {}
    return { used: used, limit: 5242880, err: lastWriteErr };
  }

  function lastChange() {
    try { return Number(localStorage.getItem(CHANGED_KEY) || 0); } catch (e) { return 0; }
  }

  var days = {};      // { "26": {day, title, words:[...]} }
  var gram = {};      // { "N3-2": {level, section, sectionTitle, items:[...]} }
  var progress = {};  // { "26-1552": {...}, "g:N3-41-1": {...} }  단어와 문법이 한 곳에
  var timeLog = {};   // { "2026-08-27": { 기기id: 초 } }
  var deviceId = '';  // 이 기기를 구분하는 값. PC와 폰의 공부 시간을 따로 세는 데 쓴다.
  var lastFixCount = 0;  // 이번 실행에서 되살린 장기기억 단어 수
  var lastUndoCount = 0; // 이번 실행에서 잘못 올라간 것을 되돌린 수
  var undoneKeys = [];   // 그 단어들의 키. 무엇이 걸렸는지 확인할 수 있게 남긴다.

  // 되돌린 단어를 실제 단어로 되찾아 준다.
  function undoneWords() {
    var out = [];
    undoneKeys.forEach(function (k) {
      if (k.indexOf('g:') === 0) return;             // 문법은 이 목록에 넣지 않는다
      var i = k.indexOf('-');
      var dayNo = Number(k.slice(0, i)), rest = k.slice(i + 1);
      var d = days[dayNo];
      if (!d) return;
      d.words.forEach(function (w) {
        if (String(w.no) === rest || w.word === rest) out.push({ day: d.day, w: w });
      });
    });
    return out;
  }

  // 옛 날짜 번호에서 변환된 복습일. UTC 자정이라 DAY_MS 로 딱 나누어떨어진다.
  // nextAt() 이 만든 값은 한국 시간 자정이라 이렇게 되지 않는다.
  function isOldDue(r) {
    var d = dueMs(r);
    return d > 0 && d % DAY_MS === 0;
  }

  function keyOf(day, word) {
    return day + '-' + (word.no != null ? word.no : word.word);
  }

  // 문법은 'g:' 를 붙여 단어와 절대 겹치지 않게 한다.
  // 그래서 진도 저장소가 하나로 유지되고 동기화도 그대로 동작한다.
  function gKeyOf(item) {
    return 'g:' + item.level + '-' + item.no + (item.sub ? '-' + item.sub : '');
  }

  /* ---------- 문법 데이터 ---------- */

  function normalizeGramItem(x) {
    if (!x || !x.pattern) return null;
    var exs = [];
    (Array.isArray(x.examples) ? x.examples : []).forEach(function (e) {
      if (!e || !e.jp) return;
      exs.push({
        jp: String(e.jp).trim(),
        ko: String(e.ko == null ? '' : e.ko).trim(),
        type: String(e.type == null ? '' : e.type).trim()
      });
    });
    return {
      no: x.no != null ? Number(x.no) : null,
      sub: x.sub != null ? Number(x.sub) : null,
      group: String(x.group == null ? '' : x.group).trim(),
      pattern: String(x.pattern).trim(),
      ko: String(x.ko == null ? '' : x.ko).trim(),
      meaning: String(x.meaning == null ? '' : x.meaning).trim(),
      connect: String(x.connect == null ? '' : x.connect).trim(),
      examples: exs
    };
  }

  function normalizeGram(obj) {
    if (!obj || !obj.level || !Array.isArray(obj.items)) return null;
    var items = [];
    obj.items.forEach(function (x) {
      var it = normalizeGramItem(x);
      if (it) { it.level = String(obj.level).trim(); it.section = Number(obj.section) || 0; items.push(it); }
    });
    if (!items.length) return null;
    return {
      level: String(obj.level).trim(),
      section: Number(obj.section) || 0,
      sectionTitle: String(obj.sectionTitle || '').trim(),
      items: items
    };
  }

  function gramFileKey(g) { return g.level + '-' + g.section; }

  function loadGram(list) {
    var n = 0;
    (Array.isArray(list) ? list : [list]).forEach(function (o) {
      var g = normalizeGram(o);
      if (g) { gram[gramFileKey(g)] = g; n++; }
    });
    if (n) write(GRAM_KEY, gram);
    return n;
  }

  // 내장 문법(data\grammar.js)을 저장된 것과 합친다.
  // 추출이 진행 중이라 단원이 계속 늘고 내용도 고쳐지므로, 앱을 켤 때마다 확인한다.
  // 문항이 줄어드는 쪽으로는 절대 덮지 않는다 - 동기화로 받은 더 많은 자료를 지우면 안 된다.
  // 진도는 'g:' 키로 따로 저장하므로 내용을 갈아 끼워도 학습 기록은 남는다.
  function mergeDefaultGram(list) {
    var n = 0;
    (Array.isArray(list) ? list : [list]).forEach(function (o) {
      var g = normalizeGram(o);
      if (!g) return;
      var cur = gram[gramFileKey(g)];
      if (!cur || cur.items.length <= g.items.length) { gram[gramFileKey(g)] = g; n++; }
    });
    if (n) write(GRAM_KEY, gram);
    return n;
  }

  // 책의 레벨 순서대로 정렬한다.
  var LEVEL_ORDER = ['N5+N4', 'N5', 'N4', 'N3', 'N2', 'N1'];
  function levelRank(l) {
    var i = LEVEL_ORDER.indexOf(l);
    return i < 0 ? 99 : i;
  }

  function gramSections() {
    return Object.keys(gram).map(function (k) { return gram[k]; })
      .sort(function (a, b) {
        return levelRank(a.level) - levelRank(b.level) || a.section - b.section;
      });
  }

  function gramLevels() {
    var seen = {}, out = [];
    gramSections().forEach(function (g) {
      if (!seen[g.level]) { seen[g.level] = { level: g.level, items: [], sections: [] }; out.push(seen[g.level]); }
      seen[g.level].sections.push(g);
      seen[g.level].items = seen[g.level].items.concat(g.items);
    });
    return out;
  }

  function allGram() {
    var out = [];
    gramSections().forEach(function (g) {
      g.items.forEach(function (it) { out.push(it); });
    });
    return out;
  }

  function gRecOf(item) {
    return progress[gKeyOf(item)] ||
      { level: 0, due: 0, seen: 0, rO: 0, rX: 0, mO: 0, mX: 0, last: 0 };
  }

  function gStageFor(item) {
    var r = gRecOf(item);
    return stageOf(r.level, r.seen);
  }

  function gIsDue(item) {
    var r = gRecOf(item);
    if (!r.seen) return true;
    return dueMs(r) <= Date.now();
  }

  // 채점은 단어와 같은 규칙을 쓴다.
  //   patternOk = 문형을 떠올렸나, connectOk = 접속이 정확했나
  // allowPromote 가 false 면 맞혀도 레벨을 올리지 않는다.
  // 한 문형의 예문 여러 개를 한 학습에서 풀 때, 하루 만에 레벨이 몇 단계씩
  // 뛰어 복습 간격이 무너지는 것을 막으려는 것이다. (기본값은 true)
  function gGrade(item, patternOk, connectOk, allowPromote, mode) {
    if (allowPromote === undefined) allowPromote = true;
    var k = gKeyOf(item);
    var r = progress[k] || { level: 0, due: 0, seen: 0, rO: 0, rX: 0, mO: 0, mX: 0, last: 0 };
    var wasLong = isLong(r);
    // 단어와 같다. 복습일이 된 문형에서만 진도가 움직인다. 맞히든 틀리든.
    var onTime = gradeDue(r);

    if (patternOk) r.rO++; else r.rX++;
    if (connectOk) r.mO++; else r.mX++;

    if (!onTime) {
      // 연습이다. 기록만 남긴다.
    } else if (patternOk && connectOk) {
      r.miss = 0;
      if (allowPromote) {
        r.level = Math.min(MAX_LEVEL, r.level + 1);
        r.due = nextAt(INTERVALS[r.level]);
      }
      // 올리지 않을 때는 복습일도 건드리지 않는다. 첫 문제에서 정한 일정이 맞다.
    } else {
      // 하나라도 X 면 같은 날 다시 낸다 (1시간 → 4시간 → 다음날).
      if (patternOk || connectOk) r.level = Math.min(r.level, LONG_LEVEL - 1);
      else                        r.level = Math.max(0, r.level - 2);
      r.miss = Math.min((r.miss || 0) + 1, RETRY_HOURS.length);
      r.due = retryAt(r.miss);
    }
    logAttempt(r, wasLong && onTime, patternOk && connectOk, patternOk || connectOk, onTime, mode || 'gcloze');
    r.seen++;
    r.last = Date.now();
    progress[k] = r;
    write(PROG_KEY, progress);
    return r;
  }

  function gShakyList() {
    return allGram().filter(function (it) { return isShaky(gRecOf(it)); })
      .sort(function (a, b) { return shakyScore(gRecOf(b)) - shakyScore(gRecOf(a)); });
  }

  // 단어 쪽과 같은 묶음들. 아직 한 번도 안 본 문형은 '오늘의 복습'에 넣지 않는다.
  function gDueList() {
    return allGram().filter(function (it) { return gRecOf(it).seen && gIsDue(it); });
  }
  function gWeakList() {
    return allGram().filter(function (it) {
      var st = gStageFor(it);
      return st === 'unknown' || st === 'new';
    });
  }

  // 확실히 아는 문형을 복습 목록에서 빼고 장기기억으로 보낸다.
  function gMarkKnown(item) {
    var k = gKeyOf(item);
    var r = progress[k] || { level: 0, due: 0, seen: 0, rO: 0, rX: 0, mO: 0, mX: 0, last: 0 };
    r.level = MAX_LEVEL;
    r.miss = 0;
    r.due = nextAt(INTERVALS[MAX_LEVEL]);
    r.seen = (r.seen || 0) + 1;
    r.known = 1;
    r.last = Date.now();
    pushLog(r, 9, true, 'jp2ko');   // 9 = 아는 단어로 넘김
    progress[k] = r;
    write(PROG_KEY, progress);
    return r;
  }

  // 문형을 찾아 되살린다. 이어서 학습이 저장해 둔 표시로 다시 집어 온다.
  function findGram(level, no, sub) {
    var list = allGram();
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (it.level === level && it.no === no && (it.sub || null) === (sub || null)) return it;
    }
    return null;
  }

  function gSearch(q) {
    q = String(q || '').trim().toLowerCase();
    if (!q) return [];
    return allGram().filter(function (it) {
      return (it.pattern || '').toLowerCase().indexOf(q) > -1
          || (it.ko || '').toLowerCase().indexOf(q) > -1
          || (it.meaning || '').toLowerCase().indexOf(q) > -1
          || (it.connect || '').toLowerCase().indexOf(q) > -1;
    });
  }

  function gSummarize(items) {
    var s = { total: 0, unknown: 0, short: 0, long: 0, 'new': 0 };
    items.forEach(function (it) { s.total++; s[gStageFor(it)]++; });
    return s;
  }

  function gSummarizeAll() { return gSummarize(allGram()); }

  // 4지선다 보기. 같은 묶음(group)을 우선 쓰고, 모자라면 접속이 비슷한 것에서 채운다.
  function gChoices(item, n) {
    n = n || 4;
    var all = allGram();
    var same = function (a, b) { return gKeyOf(a) === gKeyOf(b); };
    var pool = all.filter(function (d) {
      return !same(d, item) && item.group && d.group === item.group && d.level === item.level;
    });
    if (pool.length < n - 1) {
      var more = all.filter(function (d) {
        return !same(d, item) && pool.indexOf(d) < 0 &&
               d.connect.charAt(0) === item.connect.charAt(0);
      });
      pool = pool.concat(shuffleArr(more));
    }
    if (pool.length < n - 1) {
      var rest = all.filter(function (d) { return !same(d, item) && pool.indexOf(d) < 0; });
      pool = pool.concat(shuffleArr(rest));
    }
    var opts = pool.slice(0, n - 1).concat([item]);
    return shuffleArr(opts);
  }

  function shuffleArr(a) {
    a = a.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)), t = a[i];
      a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* ---------- 데이터 적재 ---------- */

  function normalizeExamples(v) {
    if (!Array.isArray(v)) return [];
    return v.map(function (e) {
      if (typeof e === 'string') return { jp: e.trim(), ko: '' };
      if (!e || !e.jp) return null;
      return { jp: String(e.jp).trim(), ko: String(e.ko == null ? '' : e.ko).trim() };
    }).filter(Boolean);
  }

  function normalizeGrammar(v) {
    if (!Array.isArray(v)) return [];
    return v.map(function (g) {
      // "동사 보통형 + だけあって -(인) 만큼" 처럼 한 줄로 줘도 받아들인다.
      if (typeof g === 'string') {
        var s = g.trim();
        if (!s) return null;
        var m = s.split(/\s+[-–—]\s+|\s{2,}/);
        return m.length > 1 ? { form: m[0].trim(), meaning: m.slice(1).join(' ').trim() }
                            : { form: s, meaning: '' };
      }
      if (!g || !g.form) return null;
      return { form: String(g.form).trim(), meaning: String(g.meaning == null ? '' : g.meaning).trim() };
    }).filter(Boolean);
  }

  function normalizeRelated(v) {
    if (!Array.isArray(v)) return [];
    return v.map(function (r) {
      if (!r || !r.word) return null;
      return {
        word: String(r.word).trim(),
        reading: String(r.reading == null ? '' : r.reading).trim(),
        pos: String(r.pos == null ? '' : r.pos).trim(),
        meaning: String(r.meaning == null ? '' : r.meaning).trim()
      };
    }).filter(Boolean);
  }

  // v116 에 잠깐 DAY 100~107 로 넣었던 듣기 수업 단어. 동기화로 다시 들어오지 않게 걸러 낸다.
  function isLcDay(obj) {
    return !!obj && Number(obj.day) >= 100 && Number(obj.day) <= 107 && /^듣기 \d과/.test(String(obj.title || ''));
  }

  function normalizeDay(obj) {
    if (!obj || obj.day == null || !Array.isArray(obj.words)) return null;
    if (isLcDay(obj)) return null;
    var words = [];
    obj.words.forEach(function (w) {
      if (!w || !w.word) return;
      words.push({
        no: w.no != null ? w.no : null,
        word: String(w.word).trim(),
        reading: (w.reading == null || w.reading === '') ? '-' : String(w.reading).trim(),
        pos: String(w.pos == null ? '' : w.pos).trim(),
        meaning: String(w.meaning == null ? '' : w.meaning).trim(),
        star: !!w.star,
        examples: normalizeExamples(w.examples),
        grammar: normalizeGrammar(w.grammar),
        related: normalizeRelated(w.related)
      });
    });
    if (!words.length) return null;
    // v: 단어장 원본을 고친 시각(build-vocab.ps1 이 붙인다). 같은 Day 면 v 가 큰 쪽이 새 단어장이다.
    return { day: Number(obj.day), title: String(obj.title || '').trim(), v: Number(obj.v) || 0, words: words };
  }

  /* ---------- 두 책에 같이 실린 단어 ---------- */
  // N3 단어장과 N2 단어장에는 단어와 읽기가 같은 단어가 308개 있다. N2 쪽을 남긴다.
  // 원본을 고치지 않고 'N3 의 이 키는 N2 의 이 키로 옮겨졌다'는 표로 처리한다.
  // 표는 동기화로 같이 넘어간다. 옛 데이터를 가진 기기가 원본 N3 를 다시 보내와도
  // 받는 쪽이 같은 표로 다시 걸러내므로 지운 단어가 되살아나지 않는다.
  var moved = {};

  function mergeMoved(inc) {
    if (!inc || typeof inc !== 'object') return 0;
    var n = 0;
    Object.keys(inc).forEach(function (k) {
      if (typeof inc[k] !== 'string' || moved[k] === inc[k]) return;
      if (unmoved[k] === inc[k]) return;   // 되돌린 옮김. 옛 기기가 보내와도 다시 넣지 않는다
      moved[k] = inc[k];
      movedBack = null;   // 표가 바뀌면 되짚기 표도 다시 만든다
      n++;
    });
    if (n) write(MOVED_KEY, moved);
    return n;
  }

  // 옮겨진 단어를 한 Day 에서 뺀다. 뺀 개수를 돌려준다.
  function dropMoved(d) {
    if (!d || !d.words) return 0;
    var before = d.words.length;
    d.words = d.words.filter(function (w) { return !moved[keyOf(d.day, w)]; });
    return before - d.words.length;
  }

  function dropMovedAll() {
    var n = 0;
    Object.keys(days).forEach(function (k) {
      n += dropMoved(days[k]);
      if (!days[k].words.length) delete days[k];
    });
    return n;
  }

  // 옮겨진 단어에 쌓인 학습 기록을 N2 쪽으로 옮긴다.
  // 두 기기에서 따로 옮겨질 수 있으므로 양쪽에 다 있으면 나중에 학습한 쪽을 남긴다.
  // 횟수를 더하지 않는다. 같은 기록이 동기화로 양쪽에 와 있을 수 있어 두 번 세게 된다.
  // 옮기기 전 기록은 이 기기에 따로 남겨 둔다.
  function moveProgress() {
    var bk = null, n = 0;
    Object.keys(moved).forEach(function (oldK) {
      var r = progress[oldK];
      if (!r) return;
      var newK = moved[oldK], cur = progress[newK];
      if (!cur || (r.last || 0) > (cur.last || 0)) progress[newK] = r;
      if (!bk) bk = read(MOVED_BK_KEY, {});
      var prev = bk[oldK];
      if (!prev || (r.last || 0) > (prev.last || 0)) bk[oldK] = r;
      delete progress[oldK];
      n++;
    });
    if (n) {
      write(PROG_KEY, progress);
      write(MOVED_BK_KEY, bk);
    }
    return n;
  }

  /* ---------- 옮겼다가 되돌린 단어 ---------- */
  // v121 에 N1급으로 보고 DAY 110~120 으로 뺐던 단어를 v125 에서 모두 원래 DAY 로 되돌렸다.
  // 옮김 표는 기기마다 저장돼 있고 받기로도 다시 들어오므로, 표(VOCAB_UNMOVED)로 켤 때와 받을 때마다 푼다.
  // 폰 배포본에는 단어장 파일이 비어 있어 이 표가 없다. 그래서 표도 저장해 두고 올리기·받기로 실어 보낸다.
  //  - 옮김 표에서 그 줄을 지운다
  //  - 옮겼던 자리의 단어를 빼고, 원래 DAY 에 빠져 있는 단어는 내장 단어장에서 되살린다
  //  - 학습 기록·별·한자 모드 기록을 원래 키로 돌린다(양쪽에 있으면 나중 것)
  var unmoved = {};     // 원래 키 -> 옮겼던 키
  var unmovedTo = {};   // 옮겼던 키 -> 원래 키

  function loadUnmoved() {
    unmoved = {}; unmovedTo = {};
    mergeUnmoved(read(UNMOVED_KEY, {}), true);
    mergeUnmoved(global.VOCAB_UNMOVED);
  }

  function mergeUnmoved(inc, loading) {
    if (!inc || typeof inc !== 'object') return 0;
    var n = 0;
    Object.keys(inc).forEach(function (k) {
      if (typeof inc[k] !== 'string' || unmoved[k] === inc[k]) return;
      unmoved[k] = inc[k]; unmovedTo[inc[k]] = k;
      n++;
    });
    if (n && !loading) write(UNMOVED_KEY, unmoved);
    return n;
  }

  function applyUnmoved() {
    var n = 0;
    Object.keys(unmoved).forEach(function (k) {
      if (moved[k] === unmoved[k]) { delete moved[k]; n++; }
    });
    if (n) { movedBack = null; write(MOVED_KEY, moved); }

    var vch = false;
    Object.keys(days).forEach(function (dk) {
      var d = days[dk], before = d.words.length;
      d.words = d.words.filter(function (w) { return !unmovedTo[keyOf(d.day, w)]; });
      if (d.words.length === before) return;
      vch = true;
      if (!d.words.length) delete days[dk];
    });
    var need = {};   // 원래 DAY -> 되살릴 키들
    Object.keys(unmoved).forEach(function (k) {
      var day = Number(k.slice(0, k.indexOf('-')));
      var d = days[day];
      if (d && d.words.some(function (w) { return keyOf(day, w) === k; })) return;
      (need[day] = need[day] || {})[k] = 1;
    });
    (global.DEFAULT_VOCAB || []).forEach(function (raw) {
      var want = need[raw.day];
      if (!want) return;
      var nd = normalizeDay(raw);
      if (!nd) return;
      var cur = days[nd.day];
      if (!cur) { cur = days[nd.day] = { day: nd.day, title: nd.title, v: nd.v, words: [] }; }
      nd.words.forEach(function (w) { if (want[keyOf(nd.day, w)]) cur.words.push(w); });
      cur.words.sort(function (a, b) { return (a.no || 0) - (b.no || 0); });
      vch = true;
    });
    if (vch) write(VOCAB_KEY, days);

    var pn = 0, mn = 0, kn = 0;
    Object.keys(unmovedTo).forEach(function (toK) {
      var k = unmovedTo[toK];
      var r = progress[toK];
      if (r) {
        if (!progress[k] || (r.last || 0) > (progress[k].last || 0)) progress[k] = r;
        delete progress[toK]; pn++;
      }
      var m = marks[toK];
      if (m) {
        if (!marks[k] || (m.at || 0) > (marks[k].at || 0)) marks[k] = m;
        delete marks[toK]; mn++;
      }
      var t = kseen[toK];
      if (t) {
        if (!kseen[k] || kseen[k] < t) kseen[k] = t;
        delete kseen[toK]; kn++;
      }
    });
    if (pn) write(PROG_KEY, progress);
    if (mn) write(MARK_KEY, marks);
    if (kn) write(KSEEN_KEY, kseen);
    return n + pn;
  }

  // 옮겨진 단어가 원래 N3 몇 일에 있었는지. 없으면 0.
  // 목록과 문제 화면에 'DAY 30→81' 처럼 두 Day 를 같이 적어,
  // 펼친 적 없는 Day 의 단어가 복습에 떠서 헷갈리는 일을 없앤다.
  var movedBack = null;
  function fromDay(day, w) {
    if (!movedBack) {
      movedBack = {};
      Object.keys(moved).forEach(function (k) {
        var to = moved[k];
        if (!movedBack[to]) movedBack[to] = Number(k.slice(0, k.indexOf('-')));
      });
    }
    return movedBack[keyOf(day, w)] || 0;
  }

  // 옛 참조(시험 기록, 이어하기)로 지금 단어를 찾는다. 옮겨진 단어면 N2 쪽을 돌려준다.
  function locate(dayNo, no, wordText) {
    var w = findWord(dayNo, no, wordText);
    if (w) return { day: dayNo, w: w };
    var key = dayNo + '-' + (no != null ? no : wordText);
    var to = moved[key] || unmovedTo[key];
    if (!to) return null;
    var i = to.indexOf('-');
    var nd = Number(to.slice(0, i)), rest = to.slice(i + 1);
    var nn = /^\d+$/.test(rest) ? Number(rest) : null;
    w = findWord(nd, nn, nn == null ? rest : wordText);
    return w ? { day: nd, w: w } : null;
  }

  /* ---------- 한자 모드로 공부한 단어 ---------- */
  // 한자 칸에서 시작한 학습에만 적는다. 한자 모드의 복습은 이 표에 있는 단어 가운데
  // 복습일이 된 것만 낸다. 그래서 Day 학습으로 본 단어가 한자 쪽 복습에 섞이지 않는다.
  var kseen = {};

  function markKanjiSeen(day, word) {
    var k = keyOf(day, word);
    kseen[k] = Date.now();
    write(KSEEN_KEY, kseen);
  }

  function isKanjiSeen(day, word) { return !!kseen[keyOf(day, word)]; }

  function kanjiSeenCount() { return Object.keys(kseen).length; }

  // 기기끼리는 합집합으로 모은다. 한쪽에서 본 것을 다른 쪽에서 안 본 것으로 되돌리지 않는다.
  function mergeKanjiSeen(inc) {
    if (!inc || typeof inc !== 'object') return 0;
    var n = 0;
    Object.keys(inc).forEach(function (k) {
      var t = Number(inc[k]) || 1;
      if (!kseen[k] || kseen[k] < t) { kseen[k] = t; n++; }
    });
    if (n) write(KSEEN_KEY, kseen);
    return n;
  }

  /* ---------- 시험 대비(대학 수업) ---------- */
  // 수업 교재로 만든 정리·예상 문제. 책 내용이라 배포본에는 없고 PC 에만 data/exam.js 로 들어 있다.
  // 폰은 올리기·받기로 받아 저장소에 둔다. 문서 판(v)이 큰 쪽을 쓴다.
  // 푼 기록(examProg)은 단어 진도와 따로 둔다. 시험이 끝나면 통째로 의미가 없어지는 기록이라 섞지 않는다.
  var EXAMD_KEY = 'jvocab.examData.v1';
  var EXAMP_KEY = 'jvocab.examProg.v1';
  var examData = null;      // { v, info, lessons, questions }
  var examBuiltinV = 0;     // 내장본의 판. 같은 판이면 저장소에 또 두지 않는다
  var examProg = {};        // 문제 id -> { n: 푼 횟수, ok: 마지막에 맞혔나 1/0, w: 틀린 횟수, at }
  SYNCED_KEYS[EXAMP_KEY] = 1;   // 푼 기록이 생기면 '올릴 것 있음' 으로 보인다

  function mergeExamData(inc) {
    if (!inc || typeof inc !== 'object' || !inc.questions) return 0;
    if (examData && (Number(examData.v) || 0) >= (Number(inc.v) || 0)) return 0;
    examData = inc;
    persistExamData();
    return 1;
  }

  function persistExamData() {
    if (!examData) return;
    if (examBuiltinV && (Number(examData.v) || 0) <= examBuiltinV) {
      try { localStorage.removeItem(EXAMD_KEY); } catch (e) {}
      return;
    }
    write(EXAMD_KEY, examData);
  }

  function examGrade(id, ok) {
    var p = examProg[id] || { n: 0, ok: 0, w: 0, at: 0 };
    p.n++; p.ok = ok ? 1 : 0; if (!ok) p.w++; p.at = Date.now();
    examProg[id] = p;
    write(EXAMP_KEY, examProg);
  }

  // 기기마다 푼 기록은 문제마다 나중에 푼 쪽을 따른다. 횟수는 큰 쪽을 남긴다.
  function mergeExamProg(inc) {
    if (!inc || typeof inc !== 'object') return 0;
    var n = 0;
    Object.keys(inc).forEach(function (id) {
      var a = examProg[id], b = inc[id];
      if (!b || !b.at) return;
      if (!a || b.at > a.at) {
        examProg[id] = { n: Math.max(b.n || 0, a ? a.n : 0), ok: b.ok ? 1 : 0,
                         w: Math.max(b.w || 0, a ? a.w : 0), at: b.at };
        n++;
      }
    });
    if (n) write(EXAMP_KEY, examProg);
    return n;
  }

  function examResetProg(ids) {
    (ids || Object.keys(examProg)).forEach(function (id) { delete examProg[id]; });
    write(EXAMP_KEY, examProg);
  }

  /* ---------- 주의할 단어 ---------- */
  // 공부하다가 별을 눌러 모아 두는 목록. 진도와는 상관이 없다.
  // 뗄 때도 뗀 시각을 남긴다. 그래야 한 기기에서 뗀 것이 받기로 다른 기기에서도 떨어진다.
  // 합칠 때는 단어마다 나중에 누른 쪽을 따른다.
  var marks = {};

  function isMarkedKey(k) { return !!(marks[k] && marks[k].on); }
  function isMarked(day, w) { return isMarkedKey(keyOf(day, w)); }

  function toggleMarkKey(k) {
    var on = !isMarkedKey(k);
    marks[k] = { on: on ? 1 : 0, at: Date.now() };
    write(MARK_KEY, marks);
    return on;
  }

  function mergeMarks(inc) {
    if (!inc || typeof inc !== 'object') return 0;
    var n = 0;
    Object.keys(inc).forEach(function (k) {
      var r = inc[k];
      if (!r || typeof r !== 'object') return;
      var cur = marks[k];
      if (cur && (cur.at || 0) >= (r.at || 0)) return;
      marks[k] = { on: r.on ? 1 : 0, at: r.at || 0 };
      n++;
    });
    if (n) write(MARK_KEY, marks);
    return n;
  }

  // 옮겨진 단어에 붙은 별도 N2 쪽으로 옮긴다. 양쪽에 있으면 나중에 누른 쪽을 따른다.
  function moveMarks() {
    var n = 0;
    Object.keys(moved).forEach(function (oldK) {
      var r = marks[oldK];
      if (!r) return;
      var newK = moved[oldK], cur = marks[newK];
      if (!cur || (r.at || 0) > (cur.at || 0)) marks[newK] = r;
      delete marks[oldK];
      n++;
    });
    if (n) write(MARK_KEY, marks);
    return n;
  }

  // 별 붙인 단어. 최근에 붙인 것이 위에 온다.
  function markedList() {
    var out = [];
    Object.keys(marks).forEach(function (k) {
      var r = marks[k];
      if (!r || !r.on) return;
      var i = k.indexOf('-');
      var day = Number(k.slice(0, i)), rest = k.slice(i + 1);
      var no = /^\d+$/.test(rest) ? Number(rest) : null;
      var hit = locate(day, no, no == null ? rest : null);
      if (hit) out.push({ day: hit.day, w: hit.w, at: r.at || 0 });
    });
    out.sort(function (a, b) { return b.at - a.at; });
    return out.map(function (x) { return { day: x.day, w: x.w }; });
  }

  /* ---------- 접두어·접미어 ---------- */
  // N2 단어장에 따로 실린 표. 단어처럼 학습 기록을 두지 않고 보기만 한다.
  var affixes = null;

  function arrOf(v) {
    if (Array.isArray(v)) return v;
    return (v && typeof v === 'object') ? Object.keys(v).map(function (k) { return v[k]; }) : [];
  }

  // Firebase 는 배열을 객체로 돌려줄 때가 있다. 어느 모양이 와도 같은 모양으로 편다.
  function normalizeAffixes(a) {
    if (!a || typeof a !== 'object') return null;
    var fix = function (list) {
      return arrOf(list).filter(Boolean).map(function (x) {
        return {
          word: String(x.word || ''), reading: String(x.reading || ''), meaning: String(x.meaning || ''),
          examples: arrOf(x.examples).filter(Boolean).map(function (e) {
            return { word: String(e.word || ''), reading: String(e.reading || ''), meaning: String(e.meaning || '') };
          })
        };
      });
    };
    return { title: String(a.title || ''), prefixes: fix(a.prefixes), suffixes: fix(a.suffixes) };
  }

  function affixCount(a) {
    if (!a) return 0;
    return arrOf(a.prefixes).length + arrOf(a.suffixes).length;
  }

  function getAffixes() { return affixes; }

  /* ---------- 문단 읽기 ---------- */
  // 한 Day 의 단어를 모두 넣어 지은 글. 학습 기록은 두지 않고 읽기만 한다.
  // 폰 배포본에는 들어 있지 않으므로 단어처럼 동기화로 건너간다.
  // 같은 Day 가 둘이면 v(원본 파일을 고친 시각)가 큰 쪽을 쓴다. 글을 고쳐도 폰까지 닿게 하려는 것.
  var stories = {};

  function normalizeStory(s) {
    if (!s || typeof s !== 'object' || !Number(s.day)) return null;
    var paras = arrOf(s.paragraphs).filter(Boolean).map(function (p) {
      return {
        jp: String(p.jp || ''), ko: String(p.ko || ''),
        // 문단마다 매긴 JLPT 급수. 글 화면에 작게 적는다. 없거나 이상한 값이면 비워 둔다.
        level: /^N[1-5]$/.test(p.level) ? p.level : '',
        words: arrOf(p.words).filter(Boolean).map(function (x) {
          return { no: x.no != null ? Number(x.no) : null, form: String(x.form || '') };
        })
      };
    }).filter(function (p) { return p.jp; });
    if (!paras.length) return null;
    return {
      day: Number(s.day), set: Math.max(1, Number(s.set) || 1),
      title: String(s.title || ''), v: Number(s.v || 0), paragraphs: paras
    };
  }

  // 한 Day 에 글이 여러 편일 수 있다. 'Day-편' 을 키로 쓴다.
  // v78 은 Day 만 키로 썼다. 그때 저장된 것은 편 번호가 없으니 1편으로 읽힌다.
  // arrOf 는 객체든 배열이든 편다. Firebase 가 번호 키 객체를 배열로 돌려줄 때가 있다.
  // 내장본(data/stories.js)에 있는 글의 판. 저장소에 또 둘 필요가 없는 것들이다.
  var builtinStories = {};

  function mergeStories(inc, builtin) {
    var n = 0;
    arrOf(inc).forEach(function (raw) {
      var s = normalizeStory(raw);
      if (!s) return;
      var id = s.day + '-' + s.set;
      if (builtin) builtinStories[id] = s.v || 0;
      var cur = stories[id];
      if (cur && (cur.v || 0) >= s.v) return;
      stories[id] = s;
      n++;
    });
    // 바뀐 것이 있을 때만 쓴다. 매번 쓰면 켤 때마다 안 올린 기록이 생긴 것처럼 보인다.
    if (n) persistStories();
    return n;
  }

  // 저장소에는 '내장본에 없는 글' 만 남긴다.
  // PC 앱은 data/stories.js 가 원본이라, 같은 글을 저장소에 또 두면 자리만 먹는다(260만 자,
  // 한도의 절반). 폰 배포본은 내장본이 비어 있으므로 지금까지처럼 전부 저장된다.
  // 올리기는 메모리에 합쳐진 글 전부를 보내므로 폰으로 가는 데는 달라지는 것이 없다.
  // 1~3편은 IndexedDB 에 둔다(storyIdb). 폰·친구 기기에서 글 260만 자가 localStorage(5MB)의
  // 절반을 먹어, 진도까지 쌓이면 꽉 차서 저장이 실패했다. 4편은 그대로 localStorage.
  // IndexedDB 에 써지고 다시 읽어 같은 것을 확인한 뒤에야 localStorage 에서 뺀다.
  function persistStories() {
    var keep = {}, big = {}, n = 0, nb = 0;
    Object.keys(stories).forEach(function (id) {
      var s = stories[id];
      if (builtinStories[id] != null && builtinStories[id] >= (s.v || 0)) return;
      if (s.set <= IDB_LAST_SET) { big[id] = s; nb++; }
      keep[id] = s; n++;
    });
    if (idbState === 'ok' && nb) {
      idbPut(IDB_STORY, big, function (ok) {
        if (!ok) return;
        Object.keys(big).forEach(function (id) { delete keep[id]; });
        try { localStorage.setItem(IDB_MARK, '1'); } catch (e) {}
        writeStoriesLS(keep, n - nb);
      });
      return;
    }
    writeStoriesLS(keep, n);
  }

  function writeStoriesLS(keep, n) {
    var cur = null;
    try { cur = localStorage.getItem(STORY_KEY); } catch (e) {}
    // 남길 것이 없으면 아예 비운다. 지우는 것은 '바뀜' 으로 치지 않는다(올릴 거리가 아니다).
    if (!n) { try { if (cur) localStorage.removeItem(STORY_KEY); } catch (e) {} return; }
    var s = JSON.stringify(keep);
    if (cur === s) return;   // 같은 것을 또 쓰면 안 올린 기록이 생긴 척한다
    // 1~3편을 IndexedDB 로 덜어내는 것은 글이 바뀐 것이 아니다. 줄어들 때는 '바뀜' 으로 치지 않는다.
    if (cur && s.length < cur.length) {
      try { localStorage.setItem(STORY_KEY, s); return; } catch (e) {}
    }
    write(STORY_KEY, keep);
  }

  /* ---------- IndexedDB (문단 읽기 1~3편) ---------- */
  var IDB_NAME = 'jvocab', IDB_OS = 'kv', IDB_STORY = 'stories.v1';
  var IDB_LAST_SET = 3;
  var IDB_MARK = 'jvocab.storyIdb.v1';   // 1~3편을 옮긴 적이 있다. 그 뒤로 못 읽으면 글이 빠진 채다
  var idbState = 'wait';   // wait: 아직 안 읽음 · ok: 씀 · off: 이 기기에서 못 씀(전처럼 localStorage 만)

  function idbOpen(cb) {
    var done = false;
    var fin = function (db) { if (done) return; done = true; cb(db); };
    try {
      var rq = global.indexedDB.open(IDB_NAME, 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore(IDB_OS); };
      rq.onsuccess = function () { fin(rq.result); };
      rq.onerror = rq.onblocked = function () { fin(null); };
    } catch (e) { fin(null); }
    setTimeout(function () { fin(null); }, 3000);   // 열리지도 실패하지도 않는 브라우저가 있다
  }

  function idbGet(key, cb) {
    idbOpen(function (db) {
      if (!db) return cb(undefined, false);
      try {
        var rq = db.transaction(IDB_OS, 'readonly').objectStore(IDB_OS).get(key);
        rq.onsuccess = function () { cb(rq.result, true); };
        rq.onerror = function () { cb(undefined, false); };
      } catch (e) { cb(undefined, false); }
    });
  }

  // 쓰고 나서 다시 읽어 같은지 본다. 같을 때만 ok.
  function idbPut(key, val, cb) {
    var want = JSON.stringify(val);
    idbOpen(function (db) {
      if (!db) return cb(false);
      try {
        var tx = db.transaction(IDB_OS, 'readwrite');
        tx.objectStore(IDB_OS).put(want, key);
        tx.oncomplete = function () {
          idbGet(key, function (got, ok) { cb(ok && got === want); });
        };
        tx.onerror = tx.onabort = function () { cb(false); };
      } catch (e) { cb(false); }
    });
  }

  // 켤 때 한 번. IndexedDB 의 글을 합치고, localStorage 에 남은 1~3편을 옮긴다.
  // 끝나면 cb(바뀐 글 수). 못 쓰는 기기면 아무것도 지우지 않는다.
  function loadStoriesIdb(cb) {
    if (!global.indexedDB) { idbState = 'off'; return cb(0); }
    idbGet(IDB_STORY, function (raw, ok) {
      if (!ok) { idbState = 'off'; return cb(0); }
      idbState = 'ok';
      var inc = {};
      try { inc = raw ? JSON.parse(raw) : {}; } catch (e) { inc = {}; }
      var n = mergeStories(inc);   // 바뀐 것이 있으면 여기서 persistStories 가 돈다
      if (!n) persistStories();    // 없어도 localStorage 에 남은 1~3편은 옮긴다
      cb(n);
    });
  }

  function storyList() {
    return Object.keys(stories).map(function (k) { return stories[k]; })
      .sort(function (a, b) { return a.day - b.day || a.set - b.set; });
  }

  // 그 Day 의 글들. 편 순서대로.
  function storySets(day) {
    return storyList().filter(function (s) { return s.day === Number(day); });
  }

  function getStory(day, set) { return stories[day + '-' + (set || 1)] || null; }

  function addDays(list) {
    var added = 0;
    list.forEach(function (raw) {
      var d = normalizeDay(raw);
      if (!d) return;
      // 두 책에 같이 실린 단어는 파일로 다시 넣어도 N3 쪽을 뺀다.
      dropMoved(d);
      if (!d.words.length) return;
      // 손으로 넣은 파일은 지금 넣은 것이 가장 새 단어장이다. 내장 단어장에 덮이지 않게 v 를 지금으로 둔다.
      d.v = Date.now();
      days[d.day] = d;
      added++;
    });
    if (added) write(VOCAB_KEY, days);
    return added;
  }

  // CSV/TSV: day,no,word,reading,meaning  (헤더 줄은 있어도 되고 없어도 됨)
  function parseDelimited(text) {
    var sep = text.indexOf('\t') > -1 ? '\t' : ',';
    var byDay = {};
    text.split(/\r?\n/).forEach(function (line) {
      if (!line.trim()) return;
      var raw = line.split(sep);
      if (raw.length < 5) return;
      var cell = function (i) { return String(raw[i] == null ? '' : raw[i]).trim().replace(/^"|"$/g, ''); };
      if (!/^\d+$/.test(cell(0))) return; // 헤더 등 건너뜀
      var d = Number(cell(0));
      if (!byDay[d]) byDay[d] = { day: d, title: '', words: [] };
      // 품사 칸은 있어도 되고 없어도 된다. 5번째 칸이 품사 표기면 품사로 본다.
      var hasPos = POS_RE.test(cell(4));
      var mStart = hasPos ? 5 : 4;
      // 뜻에 쉼표가 흔하므로 그 뒤부터 줄 끝까지를 통째로 뜻으로 본다.
      byDay[d].words.push({
        no: /^\d+$/.test(cell(1)) ? Number(cell(1)) : null,
        word: cell(2), reading: cell(3),
        pos: hasPos ? cell(4) : '',
        meaning: raw.slice(mStart).join(sep).trim().replace(/^"|"$/g, '')
      });
    });
    return Object.keys(byDay).map(function (k) { return byDay[k]; });
  }

  function importText(text) {
    var trimmed = text.replace(/^﻿/, '').trim();
    if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') {
      var json = JSON.parse(trimmed);
      return addDays(Array.isArray(json) ? json : [json]);
    }
    return addDays(parseDelimited(trimmed));
  }

  /* ---------- 기억 단계 ---------- */

  // 레벨 0 = 아직 못 맞춘 단어, 1~3 = 간격이 짧은 단기기억,
  // 4~5 = 14일·21일 간격을 견딘 장기기억.
  /* ---------- 채점 기록 ---------- */
  // 지금 레벨만 보면 '한 번도 안 틀리고 올라온 단어'와 '올라갔다 떨어지기를
  // 반복한 단어'가 똑같아 보인다. 그래서 시험 결과를 따로 남긴다.
  // 기기 사이로 동기화되므로 짧게. 최근 12번만 남긴다.
  //   '2' 둘 다 정답 · '1' 하나만 정답 · '0' 둘 다 오답
  var HIST_MAX = 12;

  // 채점 하나를 시각까지 남긴다. 결과만 남기면 사흘에 걸쳐 맞힌 것과
  // 한 자리에서 세 번 맞힌 것을 구별할 수 없어, 왜 이 단계가 됐는지 따질 수가 없다.
  //
  // 동기화로 통째로 오가므로 최대한 작게 적는다. 한 줄이 [분, 코드] 두 정수다.
  //   분   = 1970년부터 지난 분 (초 단위까지 볼 일은 없다)
  //   코드 = 복습일여부*100 + 모드*10 + 결과
  //          결과 2 둘 다 · 1 하나만 · 0 둘 다 틀림 · 9 아는 단어로 넘김
  var LOG_MAX = 30;
  var MODE_CODE = { jp2ko: 0, ko2jp: 1, gcloze: 2, gchoice: 3, timed: 4 };

  function pushLog(r, code, onTime, mode) {
    if (!r.log) r.log = [];
    r.log.push([Math.round(Date.now() / 60000),
                (onTime ? 100 : 0) + (MODE_CODE[mode] || 0) * 10 + code]);
    if (r.log.length > LOG_MAX) r.log = r.log.slice(-LOG_MAX);
  }

  // 화면에서 읽기 좋은 형태로 돌려준다. 시각이 없는 옛 기록도 같이 다룬다.
  function logEntries(r) {
    if (r.log && r.log.length) {
      return r.log.map(function (e) {
        var v = e[1];
        return { t: e[0] * 60000, code: v % 10, mode: Math.floor(v / 10) % 10, onTime: v >= 100 };
      });
    }
    return (r.hist || '').split('').map(function (c) {
      return { t: 0, code: Number(c), mode: 0, onTime: null };
    });
  }

  // 타임어택에서 제한시간을 넘긴 것. 레벨은 건드리지 않는다.
  // 아는데 느린 것과 모르는 것은 다른 문제라, 오답으로 치면 둘이 섞여 버린다.
  function markSlow(day, word) {
    var k = keyOf(day, word);
    var r = progress[k] || { level: 0, due: 0, seen: 0, rO: 0, rX: 0, mO: 0, mX: 0, last: 0 };
    r.slow = (r.slow || 0) + 1;
    progress[k] = r;
    pushLog(r, 8, false, 'jp2ko');   // 8 = 시간초과
    write(PROG_KEY, progress);
    return r;
  }

  // 시간초과 기록은 지울 수 있어야 한다. 키보드가 먹통이 되거나 손을 놓친 것까지
  // 느린 단어로 남으면 목록을 믿을 수 없게 된다.
  function clearSlowKey(k) {
    var r = progress[k];
    if (!r || !r.slow) return false;
    delete r.slow;
    write(PROG_KEY, progress);
    return true;
  }

  function clearAllSlow() {
    var n = 0;
    Object.keys(progress).forEach(function (k) {
      if (progress[k] && progress[k].slow) { delete progress[k].slow; n++; }
    });
    if (n) write(PROG_KEY, progress);
    return n;
  }

  // 느린 단어. 시간초과가 잦은 것부터 앞에 온다.
  function slowList() {
    return allWords().filter(function (e) { return (recOf(e.day, e.w).slow || 0) > 0; })
      .sort(function (a, b) {
        return (recOf(b.day, b.w).slow || 0) - (recOf(a.day, a.w).slow || 0);
      });
  }

  // 타임어택 대상 = 이미 한 번이라도 익힌 단어. 모르는 단어에 시간을 재는 건 의미가 없다.
  function learnedList() {
    return allWords().filter(function (e) {
      var st = stageFor(e.day, e.w);
      return st === 'short' || st === 'long';
    });
  }

  function logAttempt(r, wasLong, bothOk, oneOk, onTime, mode) {
    r.tries = (r.tries || 0) + 1;
    if (!bothOk) {
      r.fails = (r.fails || 0) + 1;
      // 장기기억까지 갔다가 다시 틀렸다. '안다고 생각했는데 틀리는' 단어의 표시.
      if (wasLong) r.lapse = (r.lapse || 0) + 1;
    }
    r.hist = ((r.hist || '') + (bothOk ? '2' : (oneOk ? '1' : '0'))).slice(-HIST_MAX);
    pushLog(r, bothOk ? 2 : (oneOk ? 1 : 0), onTime, mode);
  }

  function isLong(r) { return !!r.seen && r.level >= LONG_LEVEL; }

  function failRate(r) {
    var t = r.tries || 0;
    return t ? (r.fails || 0) / t : 0;
  }

  // 흔들리는 정도. 오답률이 기준이므로 오답률을 먼저 본다.
  // 장기기억까지 갔다가 떨어진 적이 있으면 크게 더하고,
  // 오답률이 같으면 많이 틀린 쪽이 앞에 오게 한다.
  function shakyScore(r) {
    return (r.lapse || 0) * 2 + failRate(r) * 3 + Math.min(r.fails || 0, 10) * 0.05;
  }

  // 흔들리는 단어 = 두 번 이상 봤는데 오답률이 50% 이상인 단어.
  // lapse 는 따로 본다. 여러 번 맞혀서 오답률은 낮아도 장기기억에서 떨어진 적이
  // 있으면 '안다고 생각했는데 틀리는' 단어라 여기 들어와야 한다.
  var SHAKY_RATE = 0.5;
  function isShaky(r) {
    return !!r.seen && (((r.tries || 0) >= 2 && failRate(r) >= SHAKY_RATE) || (r.lapse || 0) >= 1);
  }

  function stageOf(level, seen) {
    if (!seen) return 'new';
    if (level === 0) return 'unknown';
    return level < LONG_LEVEL ? 'short' : 'long';
  }

  var STAGE_LABEL = { 'new': '미학습', unknown: '모르는 단어', short: '단기기억', long: '장기기억' };

  function recOf(day, word) {
    var k = keyOf(day, word);
    return progress[k] || { level: 0, due: 0, seen: 0, rO: 0, rX: 0, mO: 0, mX: 0, last: 0 };
  }

  function stageFor(day, word) {
    var r = recOf(day, word);
    return stageOf(r.level, r.seen);
  }

  function isDue(day, word) {
    var r = recOf(day, word);
    if (!r.seen) return true;
    return dueMs(r) <= Date.now();
  }

  /* ---------- 채점 ---------- */
  // 읽는 법 O/X, 뜻 O/X 두 체크로 점수를 갱신한다.
  //   둘 다 O  → 레벨 +1 (간격이 늘어남 = 장기기억으로 이동)
  //   하나만 O → 레벨을 3 이하로 내리고 내일 다시
  //   둘 다 X  → 레벨 -2, 그리고 같은 날 다시 (1시간 → 4시간 → 다음날)
  // 진도는 복습일이 된 단어에서만 움직인다. 맞히든 틀리든.
  //
  //   장기기억은 '시간이 지난 뒤에도 떠올랐다'는 뜻이다. 임의로 연 학습이 일정을
  //   흔들면, 그 단어를 진짜 장기기억으로 넘긴 것인지 방금 본 잔상으로 맞힌 것인지
  //   구별할 수 없게 된다. 그러면 이 앱이 재는 것이 아무 의미가 없다.
  //
  //   그래서 모름·품사별·한자별·오답률·랜덤·흔들리는 단어·타임어택은 전부 연습이다.
  //   기록(오답률·느린 단어·시험 이력)에는 다 남으므로 무엇을 못하는지는 그대로 보인다.
  //   아직 한 번도 안 본 단어는 복습 대상이므로 첫 학습은 정상적으로 반영된다.
  function gradeDue(r) {
    return !r.seen || dueMs(r) <= Date.now();
  }

  // 지금 O 를 주면 며칠 뒤에, X 를 주면 몇 시간 뒤에 다시 나오는지.
  // 버튼에 적어 두면 누르기 전에 결과가 보인다.
  // 복습일이 되기 전에 연습으로 푸는 판은 일정을 건드리지 않으므로 null 을 준다.
  function gapPreview(day, word) {
    var r = recOf(day, word);
    var due = gradeDue(r);
    var up = Math.min(MAX_LEVEL, (r.level || 0) + 1);
    var miss = Math.min((r.miss || 0) + 1, RETRY_HOURS.length);
    return {
      early: !due,                   // 복습일 전이면 맞혀도 그대로다(틀리면 내려간다)
      okDays: INTERVALS[up],
      okLong: up >= LONG_LEVEL,      // 이번에 맞히면 장기기억으로 넘어가는가
      noHours: RETRY_HOURS[miss - 1] // 0 은 시간이 아니라 '다음날'
    };
  }

  // noSchedule 이면 기록만 남기고 레벨과 복습일은 건드리지 않는다.
  // 타임어택이 그렇다. 시간에 쫓겨 다른 단어로 착각한 것은 모른다는 증거가 아니라
  // 아직 자동화가 덜 됐다는 증거라, 복습 일정을 흔들 이유가 없다.
  // 오답률과 느린 단어에는 그대로 반영되므로 무엇이 문제인지는 남는다.
  function grade(day, word, readingOk, meaningOk, mode, noSchedule) {
    var k = keyOf(day, word);
    var r = progress[k] || { level: 0, due: 0, seen: 0, rO: 0, rX: 0, mO: 0, mX: 0, last: 0 };
    // 레벨을 손대기 전에 장기기억이었는지, 복습일이 됐었는지 기억해 둔다.
    var wasLong = isLong(r);
    var onTime = gradeDue(r);

    if (readingOk) r.rO++; else r.rX++;
    if (meaningOk) r.mO++; else r.mX++;

    // 맞힌 것은 복습일이 됐을 때만 레벨을 올린다. 미리 풀어 올리면 간격 반복이 무너진다.
    // 틀린 것은 복습일 전이라도 내린다. 지금 모른다는 것은 그 자체로 증거다.
    // (한자별 학습처럼 복습일과 상관없이 모아 푸는 판에서 틀려도 그대로여서 이상했다)
    var practice = noSchedule || (!onTime && readingOk && meaningOk);
    if (practice) {
      // 연습이다. 기록만 남기고 레벨도 복습일도 그대로 둔다.
    } else if (readingOk && meaningOk) {
      r.miss = 0;
      r.level = Math.min(MAX_LEVEL, r.level + 1);
      r.due = nextAt(INTERVALS[r.level]);
    } else {
      // 하나라도 X 면 같은 날 다시 낸다 (1시간 → 4시간 → 다음날).
      if (readingOk || meaningOk) {
        // 하나만 모르면 장기기억으로 인정하지 않는다.
        // 이미 장기기억이던 단어도 단기기억으로 끌어내린다.
        r.level = Math.min(r.level, LONG_LEVEL - 1);
      } else {
        // 둘 다 모르면 레벨을 두 단계 떨어뜨린다.
        // 장기기억(4·5)이던 단어는 단기기억(2·3)으로 재분류되고,
        // 원래 낮았던 단어만 '아예 모르는 단어'(0)로 내려간다.
        r.level = Math.max(0, r.level - 2);
      }
      r.miss = Math.min((r.miss || 0) + 1, RETRY_HOURS.length);
      r.due = retryAt(r.miss);
    }

    // 일정을 안 건드리는 판에서는 '장기기억에서 떨어졌다'도 세지 않는다.
    // 실제로 떨어지지 않았는데 흔들리는 단어로 잡히면 안 된다.
    logAttempt(r, wasLong && !practice, readingOk && meaningOk,
               readingOk || meaningOk, onTime, mode || 'jp2ko');
    r.seen++;
    r.last = Date.now();
    progress[k] = r;
    write(PROG_KEY, progress);
    return r;
  }

  /* ---------- 조회 ---------- */

  function allDays() {
    return Object.keys(days).map(Number).sort(function (a, b) { return a - b; })
      .map(function (d) { return days[d]; });
  }

  function getDay(n) { return days[n] || null; }

  function allWords() {
    var out = [];
    allDays().forEach(function (d) {
      d.words.forEach(function (w) { out.push({ day: d.day, title: d.title, w: w }); });
    });
    return out;
  }

  function summarize(words, dayNo) {
    var s = { total: words.length, unknown: 0, short: 0, long: 0, 'new': 0 };
    words.forEach(function (w) { s[stageFor(dayNo, w)]++; });
    return s;
  }

  function summarizeAll() {
    var s = { total: 0, unknown: 0, short: 0, long: 0, 'new': 0 };
    allWords().forEach(function (e) {
      s.total++;
      s[stageFor(e.day, e.w)]++;
    });
    return s;
  }

  // 이미 확실히 아는 단어를 곧바로 장기기억으로 보낸다.
  // 복습으로 증명된 것과 구분할 수 있게 known 표시를 남겨 둔다.
  function markKnown(day, word) {
    var k = keyOf(day, word);
    var r = progress[k] || { level: 0, due: 0, seen: 0, rO: 0, rX: 0, mO: 0, mX: 0, last: 0 };
    r.level = MAX_LEVEL;
    r.miss = 0;
    r.due = nextAt(INTERVALS[MAX_LEVEL]);
    r.seen = (r.seen || 0) + 1;
    r.known = 1;
    r.last = Date.now();
    pushLog(r, 9, true, 'jp2ko');   // 9 = 아는 단어로 넘김
    progress[k] = r;
    write(PROG_KEY, progress);
    return r;
  }

  function dueList() {
    return allWords().filter(function (e) { return recOf(e.day, e.w).seen && isDue(e.day, e.w); });
  }

  function weakList() {
    return allWords().filter(function (e) {
      var st = stageFor(e.day, e.w);
      return st === 'unknown' || st === 'new';
    });
  }

  // 흔들리는 단어. 많이 흔들린 것부터 앞에 온다.
  // 장기기억에 있어 복습 대상이 아닌 단어도 여기에는 들어온다. 그게 요점이다.
  function shakyList() {
    return allWords().filter(function (e) { return isShaky(recOf(e.day, e.w)); })
      .sort(function (a, b) {
        return shakyScore(recOf(b.day, b.w)) - shakyScore(recOf(a.day, a.w));
      });
  }

  function search(q) {
    q = q.trim().toLowerCase();
    if (!q) return [];
    return allWords().filter(function (e) {
      return e.w.word.toLowerCase().indexOf(q) > -1
          || e.w.reading.toLowerCase().indexOf(q) > -1
          || e.w.meaning.toLowerCase().indexOf(q) > -1;
    });
  }

  /* ---------- 공부 시간 ---------- */

  // 기기마다 한 번 만들어 두고 계속 쓴다. 기기를 알아보는 용도일 뿐
  // 개인 정보는 담지 않는다.
  function ensureDeviceId() {
    var id = null;
    try { id = localStorage.getItem(DEV_KEY); } catch (e) {}
    if (!id) {
      id = 'd' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
      try { localStorage.setItem(DEV_KEY, id); } catch (e) {}
    }
    return id;
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function dateKey(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  // 공부 시간은 날짜별로 '기기마다 따로' 쌓는다.
  //   timeLog = { "2026-08-27": { "d3f9a1c2": 1200, "d7b0e4aa": 1800 } }
  // 이렇게 두면 기기를 합칠 때 기기별로 큰 값을 취하면 되므로,
  // 같은 날 PC와 폰에서 공부한 시간이 제대로 더해지면서도
  // 같은 백업을 여러 번 넣어도 시간이 부풀지 않는다.

  function sumRec(rec) {
    if (!rec) return 0;
    if (typeof rec === 'number') return rec;   // 기기별로 나누기 전의 옛 기록
    var s = 0;
    Object.keys(rec).forEach(function (k) { s += rec[k] || 0; });
    return s;
  }

  function addTime(sec) {
    if (!(sec > 0)) return;
    var k = dateKey(new Date());
    var rec = timeLog[k];
    if (typeof rec === 'number') rec = wrapLegacy(rec);
    if (!rec) rec = {};
    rec[deviceId] = (rec[deviceId] || 0) + sec;
    timeLog[k] = rec;
    write(TIME_KEY, timeLog);
  }

  function wrapLegacy(n) {
    var o = {};
    o[deviceId] = n;
    return o;
  }

  function timeOn(d) { return sumRec(timeLog[dateKey(d)]); }

  function timeToday() { return timeOn(new Date()); }

  function timeTotal() {
    var sum = 0;
    Object.keys(timeLog).forEach(function (k) { sum += sumRec(timeLog[k]); });
    return sum;
  }

  // 오늘까지 최근 n일을 오래된 순으로 돌려준다.
  function recentDays(n) {
    var out = [], now = new Date();
    for (var i = n - 1; i >= 0; i--) {
      var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      out.push({ date: d, key: dateKey(d), sec: sumRec(timeLog[dateKey(d)]) });
    }
    return out;
  }

  // 공부한 날이 며칠인지 (하루라도 기록이 있으면 1일)
  function studiedDayCount() {
    return Object.keys(timeLog).filter(function (k) { return sumRec(timeLog[k]) > 0; }).length;
  }

  /* ---------- 진행 중인 학습 저장 ---------- */
  // 단어 전체를 저장하지 않고 (day, no, word) 참조만 남긴다.
  // 나중에 단어 파일을 다시 올려도 어긋나지 않는다.

  // 저장할 때마다 시각을 찍는다. 기기 둘이 각자 풀던 것이 있을 때
  // 어느 쪽이 최신인지 이 값으로만 가린다.
  //
  // 다 풀고 지울 때도 그냥 지우지 않고 '지웠다'는 표시를 남긴다.
  // 그래야 그 사실도 동기화로 건너가서, 다른 기기가 이미 끝난 학습을
  // 이어하기로 다시 띄우지 않는다.
  function saveSession(s) { s.savedAt = Date.now(); return write(SESS_KEY, s); }

  function loadSession() {
    var s = read(SESS_KEY, null);
    return (s && !s.cleared && s.queue) ? s : null;
  }

  // 이미 지운 표시가 있으면 시각을 다시 찍지 않는다.
  // 홈을 그릴 때마다 불리는 자리라, 새로 찍으면 그 표시가 영원히 최신이 되어
  // 다른 기기에서 올린 세션을 계속 밀어낸다.
  function clearSession() {
    var cur = read(SESS_KEY, null);
    if (cur && cur.cleared) return;
    write(SESS_KEY, { cleared: 1, savedAt: Date.now() });
  }

  // 끝났거나 끊긴 학습도 '무엇을 하고 있었는지' 는 남긴다.
  // 이어하기가 해제돼도 같은 묶음을 한 번에 다시 열 수 있어야 한다.

  // 문법도 따로 이어하기를 둔다. 단어를 풀다 문법으로 넘어가도 둘 다 남아야 한다.
  function saveGSession(s) { s.savedAt = Date.now(); write(GSESS_KEY, s); }
  function loadGSession() {
    var s = read(GSESS_KEY, null);
    return (s && !s.cleared && s.queue) ? s : null;
  }
  function clearGSession() {
    var cur = read(GSESS_KEY, null);
    if (cur && cur.cleared) return;
    write(GSESS_KEY, { cleared: 1, savedAt: Date.now() });
  }

  // 저장해 둔 참조로 실제 단어를 되찾는다. 못 찾으면 null.
  function findWord(dayNo, no, wordText) {
    var d = days[dayNo];
    if (!d) return null;
    var hit = null;
    d.words.forEach(function (w) {
      if (hit) return;
      if (no != null && w.no === no) hit = w;
      else if (no == null && w.word === wordText) hit = w;
    });
    if (!hit && wordText) {
      d.words.forEach(function (w) { if (!hit && w.word === wordText) hit = w; });
    }
    return hit;
  }

  /* ---------- 백업 · 기기 간 합치기 ---------- */

  function exportAll() {
    return {
      jvocab: 1,                       // 이 파일이 백업임을 알아보는 표시
      device: deviceId,                // 어느 기기에서 나온 백업인지
      exportedAt: new Date().toISOString(),
      vocab: days,
      grammar: gram,
      progress: progress,
      time: timeLog,
      // 풀다 만 학습도 같이 보낸다. 폰에서 풀던 것을 PC 에서 이어받을 수 있어야 한다.
      // 단어 전체가 아니라 (Day, 번호) 참조만 들어 있어서 기기가 달라도 그대로 맞는다.
      session: read(SESS_KEY, null),
      gsession: read(GSESS_KEY, null),
      // 시험 기록. 기기마다 따로 쌓이므로 받는 쪽에서 id 로 모은다.
      exams: read(EXAM_KEY, []),
      // 두 책에 같이 실린 단어 표. 받는 기기가 옛 N3 단어를 이 표로 걸러낸다.
      moved: moved,
      unmoved: unmoved,
      affixes: affixes,
      marks: marks,
      stories: stories,
      kanjiSeen: kseen,
      // 수업 시험 대비 자료와 푼 기록. 폰은 이것으로만 자료를 받는다.
      examData: examData,
      examProg: examProg
    };
  }

  // 다른 사람에게 줄 자료 파일. 단어·문법·글만 담고 학습 기록은 담지 않는다.
  // 받는 쪽에서 백업으로 알아보게 progress 는 빈 채로 넣어 둔다(합쳐도 진도가 생기지 않는다).
  function exportData() {
    return {
      jvocab: 1,
      dataOnly: 1,
      exportedAt: new Date().toISOString(),
      vocab: days,
      grammar: gram,
      stories: stories,
      moved: moved,
      unmoved: unmoved,
      affixes: affixes,
      progress: {}
    };
  }

  function isBackup(obj) {
    return !!(obj && obj.jvocab && obj.progress !== undefined);
  }

  // 다른 기기의 백업을 현재 기기 기록과 합친다.
  //  - 단어/문법: 같은 Day·단원은 내용이 더 많은 쪽을 남긴다
  //  - 진도: 단어마다 '마지막으로 학습한 시각'이 더 나중인 쪽을 채택
  //  - 시간: 날짜별로 더 큰 값을 채택 (같은 파일을 두 번 넣어도 부풀지 않도록)
  //
  // 내용을 줄이는 쪽으로 덮지 않는 것이 중요하다. 동기화는 '받아서 합치고 다시 올리기'라
  // 낡은 백업이 새 자료를 덮으면 그 결과가 그대로 클라우드에 올라가 영영 사라진다.
  // 실제로 문법 단원이 늘어난 뒤에도 옛 백업에 눌려 일부만 보이던 문제가 있었다.
  function importBackup(obj) {
    var stat = { days: 0, words: 0, mine: 0, theirs: 0, dates: 0 };

    // 표를 먼저 합친다. 받은 단어를 넣기 전에 걸러야 옮겨진 N3 단어가 끼어들지 않는다.
    // 이 기기가 표를 처음 받았으면 이미 가진 단어에서도 뺀다.
    // 되돌린 표를 먼저 받는다. 그래야 옮김 표에서 그 줄이 빠진 채로 받은 단어를 넣는다.
    if (mergeUnmoved(obj.unmoved)) applyUnmoved();
    if (mergeMoved(obj.moved) && dropMovedAll()) write(VOCAB_KEY, days);

    if (obj.vocab) {
      Object.keys(obj.vocab).forEach(function (k) {
        var d = normalizeDay(obj.vocab[k]);
        if (!d) return;
        dropMoved(d);
        if (!d.words.length) return;
        var cur = days[d.day];
        if (cur && cur.words.length > d.words.length) return;
        // 읽기·뜻을 고친 단어장(v 가 큼)이 고치기 전 백업에 되돌려지지 않게 한다.
        if (cur && (cur.v || 0) > d.v) return;
        days[d.day] = d; stat.days++;
      });
      write(VOCAB_KEY, days);
    }

    if (obj.grammar) {
      Object.keys(obj.grammar).forEach(function (k) {
        var g = normalizeGram(obj.grammar[k]);
        if (!g) return;
        var cur = gram[gramFileKey(g)];
        if (cur && cur.items.length > g.items.length) return;
        gram[gramFileKey(g)] = g; stat.gram = (stat.gram || 0) + 1;
      });
      write(GRAM_KEY, gram);
    }

    if (obj.progress) {
      Object.keys(obj.progress).forEach(function (k) {
        var incoming = obj.progress[k];
        var current = progress[k];
        if (!incoming) return;
        stat.words++;
        if (!current) { progress[k] = incoming; stat.theirs++; return; }
        if ((incoming.last || 0) > (current.last || 0)) {
          progress[k] = incoming; stat.theirs++;
        } else {
          stat.mine++;
        }
      });
      write(PROG_KEY, progress);
    }

    if (obj.time) {
      Object.keys(obj.time).forEach(function (k) {
        var inc = obj.time[k];
        var cur = timeLog[k];
        // 아주 예전 백업은 숫자로 들어온다. 어느 기기 것인지 알 수 있게 표시해 둔다.
        if (typeof inc === 'number') {
          var legacyKey = 'legacy:' + (obj.device || 'unknown');
          var tmp = {}; tmp[legacyKey] = inc; inc = tmp;
        }
        if (typeof cur === 'number') cur = wrapLegacy(cur);
        if (!cur) cur = {};
        if (!inc) return;

        var changed = false;
        // 기기별로 더 큰 값을 남긴다. 같은 백업을 다시 넣어도 그대로다.
        Object.keys(inc).forEach(function (dev) {
          if ((inc[dev] || 0) > (cur[dev] || 0)) { cur[dev] = inc[dev]; changed = true; }
        });
        timeLog[k] = cur;
        if (changed) stat.dates++;
      });
      write(TIME_KEY, timeLog);
    }
    // 옛 기기가 보낸 N3 쪽 기록이 섞여 들어왔으면 N2 쪽으로 옮긴다.
    stat.moved = moveProgress();
    stat.marks = mergeMarks(obj.marks);
    moveMarks();
    applyUnmoved();
    stat.time = timeTotal();

    // 풀다 만 학습은 합칠 수가 없다. 둘 중 나중에 저장된 쪽을 쓴다.
    // '지웠다'는 표시도 같은 규칙을 타므로, 한 기기에서 다 푼 학습이
    // 다른 기기에서 이어하기로 되살아나지 않는다.
    // 단어와 문법을 따로 센다. 한 변수에 같이 쓰면 뒤에 부른 쪽이 앞을 덮어
    // 단어 세션이 잘 들어와도 '없음'으로 보인다.
    var vocabTook = mergeSession(SESS_KEY, obj.session);
    lastSessionNote = lastMergeNote;
    var gramTook = mergeSession(GSESS_KEY, obj.gsession);
    lastGSessionNote = lastMergeNote;
    stat.resumed = (vocabTook ? 1 : 0) + (gramTook ? 1 : 0);
    stat.exams = mergeExams(obj.exams);
    var incAffix = normalizeAffixes(obj.affixes);
    if (affixCount(incAffix) > affixCount(affixes)) {
      affixes = incAffix;
      write(AFFIX_KEY, affixes);
    }
    stat.stories = mergeStories(obj.stories);
    stat.kanjiSeen = mergeKanjiSeen(obj.kanjiSeen);
    stat.examData = mergeExamData(obj.examData);
    stat.examProg = mergeExamProg(obj.examProg);

    return stat;
  }

  // 왜 적용됐는지/왜 아닌지를 남긴다. 안 넘어올 때 어디를 봐야 하는지 알 수 있어야 한다.
  var lastSessionNote = '', lastGSessionNote = '', lastMergeNote = '';
  // 받기는 '클라우드에 있는 것을 이 기기로 가져오기'다. 이어하기도 그 규칙을 그대로 따른다.
  //
  // 예전에는 저장 시각을 견줘서 이 기기 것이 더 나중이면 물리쳤다.
  // 자동 동기화가 있던 시절에는 그것이 방패였지만, 지금은 사람이 누를 때만 오간다.
  // 그 규칙이 남아 있으니 폰에서 올린 학습을 PC 로 가져올 수가 없었다.
  // PC 에 풀다 만 학습이 있으면 그것이 이기고, 넘어왔나 보려고 이어하기를
  // 한 번 눌러 한 문제만 풀어도 PC 쪽 시각이 다시 찍혀 더 굳어졌다.
  // 눌러 볼수록 멀어지는 구조였다.
  //
  // 이제 받기를 누르면 클라우드 것을 그대로 가져온다. 무엇을 가져왔는지는 적어 둔다.
  function mergeSession(key, incoming) {
    if (!incoming) { lastMergeNote = '올라온 것에 학습 자리가 없음'; return false; }

    var cur = read(key, null);
    // 같은 것을 또 받는 것은 바꾼 것이 아니다. 괜히 바뀐 척하지 않는다.
    if (cur && incoming.savedAt && cur.savedAt === incoming.savedAt) {
      lastMergeNote = '이미 같은 이어하기를 갖고 있음';
      return false;
    }

    var had = cur && !cur.cleared && cur.queue;
    var len = incoming.queue ? incoming.queue.length : 0;
    write(key, incoming);
    lastMergeNote = incoming.cleared
      ? (had ? '저쪽에서 다 풀어서 이어하기를 비움' : '저쪽은 다 푼 상태')
      : '이어하기를 받음 · ' + (incoming.label || '학습') + ' ' +
        Math.min((incoming.index || 0) + 1, len) + '/' + len +
        (had ? ' (이 기기에서 풀던 것은 밀려남)' : '');
    return true;
  }

  function sessionNote() { return lastSessionNote; }

  /* ---------- 시험 기록 ---------- */
  // 한 판을 끝낼 때마다 그 판에서 무엇을 틀렸는지 남긴다. 진도는 건드리지 않는다.
  // 폰과 PC 에서 따로 쌓이므로 합칠 때는 id 로 모으기만 하고, 지우는 쪽으로는 합치지 않는다.
  var EXAM_MAX = 500;

  // Firebase 는 배열을 객체로 돌려줄 때가 있다. 어느 쪽이 와도 배열로 편다.
  function examArr(v) {
    var a = Array.isArray(v) ? v
      : (v && typeof v === 'object' ? Object.keys(v).map(function (k) { return v[k]; }) : []);
    return a.filter(function (r) { return r && r.at && r.id; });
  }

  // 오래된 것부터 시각 순서로.
  function examList() {
    return examArr(read(EXAM_KEY, [])).sort(function (x, y) { return x.at - y.at; });
  }

  function saveExams(a) {
    a.sort(function (x, y) { return x.at - y.at; });
    if (a.length > EXAM_MAX) a = a.slice(-EXAM_MAX);
    write(EXAM_KEY, a);
  }

  function addExam(rec) {
    rec.id = rec.at + ':' + deviceId;
    var a = examList();
    a.push(rec);
    saveExams(a);
  }

  function mergeExams(inc) {
    var add = examArr(inc);
    if (!add.length) return 0;
    var a = examList(), have = {}, n = 0;
    a.forEach(function (r) { have[r.id] = 1; });
    add.forEach(function (r) {
      if (have[r.id]) return;
      have[r.id] = 1; a.push(r); n++;
    });
    if (n) saveExams(a);
    return n;
  }


  function resetProgress() {
    progress = {};
    write(PROG_KEY, progress);
  }

  /* ---------- 초기화 ---------- */

  function init() {
    // 쓰지 않게 된 옛 백업은 켤 때 비운다. 자리를 많이 먹는다(28만 자).
    DEAD_KEYS.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
    days = read(VOCAB_KEY, {});
    // v116 에 DAY 100~107 로 잠깐 넣었던 듣기 수업 단어는 시험 대비의 과별 단어장으로 옮겼다.
    var droppedLc = false;
    Object.keys(days).forEach(function (k) { if (isLcDay(days[k])) { delete days[k]; droppedLc = true; } });
    if (droppedLc) write(VOCAB_KEY, days);
    moved = read(MOVED_KEY, {});
    movedBack = null;
    loadUnmoved();
    marks = read(MARK_KEY, {});
    kseen = read(KSEEN_KEY, {});
    if (global.VOCAB_MOVED) mergeMoved(global.VOCAB_MOVED);
    gram = read(GRAM_KEY, {});
    if (window.DEFAULT_GRAMMAR) mergeDefaultGram(window.DEFAULT_GRAMMAR);
    progress = read(PROG_KEY, {});
    timeLog = read(TIME_KEY, {});
    deviceId = ensureDeviceId();

    // 예전에는 다음 복습일을 날짜 번호로 저장했다. 시간 단위 복습을 넣으면서
    // 밀리초 시각으로 바꿨으므로, 옛 기록을 한 번 변환해 둔다.
    // (변환하지 않으면 1970년으로 읽혀 전부 복습 대상이 된다)
    var conv = false;
    Object.keys(progress).forEach(function (k) {
      var r = progress[k];
      if (!r || !r.due) return;
      if (r.due < 1e9) { r.due = r.due * DAY_MS; conv = true; return; }

      // 잠깐 '정확히 24시간 뒤'로 잡히던 때가 있었다. 그러면 밤에 공부한 단어가
      // 다음 날 밤에야 떠서 아침에 복습할 게 없어 보인다.
      // 하루 이상 남은 복습은 그 날 0시로 당겨 준다.
      var d = new Date(r.due);
      if (r.due - Date.now() > 12 * HOUR_MS && (d.getHours() || d.getMinutes())) {
        d.setHours(0, 0, 0, 0);
        r.due = d.getTime();
        conv = true;
      }
    });
    if (conv) write(PROG_KEY, progress);

    // v44 에서 장기기억을 전부 단기기억으로 내리는 마이그레이션을 넣었다가 되물렸다.
    // 레벨을 함부로 깎을 일이 아니었다. 여기서는 그때 깎인 것을 되살리기만 한다.
    //
    // 어느 것이 깎였는지는 복습일로 가린다. 정상적인 레벨 3 단어의 복습일은
    // nextAt() 이 만든 '그 날 0시 + N일' 이라 자정에 딱 맞는다. 그때 깎인 것은
    // due 에 그 순간의 시각을 그대로 넣어서 자정에 맞지 않는다.
    // 틀려서 다시 만나기로 한 것(retryAt)도 자정에 안 맞지만 그건 miss 가 붙어 있다.
    var FIX_KEY = 'jvocab.fix.duegate.v1';   // v44 가 남긴 표시
    var UNDO_KEY = 'jvocab.fix.undo.v1';
    var fixed = 0;
    try {
      if (localStorage.getItem(FIX_KEY) && !localStorage.getItem(UNDO_KEY)) {
        Object.keys(progress).forEach(function (k) {
          var r = progress[k];
          if (!r || !r.seen || r.level !== LONG_LEVEL - 1 || r.miss) return;
          if (isOldDue(r)) return;   // 아래 참고. 옛 형식은 대상이 아니다
          var d = new Date(dueMs(r));
          if (d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0) return;
          r.level = LONG_LEVEL;   // 장기기억으로 되돌린다
          fixed++;
        });
        if (fixed) write(PROG_KEY, progress);
        localStorage.setItem(UNDO_KEY, String(fixed));
      }
    } catch (e) {}
    lastFixCount = fixed;

    // v45 의 되살리기가 한 부류를 잘못 올렸다.
    // 옛 기록의 복습일은 날짜 번호였고 변환하면 UTC 자정, 즉 한국 시간 오전 9시가 된다.
    // '자정이 아니면 v44 가 깎은 것' 이라는 판별에 이것들이 같이 걸려 장기기억으로 올라갔다.
    // 옛 형식은 DAY_MS 로 딱 나누어떨어지므로 정확히 골라낼 수 있다.
    // 그때 앱을 쓴 기간으로는 레벨 4 에 닿는 것 자체가 불가능했으므로, 이 표시가 붙은
    // 장기기억은 전부 v45 가 올린 것이다. 원래 자리인 단기기억 맨 위로 돌려놓는다.
    // 어떤 단어가 걸렸는지 확인할 수 있게 키를 남겨 둔다.
    var UNDO2_KEY = 'jvocab.fix.undo2.v1';
    var undone = 0;
    try {
      if (!localStorage.getItem(UNDO2_KEY)) {
        Object.keys(progress).forEach(function (k) {
          var r = progress[k];
          if (r && r.seen && r.level === LONG_LEVEL && isOldDue(r)) {
            r.level = LONG_LEVEL - 1;
            undoneKeys.push(k);
            undone++;
          }
        });
        if (undone) write(PROG_KEY, progress);
        localStorage.setItem(UNDO2_KEY, JSON.stringify({ n: undone, keys: undoneKeys }));
      } else {
        var saved = read(UNDO2_KEY, null);
        if (saved && saved.keys) { undoneKeys = saved.keys; undone = saved.n || undoneKeys.length; }
      }
    } catch (e) {}
    lastUndoCount = undone;

    // 요청에 따른 단어 진도 초기화. 한 번만 돈다.
    // 지우기 전 기록을 통째로 남겨 두고, 동기화 패널에서 되돌릴 수 있게 한다.
    //
    // 그냥 지우면 안 된다. 다른 기기의 옛 기록이 동기화로 다시 들어와 되살아난다.
    // 합칠 때 '마지막으로 학습한 시각'이 나중인 쪽을 채택하므로,
    // 0 으로 만든 기록에 지금 시각을 찍어 그 쪽이 이기게 한다.
    // 공부 시간(TIME_KEY)과 문법 진도('g:')는 건드리지 않는다.
    // 없앴다. 표시를 기기마다 따로 저장한 것이 잘못이었다.
    //
    // PC 가 먼저 초기화하고 며칠 공부한 뒤에 폰이 이 버전을 처음 받으면,
    // 폰에는 표시가 없으니 초기화가 한 번 더 돈다. 그 초기화는 동기화에서
    // 이기도록 지금 시각을 찍게 되어 있어서, 며칠치 공부가 통째로 지워진다.
    // 한 번만 도는 초기화는 기기가 여럿이면 '한 번'이 아니다.
    //
    // 초기화는 이미 제 역할을 했으므로 코드에서 뺀다. 다시 필요하면
    // 동기화 패널에서 사람이 직접 누르는 방식으로 만든다.
    var BACKUP_KEY = 'jvocab.backup.prereset.v1';

    // 기기별로 나누기 전의 옛 기록(날짜 -> 숫자)을 지금 형태로 바꿔 둔다.
    // 여기서 미리 바꿔 두지 않으면 백업을 내보낼 때 숫자로 나가고,
    // 그 백업을 되넣을 때 같은 시간이 두 번 더해진다.
    var migrated = false;
    Object.keys(timeLog).forEach(function (k) {
      if (typeof timeLog[k] === 'number') {
        timeLog[k] = wrapLegacy(timeLog[k]);
        migrated = true;
      }
    });
    if (migrated) write(TIME_KEY, timeLog);
    var vocabChanged = false;
    if (global.DEFAULT_VOCAB) {
      // 내장 단어장은 저장된 것이 없거나, 저장본보다 새 단어장(v 가 큼)일 때 넣는다.
      // 원본에서 읽기·뜻을 고치면 이렇게 PC 저장본이 바뀌고, 올리기로 폰까지 간다.
      // 단어 수가 줄어드는 쪽으로는 바꾸지 않는다(손으로 더 넣은 단어를 지우지 않게).
      global.DEFAULT_VOCAB.forEach(function (d) {
        var cur = days[d.day];
        if (cur && (cur.v || 0) >= (Number(d.v) || 0)) return;
        var n = normalizeDay(d);
        if (!n) return;
        dropMoved(n);
        if (!n.words.length || (cur && cur.words.length > n.words.length)) return;
        days[n.day] = n; vocabChanged = true;
      });
    }
    // 두 책에 같이 실린 단어는 N3 쪽을 빼고, 그 단어의 학습 기록은 N2 쪽으로 옮긴다.
    // 켤 때마다 확인하지만 한 번 옮기고 나면 할 일이 없어 아무것도 쓰지 않는다.
    if (dropMovedAll()) vocabChanged = true;
    // 바뀐 것이 있을 때만 쓴다. 매번 쓰면 켤 때마다 안 올린 기록이 생긴 것처럼 보인다.
    if (vocabChanged) write(VOCAB_KEY, days);
    moveProgress();
    moveMarks();
    applyUnmoved();

    affixes = normalizeAffixes(read(AFFIX_KEY, null));
    if (affixCount(global.DEFAULT_AFFIXES) > affixCount(affixes)) {
      affixes = normalizeAffixes(global.DEFAULT_AFFIXES);
      write(AFFIX_KEY, affixes);
    }

    stories = {};
    // 내장본(data/stories.js)을 먼저 읽는다. 그래야 저장본에서 같은 글을 걸러 낼 수 있다.
    // 이 글들은 저장소에 복사하지 않는다. 파일에 이미 있으니 두 벌 둘 이유가 없다.
    if (global.DEFAULT_STORIES) mergeStories(global.DEFAULT_STORIES, true);
    mergeStories(read(STORY_KEY, {}));
    persistStories();      // 저장소에 남아 있던 중복을 덜어낸다(PC 에서 260만 자)

    // 시험 대비 자료: 내장본(PC)과 저장본(폰, 또는 받은 새 판) 중 판이 큰 쪽.
    examData = null; examBuiltinV = 0;
    if (global.DEFAULT_EXAM && global.DEFAULT_EXAM.questions) {
      examData = global.DEFAULT_EXAM;
      examBuiltinV = Number(examData.v) || 0;
    }
    var exStored = read(EXAMD_KEY, null);
    if (exStored && exStored.questions && (!examData || (Number(exStored.v) || 0) > (Number(examData.v) || 0)))
      examData = exStored;                 // 켤 때마다 다시 쓰지 않는다(읽기만)
    if (examBuiltinV) persistExamData();   // PC: 내장본과 같은 판이 저장소에 남아 있으면 비운다
    examProg = read(EXAMP_KEY, {}) || {};
  }

  global.Store = {
    init: init,
    importText: importText,
    allDays: allDays,
    getDay: getDay,
    allWords: allWords,
    search: search,
    grade: grade,
    recOf: recOf,
    stageFor: stageFor,
    stageOf: stageOf,
    isDue: isDue,
    summarize: summarize,
    summarizeAll: summarizeAll,
    dueList: dueList,
    weakList: weakList,
    lastChange: lastChange,
    sessionNote: sessionNote,
    lastFix: function () { return lastFixCount; },
    lastUndo: function () { return lastUndoCount; },
    undoneWords: undoneWords,
    shakyList: shakyList,
    slowList: slowList,
    clearSlowKey: clearSlowKey,
    clearAllSlow: clearAllSlow,
    keyOf: keyOf,
    fromDay: fromDay,
    learnedList: learnedList,
    markSlow: markSlow,
    shakyScore: shakyScore,
    failRate: failRate,
    logEntries: logEntries,
    resetProgress: resetProgress,
    markKnown: markKnown,
    dueMs: dueMs,
    gapPreview: gapPreview,

    // 문법
    loadGram: loadGram,
    gramSections: gramSections,
    gramLevels: gramLevels,
    allGram: allGram,
    gKeyOf: gKeyOf,
    examList: examList,
    locate: locate,
    getAffixes: getAffixes,
    storyList: storyList,
    examData: function () { return examData; },
    examProg: function () { return examProg; },
    examGrade: examGrade,
    examResetProg: examResetProg,
    storySets: storySets,
    getStory: getStory,
    loadStoriesIdb: loadStoriesIdb,
    // 옮겨 둔 1~3편을 이번에 못 읽었다. 이대로 올리면 클라우드의 글이 지워진다.
    storiesMissing: function () {
      try { return idbState !== 'ok' && !!localStorage.getItem(IDB_MARK); } catch (e) { return false; }
    },
    isMarked: isMarked,
    isMarkedKey: isMarkedKey,
    toggleMarkKey: toggleMarkKey,
    markedList: markedList,

    deviceId: function () { return deviceId; },
    markKanjiSeen: markKanjiSeen,
    isKanjiSeen: isKanjiSeen,
    kanjiSeenCount: kanjiSeenCount,
    addExam: addExam,
    gRecOf: gRecOf,
    gStageFor: gStageFor,
    gIsDue: gIsDue,
    gGrade: gGrade,
    gShakyList: gShakyList,
    gDueList: gDueList,
    gWeakList: gWeakList,
    gMarkKnown: gMarkKnown,
    findGram: findGram,
    gSearch: gSearch,
    saveGSession: saveGSession,
    loadGSession: loadGSession,
    clearGSession: clearGSession,
    gSummarize: gSummarize,
    gSummarizeAll: gSummarizeAll,
    gChoices: gChoices,
    shuffleArr: shuffleArr,

    exportAll: exportAll,
    exportData: exportData,
    isBackup: isBackup,
    importBackup: importBackup,
    saveSession: saveSession,
    loadSession: loadSession,
    clearSession: clearSession,
    storageInfo: storageInfo,
    findWord: findWord,
    addTime: addTime,
    timeOn: timeOn,
    timeToday: timeToday,
    timeTotal: timeTotal,
    recentDays: recentDays,
    studiedDayCount: studiedDayCount,
    STAGE_LABEL: STAGE_LABEL,
    INTERVALS: INTERVALS,
    MAX_LEVEL: MAX_LEVEL
  };
})(window);
