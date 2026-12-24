// 順打注音 — 選字引擎與組字狀態機
// 不依賴網頁，Node 也能直接載入測試；之後搬到 Windows 時這層邏輯可以照搬。
(function (root) {
  'use strict';

  const INITIALS = 'ㄅㄆㄇㄈㄉㄊㄋㄌㄍㄎㄏㄐㄑㄒㄓㄔㄕㄖㄗㄘㄙ';
  const MEDIALS = 'ㄧㄨㄩ';
  const FINALS = 'ㄚㄛㄜㄝㄞㄟㄠㄡㄢㄣㄤㄥㄦ';
  const TONES = 'ˊˇˋ˙';
  const MAX_PHRASE = 9;

  // 標準（大千）注音鍵盤，用實體按鍵位置對應，不受系統鍵盤配置影響
  const KEYMAP = {
    Digit1: 'ㄅ', KeyQ: 'ㄆ', KeyA: 'ㄇ', KeyZ: 'ㄈ',
    Digit2: 'ㄉ', KeyW: 'ㄊ', KeyS: 'ㄋ', KeyX: 'ㄌ',
    Digit3: 'ˇ', KeyE: 'ㄍ', KeyD: 'ㄎ', KeyC: 'ㄏ',
    Digit4: 'ˋ', KeyR: 'ㄐ', KeyF: 'ㄑ', KeyV: 'ㄒ',
    Digit5: 'ㄓ', KeyT: 'ㄔ', KeyG: 'ㄕ', KeyB: 'ㄖ',
    Digit6: 'ˊ', KeyY: 'ㄗ', KeyH: 'ㄘ', KeyN: 'ㄙ',
    Digit7: '˙', KeyU: 'ㄧ', KeyJ: 'ㄨ', KeyM: 'ㄩ',
    Digit8: 'ㄚ', KeyI: 'ㄛ', KeyK: 'ㄜ', Comma: 'ㄝ',
    Digit9: 'ㄞ', KeyO: 'ㄟ', KeyL: 'ㄠ', Period: 'ㄡ',
    Digit0: 'ㄢ', KeyP: 'ㄣ', Semicolon: 'ㄤ', Slash: 'ㄥ',
    Minus: 'ㄦ',
  };

  // 中文模式下的快速標點：Shift 是半形（跟英文鍵盤一樣），Ctrl 是全形中文標點
  const PUNCT = {
    'Quote': '、', 'BracketLeft': '「', 'BracketRight': '」', 'Equal': '=', 'Backslash': '\\',
    'Shift+Comma': '<', 'Shift+Period': '>', 'Shift+Slash': '?', 'Shift+Semicolon': ':', 'Shift+Quote': '"',
    'Shift+BracketLeft': '{', 'Shift+BracketRight': '}', 'Shift+Backslash': '|', 'Shift+Backquote': '~',
    'Shift+Digit1': '!', 'Shift+Digit2': '@', 'Shift+Digit3': '#', 'Shift+Digit4': '$', 'Shift+Digit5': '%',
    'Shift+Digit6': '^', 'Shift+Digit7': '&', 'Shift+Digit8': '*', 'Shift+Digit9': '(', 'Shift+Digit0': ')',
    'Shift+Minus': '_', 'Shift+Equal': '+',
    'Ctrl+Comma': '，', 'Ctrl+Period': '。', 'Ctrl+Slash': '？', 'Ctrl+Semicolon': '：', 'Ctrl+Quote': '、',
    'Ctrl+BracketLeft': '『', 'Ctrl+BracketRight': '』', 'Ctrl+Backslash': '｜', 'Ctrl+Backquote': '～',
    'Ctrl+Digit1': '！', 'Ctrl+Digit6': '…', 'Ctrl+Digit9': '（', 'Ctrl+Digit0': '）', 'Ctrl+Minus': '——',
  };
  // 英文模式下按鍵打出的字（美式鍵盤），組字區有字時放進組字區用
  const EN_PLAIN = { Space: ' ', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`' };
  function enCharOf(k) {
    if (k.ctrl || k.alt || k.meta) return undefined;
    if (/^Key[A-Z]$/.test(k.code)) return k.shift ? k.code.slice(3) : k.code.slice(3).toLowerCase();
    if (/^Digit\d$/.test(k.code)) return k.shift ? PUNCT['Shift+' + k.code] : k.code.slice(5);
    if (/^Numpad\d$/.test(k.code)) return k.code.slice(6);
    return k.shift ? PUNCT['Shift+' + k.code] : EN_PLAIN[k.code];
  }

  // 這個按鍵組合對應到哪個標點（沒有就是 undefined）；Ctrl 和 Shift 一起按、或有 Alt/Win 都不算
  function punctOf(k) {
    if (k.alt || k.meta || (k.ctrl && k.shift)) return undefined;
    return PUNCT[(k.ctrl ? 'Ctrl+' : k.shift ? 'Shift+' : '') + k.code];
  }

  // ── 日期、數字轉換（選字窗裡的額外選項） ──
  const DAY_WORDS = { '今天': 0, '明天': 1, '後天': 2, '昨天': -1, '前天': -2 };
  const WEEK = '日一二三四五六';
  const pad2 = (n) => String(n).padStart(2, '0');
  function dateChoices(offset, now) {
    const d = new Date(now || Date.now());
    d.setDate(d.getDate() + offset);
    const y = d.getFullYear(), m = d.getMonth() + 1, day = d.getDate(), w = WEEK[d.getDay()];
    return [`${y}/${pad2(m)}/${pad2(day)}`, `${y}-${pad2(m)}-${pad2(day)}`, `民國${y - 1911}年${m}月${day}日`, `${y - 1911}/${pad2(m)}/${pad2(day)}`,
      `${m}月${day}日（${w}）`, `${m}/${day}（${w}）`];
  }
  function timeChoices(now) {
    const d = new Date(now || Date.now());
    const h = d.getHours(), mi = pad2(d.getMinutes());
    const h12 = h % 12 || 12, part = h < 6 ? '凌晨' : h < 12 ? '上午' : h < 13 ? '中午' : h < 18 ? '下午' : '晚上';
    return [`${pad2(h)}:${mi}`, `${part}${h12}:${mi}`, `${part}${h12}點${Number(mi) ? Number(mi) + '分' : ''}`];
  }
  // 阿拉伯數字 → 國字：upper＝大寫（壹貳參，報帳、支票用）
  function chineseNumber(str, upper) {
    const D = upper ? '零壹貳參肆伍陸柒捌玖' : '〇一二三四五六七八九';
    const U = upper ? ['', '拾', '佰', '仟'] : ['', '十', '百', '千'];
    const BIG = ['', '萬', '億', '兆'];
    const n = str.replace(/^0+(?=\d)/, '');
    if (n === '0') return upper ? '零' : '零';
    const groups = [];
    for (let i = n.length; i > 0; i -= 4) groups.unshift(n.slice(Math.max(0, i - 4), i));
    let out = '', zero = false;
    groups.forEach((g, gi) => {
      const big = BIG[groups.length - 1 - gi];
      let part = '';
      const digits = g.padStart(4, '0');
      zero = false; // 上一組結尾的 0 不用唸（十萬五千，不是十萬零五千）
      for (let k = 0; k < 4; k++) {
        const v = Number(digits[k]);
        if (!v) { if (part || out) zero = true; continue; }
        if (zero) { part += upper ? '零' : '零'; zero = false; }
        part += D[v] + U[3 - k];
      }
      if (part) out += part + big;
      else if (out) zero = true;
    });
    // 一十二 → 十二（小寫才省略）
    if (!upper) out = out.replace(/^一十/, '十');
    return out;
  }
  function numberChoices(str) {
    if (!/^[0-9]{1,16}$/.test(str) || (str.length > 1 && str[0] === '0')) return [];
    const out = [];
    const v = Number(str);
    if (str.length === 4 && v >= 1912 && v <= 2200) out.push(`民國${v - 1911}年`);
    out.push(chineseNumber(str, true), chineseNumber(str, false));
    if (str.length >= 4) out.push(str.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
    out.push('NT$' + str.replace(/\B(?=(\d{3})+(?!\d))/g, ','), '新台幣' + chineseNumber(str, true) + '元整');
    return [...new Set(out)].filter((x) => x !== str);
  }

  const MODIFIER_CODES = ['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock'];

  // 符號面板的分頁（每一頁就是一整頁符號，可以用滑鼠點；順序可以自己調，「常用」放自己最常打的）
  const EMOJI = (str) => str.trim().split(/\s+/);
  const SYMBOL_TABS = [
    { id: 'fav', name: '常用', items: [] },
    { id: 'recent', name: '最近使用', items: [] },
    { id: 'clip', name: '剪貼簿', clip: true, items: [] },
    { id: 'emoji', name: '表情', items: EMOJI('😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 😐 😑 😶 😏 😒 🙄 😬 😮 😯 😲 😳 🥺 😢 😭 😤 😠 😡 🤬 😱 😨 😰 😥 😓 🤯 😴 🤤 😪 😵 🤒 🤕 🤢 🤮 🤧 😷 🥳 😎 🤓 🧐 😈 👻 💀 🤡 💩') },
    { id: 'hand', name: '手勢愛心', items: EMOJI('👍 👎 👏 🙌 🙏 💪 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👋 🤚 ✋ 🖐️ 👊 ✊ 🤛 🤜 🤝 ☝️ 👆 👇 👈 👉 🫶 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💯 💢 💥 💫 💦 🔥 ✨ 🌟 ⭐ 🎉 🎊 ✅ ❌ ⚠️ ❓ ❗ ➕ ➖') },
    { id: 'daily', name: '日常', items: EMOJI('🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🐤 🦆 🦉 🐢 🐍 🐙 🐟 🐬 🍎 🍊 🍋 🍌 🍉 🍇 🍓 🍒 🍑 🥭 🍍 🥑 🍅 🥕 🌽 🍞 🧀 🍕 🍔 🍟 🌭 🍜 🍣 🍙 🍰 🍩 🍪 🍫 🍺 🍷 ☕ 🧋 🥤 ⚽ 🏀 🎮 🎵 🎤 📷 💻 📱 📌 📎 📅 📢 🔔 💡 🔑 🎁 🎂 🏠 🚗 🚌 🚇 ✈️ ☀️ 🌙 ☔ ⛄ 🌈 🌸 🌹 🌻 🌲 💰 💸') },
    { id: 'punct', name: '標點', items: '，。、；：？！…—「」『』（）《》〈〉【】〔〕‧·～＿／＼｜﹏〜※＃＆＊＠'.split('') },
    { id: 'kbd', name: '全形鍵盤', kbd: true, items: [] },
    { id: 'math', name: '數學', items: '＋－×÷＝≠≒≦≧＜＞±√∞∴∵∠⊥∩∪∫％‰°℃㏑㏒∑∏∂∆∇≈≡∝∈∉⊂⊃∧∨¬∀∃'.split('') },
    { id: 'arrow', name: '箭頭', items: '←→↑↓↖↗↘↙⇒⇔↔↕⇐⇑⇓↩↪↻↺➜➤➔➡⬅⬆⬇▶◀▲▼'.split('') },
    { id: 'sym', name: '符號', items: '★☆●○◎◆◇■□▲△▼▽※✓✗♥♡♪§¶©®™＃＆＠＊♠♣♦♤♧♢☀☁☂☃☎✉✂✈☺☹☯☮✿❀❁✚✔✘✪✦❖❤✱✲✳☑☒☐♀♂♬♫♩'.split('') },
    { id: 'unit', name: '單位', items: '㎜㎝㎞㎡㎏㏄＄￥￡€元年月日時分秒㎎㎖㎗㏕㏖㏙㎳㎲㎰㎱㎴㎵㎶㎷㎸㎹㎺㎻㎼㎽㎾㎿㏀㏁㏂㏃㏄㏅'.split('') },
    { id: 'num', name: '數字', items: '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹ㈠㈡㈢㈣㈤㈥㈦㈧㈨㈩'.split('') },
    { id: 'kao', name: '顏文字', wide: true, items: ["(＾▽＾)", "(^_^)", "(^o^)", "(≧▽≦)", "(*^▽^*)", "(｡◕‿◕｡)", "ヽ(°〇°)ﾉ", "ヾ(≧▽≦*)o", "(＾ω＾)", "(づ｡◕‿‿◕｡)づ", "(灬ºωº灬)", "(*´∀`*)", "٩(◕‿◕｡)۶", "\\(^o^)/", "＼(＾▽＾)／", "o(*￣▽￣*)ブ", "(´･ω･`)", "(；´Д｀)", "(T_T)", "(╥﹏╥)", "(つ﹏⊂)", "(ಥ_ಥ)", "(；ω；)", "(゜-゜)", "(￣▽￣)", "(￣ー￣)", "(＠_＠)", "(°ロ°)", "Σ(ﾟдﾟ)", "(ﾟДﾟ)", "(╯°□°)╯︵┻━┻", "┬─┬ノ(ಠ_ಠノ)", "(ノಠ益ಠ)ノ", "(｀へ´)", "(－_－)", "(￣～￣)", "(￣ε￣)", "(・∀・)", "(・ω・)", "┐(´д`)┌", "┐(￣ヘ￣)┌", "¯\\_(ツ)_/¯", "(☞ﾟヮﾟ)☞", "☜(ﾟヮﾟ☜)", "(-_-)ゞ", "m(_ _)m", "orz", "Orz", "(｡•́︿•̀｡)", "(≖ᴗ≖)✧", "(◔◡◔)", "ʕ•ᴥ•ʔ", "(=^･ω･^=)", "(^・ω・^)", "ฅ(^•ﻌ•^)ฅ", "(❁´◡`❁)", "(*´ω`*)", "(⁄⁄•⁄ω⁄•⁄⁄)", "(๑•̀ㅂ•́)و✧", "(ﾉ◕ヮ◕)ﾉ", "(๑˃ᴗ˂)ﻭ", "(´▽`ʃ♡ƪ)", "(¬_¬)", "(•̀ᴗ•́)و", "(｡>﹏<｡)", "(๑´ڡ`๑)", "(*/ω＼*)", "(≧∇≦)/", "(^_−)☆", "(；一_一)", "(´-ω-`)", "ヾ(´▽｀;)ゝ", "(ﾉ´▽｀)ﾉ♪", "(^з^)-☆", "(。-ω-)zzz", "(*≧ω≦)", "(ﾉ≧∀≦)ﾉ", "(๑•̀ω•́๑)", "(੭•̀ω•́)੭", "ヽ(✿ﾟ▽ﾟ)ノ", "(っ´ω`c)", "(。♥‿♥。)", "(♥ω♥*)", "(´,,•ω•,,)♡", "(*˘︶˘*).｡.:*♡", "(◍•ᴗ•◍)", "(ღ˘⌣˘ღ)", "♪(┌・。・)┌", "(ノ^_^)ノ", "ヾ(^∇^)", "(＠＾◡＾)", "(〃＾▽＾〃)", "(✿◠‿◠)", "(｡･ω･｡)", "(＾ｖ＾)", "(⌒▽⌒)", "(｀・ω・´)", "(ﾟ∀ﾟ)", "(〃∀〃)", "(*^-^*)", "(^∀^●)ﾉｼ", "(^_<)〜☆", "(☆▽☆)", "(★ω★)", "(✪ω✪)", "Σ(°ロ°)", "(ﾟｰﾟ)", "(・□・;)", "(◎_◎;)", "(；￣Д￣)", "(°△°|||)", "(;´Д`)", "(ﾟ⊿ﾟ)", "(´・_・`)", "(・_・;)", "(ΘдΘ)", "(ﾟдﾟ;)", "(´⌒`;)", "(;ω;)", "(T▽T)", "(TдT)", "(つД`)", "(´;ω;`)", "(ノД`)", "(｡ﾉω＼｡)", "(´□｀。)", "(>_<)", "(>﹏<)", "(＞﹏＜)", "(；へ：)", "(-﹏-)", "(︶︹︺)", "(；￣ω￣)", "(눈_눈)", "(￢_￢)", "(¬､¬)", "(¬‿¬)", "(⊙_⊙)", "(⊙﹏⊙)", "(⊙ω⊙)", "(๑◕︵◕๑)", "(ʘ‿ʘ)", "(ʘ_ʘ)", "(눈‸눈)", "ヽ(`Д´)ﾉ", "(`Д´)", "(｀ε´)", "(♯｀∧´)", "(╬￣皿￣)", "(≧Д≦)", "(怒)", "ヽ(#`Д´)ﾉ", "(๑•̀㉨•́๑)", "(☍﹏⁰)｡", "(ᗒᗣᗕ)", "(・・;)", "(－－〆)", "(-ω-)zzZ", "(´-﹃-`)Zzz", "(￣o￣)", "zzZ", "(ー_ー)!!", "(*￣0￣)", "(´ω｀*)", "(。◕‿◕。)", "☆⌒(*＾-゜)v", "(^_−)−☆", "(☞°ヮ°)☞", "(人´∀`)", "(人*´∀`)", "(*´∇｀*)", "(●´ω｀●)", "(｡･ω･)ﾉﾞ", "(・ω・)ﾉ", "(´ω`)ﾉ", "ヾ(・ω・`)ﾉ", "(^-^)/", "(＾－＾)/", "٩(๑>◡<๑)۶", "٩(ˊᗜˋ*)و", "٩(๑❛ᴗ❛๑)۶", "(*°∀°)=3", "(〜￣△￣)〜", "～(￣▽￣～)", "└(＾＾)┐", "┌(＾＾)┘", "ヽ(´▽`)/", "٩(^ᴗ^)۶", "♪(^∇^*)", "ε＝ε＝(ノ≧∇≦)ノ", "(ﾉ´ヮ`)ﾉ*:", "ᕦ(ò_óˇ)ᕤ", "(✧ω✧)", "(๑•̀ᄇ•́)و✧", "(❛◡❛✿)", "(*¯︶¯*)", "(｡♥‿♥｡)", "♡＼(￣▽￣)／♡", "(๑♡⌓♡๑)", "(灬♥ω♥灬)", "(≧◡≦)", "(ˊᗜˋ*)", "(´∩｀。)", "ʕ•̫͡•ʔ", "ʕ·͡ᴥ·ʔ", "(ᵔᴥᵔ)", "U・ᴥ・U", "(◕ᴥ◕)", "(=ↀωↀ=)✧", "(≚ᄌ≚)ƶƵ", "(^._.^)ﾉ", "ฅ•ω•ฅ", "(=｀ω´=)", "(ΦωΦ)", "ʕ´•ᴥ•`ʔ", "(•ө•)", "彡(-_-;)彡", "(￣ω￣;)", "(￣▽￣*)ゞ", "(￣^￣)ゞ", "(￣‥￣)=3", "(￣д￣;)", "(￣_￣|||)", "(￣ヘ￣;)", "¯꒳¯", "(ﾉДﾟ)", "(ﾉ_ﾟ)ﾉ", "┗(＾0＾)┓", "┏(＾0＾)┛", "(⌐■_■)", "(•_•)", "(☉_☉)", "(ᵔ◡ᵔ)", "(o^∀^o)", "✧◝(⁰▿⁰)◜✧", "(ﾉ･д･)ﾉ", "(ﾉ｀□´)ﾉ⌒┻━┻", "(ㆀ˘･з･˘)", "(ง'̀-'́)ง", "ᕙ(⇀‸↼‶)ᕗ", "ᕕ(⌐■_■)ᕗ", "(ﾉ´ڡ`)ﾉ", "(´∀`)♡", "(✿╹◡╹)", "(≧▽≦)ゞ", "m(_ _)m", "(๑ ˃̵ᴗ˂̵)و", "(*´▽`*)", "(´ー`)", "(´・ω・`)", "(o・ω・o)", "(・ω<)☆", "(｡･∀･)ﾉﾞ", "ヽ(・∀・)ﾉ", "(｡´Д⊂)", "(´；Д；`)", "(๑ºั╰╯ºั๑)", "(*ﾟーﾟ)", "(´∀｀)♡", "┐( ˘_˘)┌", "(￣へ￣)", "(◞‸◟)", "(〒﹏〒)", "(｡・・｡)", "(ﾉдヽ)", "(๑˙ー˙๑)", "(๑•̀ㅂ•́)و", "(ㅅ´ ˘ `)", "(•ᴗ•)", "(◕ᴗ◕✿)", "ʕ ᵔᴥᵔ ʔ", "(｡ˇ ⊖ˇ)♡", "(๑¯∀¯๑)", "(´,,•ω•,,)", "ヾ(＠⌒ー⌒＠)ノ", "(ﾉ*ﾟ▽ﾟ*)", "(〃⌒▽⌒〃)", "(*^ω^*)", "(´▽`)ﾉ", "(´;д;`)", "(*￣3￣)", "(￣3￣)", "╭♡", "(๑′ᴗ‵๑)", "(๑•ᴗ•๑)", "(ノω・、)", "(〃▽〃)", "(〃ω〃)", "(//∇//)", "(/ω＼)", "(*ﾉωﾉ)", "(ﾉ▽ﾉ)", "(〃´𓎟`〃)", "(｡ì _ í｡)", "(つω`｡)", "(っ˘ω˘ς)", "(ㆆ _ ㆆ)", "(ー_ー゛)", "(´-`)", ".｡oO", "(´･_･`)", "(´ . .̫ . `)", "(´°̥̥̥̥̥̥̥̥ω°̥̥̥̥̥̥̥̥｀)", "(ó﹏ò｡)", "(இ﹏இ`｡)", "(╯︵╰,)", "(ノへ￣、)", "(ｉ＿ｉ)", "(πーπ)", "(；д；)", "(；Д；)", "(T＿T)", "(ToT)", "(;_;)", "(ｰ_ｰ)", "!!", "(b￣▽￣)", "(´∀｀)", "(ง •̀_•́)", "(•̀ω•́)", "(๑•̀ㅂ•́)", "و✧", "(•̤̀ᵕ•̤́๑)", "ෆ٩", "(ˊᗜˋ)", "(⁎❛ᴗ❛⁎)", "(｡•ω•｡)", "(੭ˊᵕˋ)", "(*^ー^)", "(≧∇≦*)", "(*´∀｀*)", "(^▽^*)", "(＠゜▽゜＠)", "(●´∀｀●)", "(*ΦωΦ*)", "(*´∀`)", "~♥", "(´∀`)", "(´▽｀)", "♪～", "(´ε｀ )", "♫～", "♪٩", "(๑˃̵ᴗ˂̵๑)", "(´▽`)", "～♪", "(๑˘︶˘๑)", "(˘︶˘)", ".｡*♡", "(˘▾˘~)", "(˘ω˘)", "(˘⌣˘)", "(´｡• ᵕ •｡`)", "(´• ω •`)", "(ﾉ◕ヮ◕)", "ﾉ*:･ﾟ✧", "(っ◔◡◔)", "っ˘з", "(˘⌣˘ )", "( ˘ ³˘)", "(づ￣ ³￣)", "(づ｡◕‿‿◕｡)", "(・ω・*⊂)", "((・▽・))", "(⊃｡•́‿•̀｡)", "(⊃・ω・)", "(つ✧ω✧)", "(っ・ω・)", "(つ´ω`)", "(ﾉ_<。)", "(ﾉ_;)", "(⁰▿⁰)", "(⌒‿⌒)", "(⌒ω⌒)", "(⌒_⌒;)", "(^‿^)", "(^ω^)", "(^_^;)", "(^^;)", "^^ゞ", "(^^)", "(^-^)", "(^ー^)", "(^▽^)", "(^０^)", "(^o^;)", "(^∇^)", "(^ヮ^)", "(^∀^)", "(^◇^)", "(^ᴗ^)", "(ﾟ▽ﾟ)", "(ﾟωﾟ)", "(ﾟдﾟ)", "ﾎｪｰ", "(ﾟдﾟ|||)", "(ﾟДﾟ;)", "(°д°)", "(°o°)", "(°ー°)", "(°ω°)", "(°∀°)", "(0_0)", "(o_o)", "(O_O)", "(o_O)", "(O_o)", "(@_@)", "(@_@;)", "(×_×)", "(x_x)", "(X_X)", "(✖╭╮✖)", "(+_+)", "(-_-)", "(-_-;)", "(-.-)", "(=_=)", "(=.=)", "(=_=;)", "(;一_一)", "(;¬_¬)", "(¬_¬;)", "(¬▂¬)", "(¬ω¬)", "(￢ω￢)", "(￢_￢;)", "(눈_눈;)", "(︶_︶)", "(︶▽︶)", "(︶︿︶)", "(︿︿)", "(﹏﹏)", "(⊙_☉)", "(⊙▂⊙)", "(⊙▽⊙)", "(☉_☉;)", "(๏_๏)", "(๏﹏๏)", "(•ิ_•ิ)", "(•ˋ _ ˊ•)", "(•‿•)", "(▀̿Ĺ̯▀̿ ̿)", "(ᵔ.ᵔ)", "(ᵕ.ᵕ)", "(ᵔᵕᵔ)", "(≧ω≦)", "(≧∀≦)", "(≧◇≦)", "(≧ヮ≦)", "(≧︿≦)", "(≧﹏≦)", "(≧0≦)", "(≦ω≦)", "(≦▽≦)", "(≦ε≦)", "(≡ω≡)", "(≡_≡)", "(≈ω≈)", "(≖‿≖)", "(≖_≖)", "(≖︿≖)", "(≖ε≖)", "(≖‸≖)", "(ʘᗩʘ')", "(ʘ෴ʘ)", "(ツ)", "(シ)", "(ᴗ˳ᴗ)", "(ᴗ_ᴗ)", "(ᴗ﹏ᴗ)", "(ㅇㅅㅇ)", "(ㅇ_ㅇ)", "(ㅇㅂㅇ)", "(ㅜ_ㅜ)", "(ㅜㅜ)", "(ㅠ_ㅠ)", "(ㅠㅠ)", "(ㅠ.ㅠ)", "(ㅡ_ㅡ)", "(ㅡㅡ)", "(ㅡ.ㅡ)", "(ㅡ_ㅡ;;)", "(ʃƪ˘･ᴗ･˘)", "(๑・ω・๑)", "(๑・ั∀・ั๑)", "(๑ᵔ⤙ᵔ๑)", "(๑╹ω╹๑)", "(๑'ᴗ'๑)", "(๑>ω<๑)", "(๑>∀<๑)", "(๑´ω`๑)", "(๑´▽`๑)", "(๑˃ᴗ˂๑)", "(๑•﹏•๑)", "(๑•́ ₃ •̀๑)", "(๑•̀ᴗ•́๑)", "(๑•̀д•́๑)", "(๑˙ω˙๑)", "(๑ˇ∀ˇ๑)", "(๑ˆ◡ˆ๑)", "(๑´•.̫ •`๑)", "(*ˊᵕˋ*)", "(*ˊ˘ˋ*)", "(*´ー`*)", "(*´艸`*)", "(*´д`*)", "(*´∇`*)", "(*´ڡ`*)", "(*´Д`*)", "(*´ｰ`*)", "(*'▽'*)", "(*'ω'*)", "(*⁰▿⁰*)", "(*≧▽≦)", "(*≧∀≦*)", "(*≧ω≦*)", "(*>ω<*)", "(*>▽<*)", "(*>_<*)", "(*>﹏<*)", "(*⌒∇⌒*)", "(*￣∇￣*)", "(*￣▽￣*)", "(*￣ω￣*)", "(*￣ー￣*)", "(*￣︶￣*)", "(*￣m￣)", "(*￣ii￣)", "(⁄ ⁄>⁄ ▽ ⁄<⁄ ⁄)", "(⁄⁄>⁄ω⁄<⁄⁄)", "(ﾉ≧∇≦)", "(ﾉ≧ڡ≦)", "(ﾉ´Д`)", "(ﾉ´∀`)", "(ﾉ´ω`)", "(ﾉ´ー`)", "(ﾉ･ω･)", "(ﾉ>ω<)", "(ﾉ◕ω◕)", "(ﾉ^ω^)", "(ﾉ^o^)", "(ﾉ^_^)", "(ノ´∀`)", "(ノ´ー`)", "(ノ°ο°)", "(ノ・ω・)", "(ノ>ω<)", "(ノ≧∀≦)", "(ノಠ_ಠ)", "(ノ◕ヮ◕)", "(ノ^o^)", "(ノ^ω^)", "(ノ^_^)"] },
    { id: 'greek', name: '希臘字母', items: 'αβγδεζηθικλμνξοπρστυφχψωΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ'.split('') },
  ];
  const SYMBOLS = SYMBOL_TABS;  // 舊名字
  const SYMBOL_PAGE = { cols: 10, rows: 6 };  // 一頁幾欄幾列
  const SYMBOL_ORDER = SYMBOL_TABS.map((t) => t.id);

  // 全形鍵盤的排法：每個鍵不按／按 Shift 各是什麼（半形字元），轉成全形字
  const KBD_ROWS = [
    ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal'],
    ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight'],
    ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote', 'Backslash'],
    ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash', null, null],
  ];
  const KBD_ASCII = {
    Minus: ['-', '_'], Equal: ['=', '+'], BracketLeft: ['[', '{'], BracketRight: [']', '}'], Semicolon: [';', ':'], Quote: ["'", '"'],
    Backslash: ['\\', '|'], Comma: [',', '<'], Period: ['.', '>'], Slash: ['/', '?'],
  };
  '1234567890'.split('').forEach((d, i) => { KBD_ASCII['Digit' + d] = [d, '!@#$%^&*()'[i]]; });
  for (const c of 'abcdefghijklmnopqrstuvwxyz') KBD_ASCII['Key' + c.toUpperCase()] = [c, c.toUpperCase()];
  const toFull = (a) => String.fromCharCode(a.charCodeAt(0) + 0xFEE0);
  const kbdChar = (code, shift) => { const a = KBD_ASCII[code]; return a ? toFull(a[shift ? 1 : 0]) : undefined; };
  // 面板上畫出來的字：一欄一欄排（每欄 4 個＝4 列）
  const KBD_ITEMS = [];
  for (let c = 0; c < 12; c++) for (let r = 0; r < 4; r++) KBD_ITEMS.push(KBD_ROWS[r][c] ? kbdChar(KBD_ROWS[r][c], false) : '');
  SYMBOLS.find((x) => x.kbd).items = KBD_ITEMS;

  // 符號面板上顯示的樣子（看不見的字用名字代替）
  const SYMBOL_LABELS = { '　': '全形空白' };

  function slotOf(ch) {
    if (INITIALS.includes(ch)) return 0;
    if (MEDIALS.includes(ch)) return 1;
    if (FINALS.includes(ch)) return 2;
    if (TONES.includes(ch)) return 3;
    return -1;
  }

  function splitTone(s) {
    const last = s[s.length - 1];
    return TONES.includes(last) ? [s.slice(0, -1), last] : [s, ''];
  }

  // 輸入音節：{ body: 'ㄓ', tone: null | '' | 'ˊ' ... }，tone 為 null 表示沒打聲調
  function sylText(s) { return s.body + (s.tone || ''); }
  function isInitialOnly(body) { return body.length === 1 && slotOf(body) === 0; }
  // 簡拼（只打第一個注音）：聲母，或沒有聲母的字的介音 ㄧㄨㄩ（為 ㄨㄟˋ、問 ㄨㄣˋ、我 ㄨㄛˇ 只能打 ㄨ）
  // 沒打聲調的「ㄨ」同時也可以是完整的音（無、五），兩種都配，交給前後文決定
  // 口語裡常常單獨出現的字（只打聲母時不重扣）
  const EASY_SINGLES = '我你妳他她它要在是的了去有就也都會不很想說這那好嗎吧呢啊再跟和給讓把被到來還又才';
  function isAbbr(body) { return isInitialOnly(body) || (body.length === 1 && MEDIALS.includes(body)); }

  // 測試題用的寫法：音節以空白分隔，沒聲調記號＝一聲，結尾加 * ＝省略聲調
  function parseReading(str) {
    return str.trim().split(/\s+/).filter(Boolean).map((t) => {
      if (t.endsWith('*')) return { body: t.slice(0, -1), tone: null };
      const [body, tone] = splitTone(t);
      // 沒聲調記號＝用空白鍵打的一聲
      return tone ? { body, tone } : { body, tone: '', loose: true };
    });
  }

  // 用空白鍵打一聲、但詞庫是其他聲調時要扣的分
  // 另外：沒打聲調的 ㄧ／ㄨ／ㄩ 可能是完整的音（午 ㄨˇ），也可能是簡拼（為 ㄨㄟˋ）。
  // 旁邊是完整注音（ㄒㄧㄚ ㄨ → 下午）時完整的音優先；整段都只打一個字母（ㄐㄧ → 加油）就不扣
  function tonePenalty(part, e) {
    let p = 0;
    const mixed = part.some((s) => s.body.length > 1);
    part.forEach((s, k) => {
      if (s.loose && TONES.includes(e.syl[k].slice(-1))) p -= Engine.TONE_MISS;
      else if (mixed && s.tone === null && MEDIALS.includes(s.body) && splitTone(e.syl[k])[0] !== s.body) p -= Engine.MEDIAL_ABBR;
    });
    return p;
  }
  function formatReading(syls) {
    return syls.map((s) => s.body + (s.tone === null ? '*' : s.tone)).join(' ');
  }

  // 用空白鍵打的一聲（loose）：優先配一聲，其他聲調也能配，但在 Engine 裡扣分
  function sylMatches(input, dictSyl) {
    const [db, dt] = splitTone(dictSyl);
    if (input.loose) return db === input.body;
    if (input.tone === null) {
      // 只打聲母（例如 ㄓㄉ → 知道）就用開頭比對，其他沒打聲調就忽略聲調
      return isAbbr(input.body) ? db.startsWith(input.body) : db === input.body;
    }
    return db === input.body && dt === input.tone;
  }

  // 數字對應的國字讀音（組字區裡的數字用國字判斷前後文）
  const NUMERALS = {};
  [['0', 'ㄌㄧㄥ', 'ˊ', '零'], ['1', 'ㄧ', '', '一'], ['2', 'ㄦ', 'ˋ', '二'], ['3', 'ㄙㄢ', '', '三'], ['4', 'ㄙ', 'ˋ', '四'],
    ['5', 'ㄨ', 'ˇ', '五'], ['6', 'ㄌㄧㄡ', 'ˋ', '六'], ['7', 'ㄑㄧ', '', '七'], ['8', 'ㄅㄚ', '', '八'], ['9', 'ㄐㄧㄡ', 'ˇ', '九']]
    .forEach(([d, body, tone, numeral]) => { NUMERALS[d] = { body, tone, numeral }; });

  // ───────────────────────── 詞庫 ─────────────────────────
  class Dictionary {
    constructor(text, english) {
      // 中文模式直接打英文用的英文字（dict.js 的 ZHUYIN_EN）
      this.en = new Set(String(english !== undefined ? english : globalThis.ZHUYIN_EN || '').split(/\s+/).filter(Boolean));
      this.byReading = new Map();
      this.byAbbr = new Map();
      const best = new Map(); // 詞 → 最常見讀音的分數
      for (const line of text.split('\n')) {
        const [w, r, s, chat, cs] = line.split('\t');
        if (!w || !r) continue;
        const syl = r.split(' ');
        const e = { w, r, syl, s: Number(s) };
        if (chat === '1') e.chat = true; // 聊天常用短語（data/chat-phrases.txt）
        if (cs) e.cs = Number(cs); // 口語詞頻（只打聲母時用）
        // 破音字的少見讀音（「會」ㄎㄨㄞˋ、「吃」ㄐㄧˊ）：前後文模型只記字不記音，搭配次數要按讀音比例打折
        if (best.has(w)) e.minor = e.s - best.get(w); else best.set(w, e.s);
        push(this.byReading, r, e);
        push(this.byAbbr, syl.map((x) => x[0]).join(''), e);
      }
      // 資料已依分數排序，所以每個桶子裡也是由高到低
    }

    // 詞裡第二個字以後的輕聲（一個 ㄧ ㄍㄜ˙）：大家常照原本的聲調打（ㄍㄜˋ），也要配得到，稍微扣分
    neutralMap() {
      if (this.byNeutral) return this.byNeutral;
      this.byNeutral = new Map();
      for (const list of this.byReading.values()) for (const e of list) {
        if (e.syl.length < 2 || !e.syl.slice(1).some((x) => x.endsWith('˙'))) continue;
        let keys = [[e.syl[0]]];
        for (const x of e.syl.slice(1)) {
          const opts = x.endsWith('˙') ? ['', 'ˊ', 'ˇ', 'ˋ'].map((t) => x.slice(0, -1) + t) : [x];
          keys = keys.flatMap((k) => opts.map((o) => k.concat(o)));
          if (keys.length > 64) break;
        }
        const soft = Object.assign({}, e, { s: e.s - Dictionary.NEUTRAL_MISS });
        for (const k of keys) if (k.length === e.syl.length) push(this.byNeutral, k.join(' '), soft);
      }
      return this.byNeutral;
    }

    // 我的詞典的英文字：加進英文字表（old 是上次加的，先拿掉）
    setMyEnglish(words, old) {
      for (const w of old || []) if (!this.enBase || !this.enBase.has(w)) this.en.delete(w);
      if (!this.enBase) this.enBase = new Set(this.en);
      for (const w of words) this.en.add(w);
      this.enPrefixes = null;
    }

    // 猜一個詞的注音：詞庫有這個詞就用它最常見的讀音，沒有就每個字用最常見的讀音
    guessReading(w) {
      if (!this.wordReading) {
        this.wordReading = new Map();
        for (const [r, list] of this.byReading) for (const e of list) {
          const cur = this.wordReading.get(e.w);
          if (!cur || cur.s < e.s) this.wordReading.set(e.w, { r, s: e.s });
        }
      }
      const whole = this.wordReading.get(w);
      if (whole) return whole.r;
      const out = [];
      for (const ch of w) {
        const c = this.wordReading.get(ch);
        if (!c) return '';
        out.push(c.r);
      }
      return out.join(' ');
    }

    hasWord(w) { this.guessReading(''); return this.wordReading.has(w); }
    wordScore(w) { this.guessReading(''); const e = this.wordReading.get(w); return e ? e.s : -99; }

    // 是不是某個英文字的開頭（打 meeting 打到一半）
    isEnglishPrefix(w) {
      if (!this.enPrefixes) {
        this.enPrefixes = new Set();
        for (const x of this.en) for (let k = 1; k <= x.length; k++) this.enPrefixes.add(x.slice(0, k));
      }
      return this.enPrefixes.has(w);
    }

    // 很少見的單字（醟、砽）：最常見的讀音分數也低於 RARE_CHAR，大約只留最常用的六千字
    isRareChar(w) {
      if (!this.charBest) {
        this.charBest = new Map();
        for (const list of this.byReading.values()) for (const e of list) {
          if (e.syl.length === 1 && !(this.charBest.get(e.w) > e.s)) this.charBest.set(e.w, e.s);
        }
      }
      const b = this.charBest.get(w);
      return b !== undefined && b < Dictionary.RARE_CHAR && !/[ㄅ-ㄩˊˇˋ˙]/.test(w);
    }

    // 這串注音是不是某個國語音的開頭（ㄐㄧ 是，ㄗㄧ 不是）
    isSyllablePrefix(body) {
      if (!this.prefixes) {
        this.prefixes = new Set();
        for (const r of this.byReading.keys()) {
          if (r.includes(' ')) continue;
          const b = splitTone(r)[0];
          for (let k = 1; k <= b.length; k++) this.prefixes.add(b.slice(0, k));
        }
      }
      return this.prefixes.has(body);
    }

    // 不管打的順序，這幾個符號湊得出國語的音嗎（ㄈㄦ、ㄅㄩ 就湊不出來）
    canFormSyllable(body) {
      if (!this.slotSets) {
        this.slotSets = new Set();
        for (const r of this.byReading.keys()) {
          if (r.includes(' ')) continue;
          const slots = ['', '', ''];
          for (const ch of splitTone(r)[0]) if (slotOf(ch) >= 0 && slotOf(ch) < 3) slots[slotOf(ch)] = ch;
          for (let m = 1; m < 8; m++) this.slotSets.add(slots.map((c, k) => (m >> k & 1 ? c : '')).join('|'));
        }
      }
      const slots = ['', '', ''];
      for (const ch of body) slots[slotOf(ch)] = ch;
      return this.slotSets.has(slots.join('|'));
    }

    lookup(syls) {
      if (syls.every((s) => s.tone !== null && !s.loose)) {
        const key = syls.map(sylText).join(' ');
        const exact = this.byReading.get(key) || [];
        const soft = syls.length > 1 ? this.neutralMap().get(key) : null;
        return soft ? exact.concat(soft.filter((e) => !exact.some((x) => x.w === e.w))) : exact;
      }
      const bucket = this.byAbbr.get(syls.map((s) => s.body[0]).join(''));
      if (!bucket) return [];
      return bucket.filter((e) => e.syl.every((d, k) => sylMatches(syls[k], d)));
    }
  }

  function push(map, k, v) {
    const a = map.get(k);
    if (a) a.push(v); else map.set(k, [v]);
  }

  // ───────────────────────── 使用者學習 ─────────────────────────
  // 全部存在本機，不上傳。
  //   picks：某個注音最後選了哪個詞（不看前後文，加分小，避免「在」「再」學過頭）
  //   left / right：在某個前一個詞／後一個詞旁邊選了哪個詞（看前後文，加分大）
  //   usage：常用的詞，微幅加分
  //   accepts：自動選的詞沒改就送出（前一個詞|注音|詞），下次同樣的前後文更優先；加分比手動選的小
  // 分兩層：base 是內建預設（擁有者訓練好、打包進網頁的），個人學習疊在上面。
  // 同一筆資料取兩層中比較大的次數，不相加，避免擁有者自己的紀錄被算兩次。
  //   follows：同一句裡「哪個詞後面接了哪個詞」（前一個詞|注音|詞），Tab 預測用（像手機輸入法越用越準）
  const KINDS = ['picks', 'left', 'right', 'usage', 'phrases', 'accepts', 'follows'];

  class UserModel {
    constructor(data, base) {
      this.base = {};
      for (const k of KINDS) this.base[k] = (base && base[k]) || {};
      this.load(data);
    }

    count(kind, key) { return Math.max(this[kind][key] || 0, this.base[kind][key] || 0); }

    // 預設＋個人合併後的結果（上傳成新的預設時用）
    merged() {
      const out = { v: 1 };
      for (const k of KINDS) {
        out[k] = Object.assign({}, this.base[k]);
        for (const [key, n] of Object.entries(this[k])) out[k][key] = Math.max(n, out[k][key] || 0);
      }
      return out;
    }

    load(data) {
      data = data || {};
      this.picks = data.picks || {};
      this.left = data.left || {};
      this.right = data.right || {};
      this.usage = data.usage || {};
      this.accepts = data.accepts || {};
      this.follows = data.follows || {};
      // 自己造的詞：手動選字後組出來的詞（例如「大家」＋「好」→「大家好」），key：注音|詞
      this.phrases = data.phrases || {};
      if (!this.myWords) this.myWords = [];
      this.phraseIndex = null;
    }

    toJSON() { return { v: 1, picks: this.picks, left: this.left, right: this.right, usage: this.usage, phrases: this.phrases, accepts: this.accepts, follows: this.follows }; }

    // 依音節數分組，查詢時只比對同長度的詞
    phrasesOfLength(n) {
      if (!this.phraseIndex) {
        this.phraseIndex = new Map();
        const all = new Set([...Object.keys(this.base.phrases), ...Object.keys(this.phrases)]);
        for (const k of all) {
          const count = this.count('phrases', k);
          const [r, w] = k.split('|');
          const syl = r.split(' ');
          // 用過越多次分數越高；基本分約等於很常用的詞
          push(this.phraseIndex, syl.length, { w, r, syl, s: -6 + Math.min(3, Math.log1p(count)), user: true });
        }
        // 我的詞典（使用者自己加的詞）：比詞庫裡同音的詞優先
        for (const e of this.myWords) push(this.phraseIndex, e.syl.length, { w: e.w, r: e.r, syl: e.syl, s: -3, user: true, mine: true });
      }
      return this.phraseIndex.get(n) || [];
    }

    // 換上我的詞典的中文詞（[{ w, r }]，r 是注音、音節用空白分開）
    setMyWords(list) {
      this.myWords = list.map((e) => ({ w: e.w, r: e.r, syl: e.r.split(' ') }));
      this.phraseIndex = null;
      this.version = (this.version || 0) + 1;
    }

    addPhrase(r, w) {
      inc(this.phrases, r + '|' + w);
      this.phraseIndex = null;
      this.version = (this.version || 0) + 1;
    }

    unigramBonus(e) {
      let b = 0;
      const p = this.count('picks', e.r + '|' + e.w);
      // 只選過一次先給一點點（沒有前後文，不能因為「正式的」選過一次「式」，就讓所有「是的」都變成「式的」）
      if (p) b += p === 1 ? 0.2 : Math.min(3, 0.6 * Math.log1p(p));
      const u = this.count('usage', e.w);
      if (u) b += Math.min(1.5, 0.3 * Math.log1p(u));
      return b;
    }

    // prev / next：{ w, r }
    contextBonus(prev, e) {
      if (!prev || !prev.w) return 0;
      let b = 0;
      const l = this.count('left', prev.w + '|' + e.r + '|' + e.w);
      if (l) b += 6 + Math.log1p(l);
      // 自動選的沒改就送出：用越多次加越多，最多 3 分（手動選的至少 6 分，改過一次就會蓋過去）
      const a = this.count('accepts', prev.w + '|' + e.r + '|' + e.w);
      if (a) b += a === 1 ? 0.2 : Math.min(3, 1.2 * Math.log1p(a));
      if (prev.r) {
        const r = this.count('right', prev.r + '|' + prev.w + '|' + e.w);
        // 「選的詞後面接什麼」沒有記前一個字，容易以偏概全：選過一次「式」（正式的）不能讓所有「是的」都變「式的」，
        // 所以只選過一次只給一點點分（0.5），重複越多次才越有把握（2、4、最多 6 分）
        if (r) b += r >= 4 ? 6 : [0, 0.3, 2, 4][r];
      }
      return b;
    }

    // nodes：這次送出的結果；picked：使用者手動選過的節點
    learn(nodes, leftWord) {
      // 同一句裡相鄰的兩個中文詞（標點、英文、數字就斷開；不接上一句）
      const zh = (x) => x && !x.fallback && /^[一-鿿]+$/.test(x.w);
      nodes.forEach((n, i) => { if (i > 0 && zh(nodes[i - 1]) && zh(n)) inc(this.follows, nodes[i - 1].w + '|' + n.r + '|' + n.w); });
      // 太多了就丟掉只出現過一次的（只留在這台電腦，但也不要無限長大）
      if (Object.keys(this.follows).length > 30000) for (const k in this.follows) if (this.follows[k] < 2) delete this.follows[k];
      nodes.forEach((n, i) => {
        if (n.fallback) return;
        inc(this.usage, n.w);
        if (!n.picked) {
          const prev = i > 0 ? nodes[i - 1] : (leftWord ? { w: leftWord } : null);
          if (prev && prev.w) inc(this.accepts, prev.w + '|' + n.r + '|' + n.w);
          return;
        }
        inc(this.picks, n.r + '|' + n.w);
        const prev = i > 0 ? nodes[i - 1] : (leftWord ? { w: leftWord } : null);
        if (prev && prev.w) inc(this.left, prev.w + '|' + n.r + '|' + n.w);
        const next = nodes[i + 1];
        // 記「選的詞後面接什麼」，下次後面接一樣的詞時，前面也會選對
        if (next && !next.fallback) inc(this.right, n.r + '|' + n.w + '|' + next.w);
        // 把手動選的詞和前後的詞連成一個新詞記下來（例如 大家＋好 → 大家好），最多 6 個字
        const prevNode = i > 0 ? nodes[i - 1] : null;
        const group = [prevNode, n, next].filter((x) => x && !x.fallback);
        const tryAdd = (list) => {
          const w = list.map((x) => x.w).join('');
          if (list.length < 2 || [...w].length > 6) return false;
          this.addPhrase(list.map((x) => x.r).join(' '), w);
          return true;
        };
        if (!tryAdd(group)) {
          if (!(prevNode && !prevNode.fallback && tryAdd([prevNode, n]))) {
            if (next && !next.fallback) tryAdd([n, next]);
          }
        }
      });
    }

    forget(kind, key) { delete this[kind][key]; if (kind === 'phrases') this.phraseIndex = null; }
    clear() { this.load(null); }

    // 忘掉一個詞的所有學習紀錄（學到的詞、選過的字、前後文、接法）
    forgetWord(w) {
      const at = { picks: 1, left: 2, accepts: 2, follows: 2, right: 1, phrases: 1 };
      for (const [kind, i] of Object.entries(at)) {
        for (const k of Object.keys(this[kind])) if (k.split('|')[i] === w) delete this[kind][k];
      }
      delete this.usage[w];
      this.phraseIndex = null;
      this.version = (this.version || 0) + 1;
    }
  }

  function inc(obj, k) { obj[k] = (obj[k] || 0) + 1; }

  // ───────────────────────── 前後文模型 ─────────────────────────
  // 從維基百科統計的「前一個詞 → 下一個詞」次數（tools/build-lm.js 產生）。
  // 每行：前詞<TAB>前詞總次數<TAB>退回用的次數<TAB>詞:次數,詞:次數...（tools/prune-lm.js 精簡後的格式）
  // 用「絕對折扣」把搭配次數和單詞機率混合：常一起出現就加分，前詞很常見卻從沒接過這個詞就扣分。
  class LanguageModel {
    constructor(lm) {
      this.raw = new Map();
      this.cache = new Map();
      for (const line of (lm && lm.data ? lm.data.split('\n') : [])) {
        const t = line.indexOf('\t');
        if (t > 0) this.raw.set(line.slice(0, t), line);
      }
    }

    get size() { return this.raw.size; }

    entry(prev) {
      let e = this.cache.get(prev);
      if (e !== undefined) return e;
      const line = this.raw.get(prev);
      e = null;
      if (line) {
        const [, f, k, list] = line.split('\t');
        const next = new Map();
        for (const item of list.split(',')) {
          const i = item.lastIndexOf(':');
          next.set(item.slice(0, i), Number(item.slice(i + 1)));
        }
        e = { f: Number(f), b: Number(k), next };
      }
      this.cache.set(prev, e);
      return e;
    }

    // logUni：這個詞原本的分數（自然對數機率）。回傳要加減的分數
    // minor：少見讀音比最常見讀音低多少（自然對數，0 或負數）
    bonus(prevWord, word, logUni, minor) {
      if (!prevWord) return 0;
      const e = this.entry(prevWord);
      // 也看前一個詞的最後一個字：
      // 「不在＋公司」「不再＋公司」都太少見，但「在＋公司」很常見、「再＋公司」幾乎沒有
      const last = prevWord.length > 1 ? this.entry(prevWord.slice(-1)) : null;
      const mode = LanguageModel.CHAR_MODE;
      if (last && mode === 'fallback' && (!e || !e.next.has(word))) return this.score(last, word, logUni, minor);
      if (last && mode === 'mix') {
        const cs = this.score(last, word, logUni, minor);
        return e ? (this.score(e, word, logUni, minor) + cs) / 2 : cs;
      }
      return e ? this.score(e, word, logUni, minor) : 0;
    }

    score(e, word, logUni, minor) {
      const D = LanguageModel.DISCOUNT;
      const c = (e.next.get(word) || 0) * (minor ? Math.exp(minor) : 1);
      const p = Math.max(c - D, 0) / e.f + (e.b / e.f) * Math.exp(logUni);
      const b = LanguageModel.WEIGHT * (Math.log(p) - logUni);
      return Math.max(-LanguageModel.MAX_PENALTY, Math.min(LanguageModel.MAX_BOOST, b));
    }
  }
  LanguageModel.DISCOUNT = 0.75;
  LanguageModel.WEIGHT = 1;
  LanguageModel.MAX_PENALTY = 6;
  LanguageModel.MAX_BOOST = 8;
  LanguageModel.CHAR_MODE = 'none'; // none｜fallback｜mix

  // ───────────────────────── 選字（找最佳斷詞） ─────────────────────────
  class Engine {
    constructor(dict, user, lm) {
      this.dict = dict;
      this.user = user || new UserModel();
      this.lm = lm || null;
    }

    spanEntries(syls, i, j) {
      const part = syls.slice(i, j);
      // 組字區裡的標點：只能單獨成一段，字就是標點本身
      if (part.some((x) => x.punct)) return j - i === 1 ? [{ w: part[0].body, r: part[0].body, syl: [part[0].body], s: 0, punct: true }] : [];
      if (part.some((x) => x.digit)) {
        const list = this.dict.lookup(part).filter((e) => [...e.w].every((ch, k) => !part[k].digit || ch === part[k].numeral));
        return list.length || j - i > 1 ? list : [{ w: part[0].numeral, r: part[0].body, syl: [part[0].body], s: -6 }];
      }
      let list = this.dict.lookup(part);
      const mine = this.user.phrasesOfLength(j - i).filter((e) => e.syl.every((d, k) => sylMatches(part[k], d)));
      if (mine.length) {
        // 自己造的詞放進來；如果詞庫也有同一個詞，用分數高的那個
        const words = new Set(mine.map((e) => e.w));
        list = mine.concat(list.filter((e) => !words.has(e.w))).sort((a, b) => b.s - a.s);
      }
      if (list.length || j - i > 1) return list;
      // 打錯或詞庫沒有的音節，直接顯示注音，確保一定有結果
      return [{ w: sylText(part[0]), r: sylText(part[0]), syl: [sylText(part[0])], s: -30, fallback: true }];
    }

    // 只打聲母時，單字太容易亂湊（「這」「的」頻率太高），所以扣分讓詞優先
    // 另外每切一段固定扣分：單字的詞頻包含了它出現在詞裡的次數，不扣的話兩個單字常會贏過真正的詞（再見 → 在間）
    penalty(syls, i, j) {
      let abbr = 0;
      for (let k = i; k < j; k++) if (syls[k].tone === null && isAbbr(syls[k].body)) abbr++;
      const seg = Engine.SEGMENT_COST;
      if (!abbr) return seg;
      return seg + (j - i === 1 ? -Engine.ABBR_SINGLE : -0.5 * abbr);
    }

    // locks：[{ s, e, w }] 使用者手動選過的區段
    // only：只接受這句文字（用來替 AI 產生的句子算統計分數），沒有路徑就回傳空結果
    // 組字區裡的空白不切斷前後文：先拿掉空白整句判斷（「你要再 試試看」還是看得到後面的「試試看」），再把空白放回原位
    // 組字區裡的數字：當成國字（1 → 一）一起判斷前後文，算完再換回數字（第1個 不會變成 的1個）
    convert(syls, opts) {
      const isDigit = (x) => x.punct && /^[0-9]$/.test(x.body);
      if (!syls.some(isDigit)) return this.convertSpaced(syls, opts);
      const num = syls.map((x) => (isDigit(x) ? Object.assign({ digit: x.body }, NUMERALS[x.body]) : x));
      const toNum = (w, s) => [...w].map((ch, k) => (num[s + k] && num[s + k].digit === ch ? num[s + k].numeral : ch)).join('');
      const toDigit = (nd) => {
        const chars = [...nd.w];
        if (chars.length !== nd.e - nd.s) return nd;
        return Object.assign({}, nd, { w: chars.map((ch, k) => (num[nd.s + k].digit && ch === num[nd.s + k].numeral ? num[nd.s + k].digit : ch)).join('') });
      };
      const sub = Object.assign({}, opts);
      if (sub.only) sub.only = toNum(sub.only, 0);
      if (sub.locks) sub.locks = sub.locks.map((L) => Object.assign({}, L, { w: toNum(L.w, L.s) }));
      const r = this.convertSpaced(num, sub);
      const nodes = r.nodes.map(toDigit);
      const res = Object.assign({}, r, { nodes, text: nodes.map((x) => x.w).join('') });
      if (r.nbest) res.nbest = r.nbest.map((c) => { const nd = c.nodes.map(toDigit); return Object.assign({}, c, { nodes: nd, text: nd.map((x) => x.w).join('') }); });
      return res;
    }

    convertSpaced(syls, opts) {
      const isSpace = (x) => x.punct && x.body === ' ';
      if (!syls.some(isSpace)) return this.convertCore(syls, opts);
      opts = opts || {};
      const keep = []; // 拿掉空白後第 k 個音節，原本在第幾個
      syls.forEach((x, i) => { if (!isSpace(x)) keep.push(i); });
      if (!keep.length) return this.convertCore(syls, opts);
      const back = new Map(keep.map((orig, k) => [orig, k]));
      const sub = Object.assign({}, opts);
      if (opts.locks) sub.locks = opts.locks.filter((L) => back.has(L.s) && back.has(L.e - 1) && back.get(L.e - 1) - back.get(L.s) === L.e - 1 - L.s)
        .map((L) => Object.assign({}, L, { s: back.get(L.s), e: back.get(L.e - 1) + 1 }));
      if (opts.only) { const only = [...opts.only]; sub.only = keep.map((i) => only[i]); }
      const spread = (nodes) => {
        const out = [];
        for (const nd of nodes) {
          const chars = [...nd.w];
          // 字數跟音節數對不上（詞庫沒有、顯示注音的音節）就整段放回去
          if (chars.length !== nd.e - nd.s) { out.push(Object.assign({}, nd, { s: keep[nd.s], e: keep[nd.e - 1] + 1 })); continue; }
          // 一個詞橫跨空白（「再試」中間按了空白）：在空白處切開
          let from = nd.s;
          for (let k = nd.s + 1; k <= nd.e; k++) {
            if (k < nd.e && keep[k] === keep[k - 1] + 1) continue;
            out.push(Object.assign({}, nd, { s: keep[from], e: keep[k - 1] + 1, w: chars.slice(from - nd.s, k - nd.s).join('') }));
            from = k;
          }
        }
        syls.forEach((x, i) => { if (isSpace(x)) out.push({ s: i, e: i + 1, w: ' ', r: ' ' }); });
        out.sort((p, q) => p.s - q.s);
        return out;
      };
      const r = this.convertCore(keep.map((i) => syls[i]), sub);
      const nodes = spread(r.nodes);
      const res = { nodes, text: nodes.map((x) => x.w).join(''), score: r.score };
      if (r.nbest) res.nbest = r.nbest.map((c) => { const nd = spread(c.nodes); return { text: nd.map((x) => x.w).join(''), score: c.score, nodes: nd }; });
      return res;
    }

    convertCore(syls, opts) {
      opts = opts || {};
      const only = opts.only ? [...opts.only] : null;
      if (only && only.length !== syls.length) return { nodes: [], text: '' };
      const locks = opts.locks || [];
      const useUser = opts.useUser !== false;
      // 前面剛送出英文字（email）：跟組字區裡的英文一樣當成「東西」看前後文
      const left = opts.leftWord ? { w: opts.leftWord, r: '', punct: /^[A-Za-z0-9]+$/.test(opts.leftWord) } : null;
      const n = syls.length;
      if (!n) return { nodes: [], text: '' };

      const PER_SPAN = 30;
      const beamSize = opts.beam || 8;
      const perState = opts.perState || 1;
      const cache = new Map();
      const candidates = (i, j) => {
        const key = i * 64 + j;
        if (cache.has(key)) return cache.get(key);
        let res = null;
        for (const L of locks) {
          if (L.s === i && L.e === j) {
            const found = this.spanEntries(syls, i, j).find((e) => e.w === L.w);
            res = [Object.assign({}, found || { w: L.w, r: formatReading(syls.slice(i, j)), syl: [], s: -5 }, { picked: true })];
            break;
          }
          if (i < L.e && j > L.s) { res = []; break; } // 跟手動選的區段部分重疊，不允許
        }
        if (res && only) res = res.filter((e) => e.w === only.slice(i, j).join(''));
        if (!res) {
          const pen = this.penalty(syls, i, j);
          const part = syls.slice(i, j);
          // 只打聲母時，聊天常用短語優先（ㄒㄒ → 謝謝，不是學校）；打完整注音不影響
          const chatBonus = part.some((s) => s.tone === null && isAbbr(s.body)) ? Engine.CHAT_BONUS : 0;
          // 「常不常見」只佔 UNIGRAM_WEIGHT 的比重，其餘交給前後文判斷（前後文模型的分數已經包含跟前一個詞的搭配）
          const uw = this.lm ? Engine.UNIGRAM_WEIGHT : 1;
          // 只打聲母的單字一律扣分（避免亂湊），但「我、要、在、的…」這種口語常用字只扣一點（ㄨㄒㄗㄧㄕㄐ → 我現在要睡覺）
          const easy = j - i === 1 && part[0].tone === null && isAbbr(part[0].body) ? Engine.EASY_REFUND : 0;
          let list = this.spanEntries(syls, i, j);
          if (only) { const want = only.slice(i, j).join(''); list = list.filter((e) => e.w === want); }
          // 只打聲母多半是在聊天：詞頻改成書面語和口語各半（「驚濤駭浪」在口語裡幾乎不出現）
          const abbrSpan = part.some((s) => s.tone === null && isAbbr(s.body));
          const floor = typeof globalThis !== 'undefined' && globalThis.ZHUYIN_COLLOQ_FLOOR != null ? globalThis.ZHUYIN_COLLOQ_FLOOR : -14;
          const freq = (e) => (abbrSpan ? (1 - Engine.COLLOQ_WEIGHT) * e.s + Engine.COLLOQ_WEIGHT * (e.cs != null ? e.cs : floor) : e.s);
          // 簡拼時口語常用的詞可能排在書面語詞頻很後面，要多看一些
          res = list.slice(0, abbrSpan ? PER_SPAN * 40 : PER_SPAN * 8)
            .map((e) => ({ e, base: uw * freq(e) + (e.minor < -Engine.MINOR_GAP && e.w.length === 1 ? -Engine.MINOR_SINGLE : 0) + pen + tonePenalty(part, e) + (e.chat ? chatBonus : 0) + (easy && EASY_SINGLES.includes(e.w) ? easy : 0) + (useUser ? this.user.unigramBonus(e) : 0) }))
            .sort((a, b) => b.base - a.base).slice(0, PER_SPAN)
            .map((x) => Object.assign({}, x.e, { base: x.base }));
        } else {
          res.forEach((e) => { e.base = e.s; });
        }
        cache.set(key, res);
        return res;
      };

      const beams = Array.from({ length: n + 1 }, () => []);
      beams[0].push({ score: 0, last: left, nodes: [] });
      for (let j = 1; j <= n; j++) {
        const next = [];
        for (let i = Math.max(0, j - MAX_PHRASE); i < j; i++) {
          if (!beams[i].length) continue;
          const cands = candidates(i, j);
          for (const path of beams[i]) {
            for (const c of cands) {
              const across = c.punct || (path.last && path.last.punct);
              const ctx = useUser && !across ? this.user.contextBonus(path.last, c) : 0;
              let lmb = 0;
              if (this.lm && !c.fallback && path.last) {
                if (!across) lmb = this.lm.bonus(path.last.w, c.w, c.s, c.minor);
                else {
                  // 英文夾在中文裡：當成「東西」來看前後文（寄email給你 → 寄東西給你）
                  const a = this.standIn(path.last), b = this.standIn(c);
                  if (a && b && !(path.last.punct && c.punct)) lmb = this.lm.bonus(a.w, b.w, b.s, c.punct ? 0 : c.minor);
                }
              }
              next.push({ score: path.score + c.base + ctx + lmb, last: c, nodes: path.nodes.concat([{ s: i, e: j, w: c.w, r: c.r, picked: !!c.picked, fallback: !!c.fallback }]) });
            }
          }
        }
        next.sort((a, b) => b.score - a.score);
        // 同樣結尾詞只留最好的幾條（perState），讓光束保有多樣性
        const seen = new Map();
        for (const p of next) {
          const c = seen.get(p.last.w) || 0;
          if (c >= perState) continue;
          seen.set(p.last.w, c + 1);
          beams[j].push(p);
          if (beams[j].length >= beamSize) break;
        }
      }
      // 整句完成後再套用字規則（再／在、台灣慣用字；要看整句的前後文，逐詞計分時看不到）
      // 違反規則的句子扣分，並補一個改好的版本（只改字、不改切法，比原句多扣 FIX_COST）
      const finals = [];
      const seenText = new Set();
      const push = (nodes, score) => {
        const t = nodes.map((x) => x.w).join('');
        if (seenText.has(t)) return;
        seenText.add(t);
        finals.push({ nodes, text: t, score });
      };
      // 規則改的字要跟打的注音對得上（規則只看字，像「一程」的「程」可能被寫成任何 ㄔㄥˊ 的字）
      const sylAt = (nodes, i) => {
        let at = 0;
        for (const x of nodes) {
          const len = [...x.w].length;
          if (i < at + len) return len === x.e - x.s ? syls[x.s + i - at] : null;
          at += len;
        }
        return null;
      };
      const readable = new Map();
      const canWrite = (nodes, i, w) => [...w].every((ch, k) => {
        const syl = sylAt(nodes, i + k);
        if (!syl) return false;
        const key = sylText(syl) + (syl.loose ? '~' : '') + ch;
        if (!readable.has(key)) readable.set(key, this.dict.lookup([syl]).some((e) => e.w === ch));
        return readable.get(key);
      });
      beams[n].forEach((p, rank) => {
        const u = checkUsage(p.nodes, opts.leftWord, canWrite);
        push(p.nodes, p.score + u.bonus);
        if (u.fixes.length && rank < Engine.FIX_TOP) {
          const fixed = applyFixes(p.nodes, u.fixes);
          push(fixed, p.score - Engine.FIX_COST + checkUsage(fixed, opts.leftWord, canWrite).bonus);
        }
      });
      finals.sort((a, b) => b.score - a.score);
      const best = finals[0];
      if (!best) return { nodes: [], text: '' };
      const result = { nodes: best.nodes, text: best.text, score: best.score };
      // 前幾名候選句（給神經網路模型複審用）
      if (opts.nbest) {
        const texts = new Set();
        result.nbest = [];
        for (const p of finals) {
          const t = p.text;
          if (texts.has(t)) continue;
          texts.add(t);
          result.nbest.push({ text: t, score: p.score, nodes: p.nodes });
          if (result.nbest.length >= opts.nbest) break;
        }
      }
      return result;
    }

    // 每個位置可以放哪些字（給 AI 逐字產生句子用）：符合這個音（或簡拼字母）的單字；手動選過的區段固定
    charChoices(syls, locks) {
      const out = syls.map((s, k) => [...new Set(this.spanEntries(syls, k, k + 1)
        .filter((e) => !e.fallback && [...e.w].length === 1).map((e) => e.w))]);
      for (const L of locks || []) [...L.w].forEach((ch, k) => { out[L.s + k] = [ch]; });
      return out;
    }

    // 選字窗：游標在最後面時列出「結尾在這裡」的詞，否則列出「從游標開始」的詞，長的在前
    // ── Tab 預測：打了一個詞的前面幾個字，提示後面的字 ──
    // 來源（越前面越優先）：我的詞典、學過兩次以上的詞、四個字以上的聊天常用語
    predictIndex() {
      const ver = this.user.version || 0;
      if (this.pIndex && this.pIndexVer === ver) return this.pIndex;
      const index = new Map();
      const add = (w, r, rank, score) => {
        const chars = [...w];
        if (chars.length < 3 || chars.length !== r.split(' ').length) return;
        for (let p = 2; p < chars.length; p++) {
          const key = chars.slice(0, p).join('');
          const list = index.get(key) || [];
          if (list.some((x) => x.w === w)) continue;
          list.push({ w, r, rank, score });
          list.sort((a, b) => b.rank - a.rank || b.score - a.score);
          if (list.length > Composer.MAX_PREDICT) list.pop();
          index.set(key, list);
        }
      };
      for (const e of this.user.myWords || []) add(e.w, e.r, 3, 0);
      for (const k of new Set([...Object.keys(this.user.base.phrases), ...Object.keys(this.user.phrases)])) {
        const n = this.user.count('phrases', k);
        const [r, w] = k.split('|');
        if (n >= 2) add(w, r, 2, n);
      }
      for (const list of this.dict.byReading.values()) for (const e of list) if (e.chat && [...e.w].length >= 4) add(e.w, e.r, 1, e.s);
      this.pIndex = index;
      this.pIndexVer = ver;
      return index;
    }

    // 這個詞後面常接的詞（像手機輸入法打完一個詞跳出的那一排）：
    // 先放你自己在這個詞後面選過、沒改過的詞，再放前後文統計裡最常接的詞；回傳 [{ w, r }]
    nextWords(prev) {
      const out = [], seen = new Set();
      // 你自己在同一句裡接過的詞，接越多次越前面
      const mine = new Map();
      for (const src of [this.user.base.follows || {}, this.user.follows || {}]) {
        for (const k in src) if (k.startsWith(prev + '|')) mine.set(k, Math.max(mine.get(k) || 0, src[k]));
      }
      for (const [k] of [...mine].sort((a, b) => b[1] - a[1])) {
        const [, r, w] = k.split('|');
        if (!seen.has(w)) { seen.add(w); out.push({ w, r }); }
      }
      const learned = new Map();
      for (const kind of ['left', 'accepts']) {
        for (const src of [this.user.base[kind], this.user[kind]]) {
          for (const k in src) {
            if (!k.startsWith(prev + '|')) continue;
            const [, r, w] = k.split('|');
            learned.set(r + '|' + w, (learned.get(r + '|' + w) || 0) + src[k]);
          }
        }
      }
      // 至少接過兩次才算（一次的常是句子跟句子之間的雜訊）
      for (const [k, n] of [...learned].sort((a, b) => b[1] - a[1])) {
        const [r, w] = k.split('|');
        if (n < 2 || w === prev || w.startsWith(prev)) continue;
        if (!seen.has(w)) { seen.add(w); out.push({ w, r }); }
      }
      if (!this.nextCache) this.nextCache = new Map();
      let stat = this.nextCache.get(prev);
      if (!stat) {
        stat = [];
        const e = this.lm && this.lm.entry(prev);
        if (e) {
          for (const [w] of [...e.next].sort((a, b) => b[1] - a[1])) {
            if (stat.length >= 20) break;
            if (!/^[一-鿿]+$/.test(w) || [...w].some((ch) => this.dict.isRareChar(ch))) continue;
            // 統計切錯詞的（明治天皇 → 明天＋皇）：很少單獨用的字、跟前一個字又剛好組成別的詞，就不要
            if ([...w].length === 1 && this.dict.wordScore(w) < -9 && this.dict.hasWord([...prev].slice(-1)[0] + w)) continue;
            const r = this.dict.guessReading(w);
            if (r) stat.push({ w, r });
          }
        }
        if (this.nextCache.size > 500) this.nextCache.clear();
        this.nextCache.set(prev, stat);
      }
      for (const x of stat) if (!seen.has(x.w)) { seen.add(x.w); out.push(x); }
      return out;
    }

    standIn(node) {
      if (!node.punct) return node;
      if (!this.standIns) {
        const find = (r, w) => (this.dict.byReading.get(r) || []).find((e) => e.w === w);
        this.standIns = { latin: find('ㄉㄨㄥ ㄒㄧ˙', '東西') || find('ㄊㄚ', '它') };
      }
      if (/^[A-Za-zＡ-Ｚａ-ｚ]+$/.test(node.w)) return this.standIns.latin;
      return null;
    }

    candidatesAt(syls, cursor) {
      const n = syls.length;
      const out = [];
      const seen = new Set();
      const spans = [];
      if (cursor >= n) {
        for (let len = Math.min(MAX_PHRASE, n); len >= 1; len--) spans.push([n - len, n]);
      } else {
        for (let len = Math.min(MAX_PHRASE, n - cursor); len >= 1; len--) spans.push([cursor, cursor + len]);
      }
      for (const [s, e] of spans) {
        const part = syls.slice(s, e);
        const list = this.spanEntries(syls, s, e)
          // 破音字的少見讀音（「和」ㄏㄢˋ）分數很低，但字本身很常用：選字清單裡往前排一些，不用翻頁找
          .map((x) => ({ x, sc: x.s + (x.minor && e - s === 1 ? -x.minor * 0.5 : 0) + tonePenalty(part, x) + this.user.unigramBonus(x) }))
          .sort((a, b) => b.sc - a.sc);
        for (const { x } of list) {
          const k = s + ':' + e + ':' + x.w;
          if (seen.has(k)) continue;
          seen.add(k);
          const item = { s, e, w: x.w, r: x.r };
          if (e - s === 1 && this.dict.isRareChar(x.w)) item.rare = true;
          out.push(item);
          if (out.length > 400) break;
        }
        if (out.length > 400) break;
      }
      // 這個音也可能是英文（pm）：放在這個音第一個候選的後面
      for (let s = 0; s < n; s++) {
        if (!syls[s].en) continue;
        const first = out.findIndex((c) => c.s === s && c.e === s + 1);
        if (first >= 0) out.splice(first + 1, 0, { s, e: s + 1, w: syls[s].en, r: syls[s].en, en: true });
      }
      // 今天、明天、現在：在那個詞後面加上日期、時間的寫法（選了就換成那串字）
      for (const [s, e] of spans) {
        const first = out.findIndex((c) => c.s === s && c.e === e);
        if (first < 0 || syls.slice(s, e).some((x) => x.tone === null && isAbbr(x.body))) continue;
        const words = new Set(out.filter((c) => c.s === s && c.e === e).map((c) => c.w));
        const extra = [];
        for (const [w, off] of Object.entries(DAY_WORDS)) if (words.has(w)) extra.push(...dateChoices(off));
        if (words.has('現在')) extra.push(...timeChoices());
        if (words.has('今年')) { const y = new Date().getFullYear(); extra.push(`${y}年`, `民國${y - 1911}年`); }
        if (extra.length) out.splice(first + 1, 0, ...extra.map((w) => ({ s, e, w, r: w, lit: true })));
      }
      // 一串數字（12500）：國字大寫、小寫、千分位、民國年
      if (cursor >= n || syls[cursor].punct) {
        let ds = cursor >= n ? n : cursor, de = ds;
        if (cursor >= n) while (ds > 0 && syls[ds - 1].punct && /^[0-9]$/.test(syls[ds - 1].body)) ds--;
        else while (de < n && syls[de].punct && /^[0-9]$/.test(syls[de].body)) de++;
        if (cursor >= n) de = n;
        if (de > ds) {
          const digits = syls.slice(ds, de).map((x) => x.body).join('');
          const extra = numberChoices(digits).map((w) => ({ s: ds, e: de, w, r: w, lit: true }));
          const add = [{ s: ds, e: de, w: digits, r: digits }, ...extra];
          const keys = new Set(add.map((c) => c.s + ':' + c.e + ':' + c.w));
          // 只取其中幾位數的（12500 的「0」）也拿掉，選字窗只留整串的寫法
          for (let i = out.length - 1; i >= 0; i--) if (keys.has(out[i].s + ':' + out[i].e + ':' + out[i].w) || (out[i].s >= ds && out[i].e <= de)) out.splice(i, 1);
          out.unshift(...add);
          for (const c of add) seen.add(c.s + ':' + c.e + ':' + c.w);
        }
      }
      // 注音本身（ㄏㄠˇ）也能選：放在第一頁最後一個（第 9 個），候選少於 9 個就放最後
      const [zs] = spans[spans.length - 1];
      const zw = sylText(syls[zs]);
      if (!syls[zs].punct && !seen.has(zs + ':' + (zs + 1) + ':' + zw)) out.splice(Math.min(out.length, 8), 0, { s: zs, e: zs + 1, w: zw, r: zw, bpmf: true });
      return out;
    }
  }

  // ───────────────────────── 用字規則 ─────────────────────────
  // 同音、意思又接近的字，統計和神經網路只看附近幾個字常常分不出來，用文法線索和台灣慣用寫法補強。
  // 只扣「不符合線索」的寫法（符合的不加分）；使用者手動選過的字不動。
  //
  // 再／在：
  //   1. 又／還／正／都／也／一直／仍 + 在 → 進行中（他一直在說），語料裡 81～100% 是「在」
  //      （「又再一次」「又再度」例外）
  //   2. 下次／明天／改天／晚點／待會／有空／到時候 + 再 → 之後才做（有空再聊）
  //      想一想／看一看 + 再、先…再（先吃飯再走）也一樣
  //   3. 再 + 動作 + …一下／一次／一遍／看看 → 再做一次（再等我一下、再試一次）
  //      「在家休息一下」的「在」後面接地點，不是動作，所以不受影響
  //   4. 再 + 跟／和 + 某人 + 確認／討論／聯絡 → 之後去做（我再跟主管確認）
  const ZAI = {
    progressive: /(又|還|正|都|也|一直|仍|仍然|總是|老是)$/,
    notProgressive: /^(一次|一遍|度|次)/,
    later: /(下次|明天|改天|晚點|待會|待會兒|等一下|有空|到時|到時候|回頭|以後)$/,
    verb: /^(等|說|試|看|想|問|聊|來|去|確認|檢查|討論|吃|喝|找|做|寫|打|給|讀|算|改|加|學|練|回|走|睡|傳|講|聽|拿|買|用|跑|弄|查|約|告訴|通知|聯絡|處理|考慮|研究|商量|多|重)/,
    attempt: /(一下|一次|一遍|看看|試試)/,
    // 再 + 跟／和 + 某人 + 確認／討論／聯絡… → 之後去做（再跟主管確認、再和你討論）
    // 正在進行的通常會說「正在跟」「還在跟」，已經由第 1 條處理
    followUp: /^(跟|和|與|向).{1,5}?(確認|討論|聯絡|聯繫|商量|報告|回報|請教|確定|說明|溝通|約)/,
    // 會再通知你、要再確認、不要再說了（只收不會接地點的動詞，避免「要在學校」）
    modal: /(會|要|能|可以|別|不要|不會|不用|才|然後|之後)$/,
    modalVerb: /^(談|通知|告訴|聯絡|聯繫|處理|確認|檢查|討論|考慮|說|問|試|看看|想想|等|約|找|傳|寄|給|講|聊|回覆|回報|提醒|麻煩|打給|跟你|跟妳|和你|多|幫|來一|去一|吃一|喝一)/,
    // 想清楚再說、吃完再去、弄好再給我
    done: /(清楚|完|好|飽|過)$/,
  };
  function zaiWant(all, i) {
    const before = all.slice(0, i), after = all.slice(i + 1);
    const clause = after.split(/[，。！？、；：,.!?]/)[0];
    if (ZAI.progressive.test(before) && !ZAI.notProgressive.test(after)) return '在';
    // 我現在在跟他講（「現在再跟他試一次」有一下／一次，不受影響）
    if (/現在$/.test(before) && /^(跟|和)/.test(after) && !ZAI.attempt.test(clause)) return '在';
    // 在＋地點＋見：等等在出口見、明天在門口見（「再見」後面沒有地點，不受影響）
    if (/^[^，。！？]{1,4}見(吧|囉|喔)?$/.test(clause)) return '在';
    if (ZAI.later.test(before) || /(.)一\1$/.test(before)) return '再';
    const head = before.split(/[，。！？、；：,.!?]/).pop();
    if (/先./.test(head) && ZAI.verb.test(after)) return '再';
    if (ZAI.verb.test(after) && ZAI.attempt.test(clause.slice(0, 8))) return '再';
    if (ZAI.followUp.test(clause)) return '再';
    // 我再跟他講、再跟你說一聲（句子停在講／說；「在跟他講話／講電話」後面還有字，不受影響）
    if (!/現在$/.test(before) && /^(跟|和|向)[^，。！？]{1,4}?(講|說)(一下|一聲|看看)?(吧|啦|好了|喔)?$/.test(clause)) return '再';
    if (ZAI.modal.test(before) && ZAI.modalVerb.test(after)) return '再';
    if (ZAI.done.test(head) && ZAI.verb.test(after)) return '再';
    // 不行的話再想、不然再說（「下雨的話在家」後面接地點，不受影響）
    if (/(的話|不然)$/.test(before) && ZAI.verb.test(after)) return '再';
    // 再一局、再一次、再一杯（「在一家公司」「在一個地方」後面接地點，不受影響）
    if (/^一[局次遍杯碗份輪回把場盤題首]/.test(after)) return '再';
    // 再改善、再加強、再優化（句子開頭或接在動作後面；「我在改善」「公司在改善」有主詞，是正在做，不受影響）
    if (/^(改善|改進|加強|優化|修正|補強|精進|強化|調整|修改)/.test(after) && !/(我|你|妳|他|她|您|們|大家|人|司|府|方|正|還|也|都|仍|一直)$/.test(before)) return '再';
    return null;
  }

  // 台灣慣用字：bad 符合的寫法扣分（unless 整句符合時不扣），fix 是正確寫法（同音、同長度）。
  // 正確寫法可能根本不在候選名單裡（「寄」被「計／記／際」擠掉），所以會主動補一個改好的候選句
  const USAGE = [
    // 回覆＝答覆訊息；回復＝恢復（回復原狀、回復健康）
    { bad: /回復(?!原|正常|健康|平靜|記憶|狀態|體力|元氣|視力|功能|秩序|舊觀|期|到)/g, fix: '回覆' },
    // 紀錄＝名詞（會議紀錄、通話紀錄、紀錄片）；記錄＝動詞（記錄下來、把它記錄）
    { bad: /(?<=的|會議|通話|聊天|交易|歷史|購買|上課|出勤|打卡|就診|搜尋|瀏覽|消費|比賽|世界|最高|最佳|破)記錄|記錄(?=片|表|簿|檔)/g, fix: '紀錄' },
    { bad: /紀錄(?=下來|下|著)|(?<=把|請|幫我|幫忙)紀錄/g, fix: '記錄' },
    // 報到＝到場登記；新聞台灣用「報導」（不同音），「報道」幾乎只會是打錯
    { bad: /報道/g, fix: '報到' },
    // 盡早、盡快、盡量（教育部建議寫法）；「儘管」不受影響
    { bad: /儘(?=早|快|量)/g, fix: '盡' },
    // 念（唸是異體字）
    { bad: /唸/g, fix: '念' },
    // 星期用「週」：下週、每週、週一、週末；周圍、周邊、周到等不受影響
    { bad: /(?<=[上下本這每前隔])周(?![圍邊遭全到詳知])|周(?=[一二三四五六日末休])/g, fix: '週' },
    // 帳（入帳、帳號、算帳），台灣不用「賬」
    { bad: /賬/g, fix: '帳' },
    // 電器的「電」：手機的電快沒了、筆電沒電（ㄉㄧㄢˋ：店、墊、殿）
    { bad: /(?<=手機|電腦|筆電|平板|相機|耳機|電池|行動電源|充電)的?[店墊殿](?=快|沒|不夠|剩|用完)|(?<=沒|充|斷|停|省|耗|漏)[店墊殿](?!員|長|家|面|鋪|舖)/g, fix: '電' },
    // 紙：印表機沒有紙了、一張紙（ㄓˇ：指、只、址、止）
    { bad: /(?<=印表機|影印機|列印|印表機沒有|影印機沒有|缺|加|補|換)[指只址止](?=了|$|[，。！？])|(?<=張)[指只址止]/g, fix: '紙' },
    // 交：報告下午要交、作業交出去（ㄐㄧㄠ：叫、較、腳、角、教、焦、膠）；「主管叫我改」後面接人，不受影響
    { bad: /(?<=(報告|作業|資料|文件|報表|表格|申請書|申請|履歷|企劃|企劃書|稿子|功課|論文|考卷|單子|資料表)[^，。！？]{0,8})[叫較腳教焦膠角](?=給|出去|出來|上去|了|$|[，。！？]|嗎|吧)/g, fix: '交' },
    // 寄＝送出去（寄給、寄不出去、寄信）；記＝記住、寫下（記得、記下來、忘記）
    // （ㄐㄧˋ 的同音字很多：記、計、紀、季、既、繼、技、際…，送東西的情境一律要「寄」）
    { bad: /[記計紀季既繼技際濟忌劑跡績祭](?=給|不出|出去|回去|回來|信|包裹|送|快遞|掛號|錯地址)|(?<=快遞|郵局|宅配|包裹|掛號|郵件)[記計紀季既繼技際濟忌劑跡績祭](?!得|住|錄|憶|者|算|畫|劃)/g, fix: '寄' },
    { bad: /寄(?=得|憶|下來|性)|(?<=筆|牢|忘|登|日|標|印|速|默|惦)寄/g, fix: '記' },
    // 本州是日本的地名，其他時候是「本週」
    { bad: /本州/g, unless: /日本/, fix: '本週' },
    // 量詞：一支筆、兩支手機（花才用「枝」）
    { bad: /(?<=[一二兩三四五六七八九十幾這那每半])枝(?![花葉玫])/g, fix: '支' },
    { bad: /(?<=[一二兩三四五六七八九十幾這那每半])[支隻](?=花|玫瑰)/g, fix: '枝' },
    // 計畫（教育部建議寫法）；規劃、企劃不受影響
    { bad: /計劃/g, fix: '計畫' },
    // 「好幾」後面一定接東西（好幾個、好幾天），句尾的 ㄏㄠˇ ㄐㄧˇ 是「好擠」
    { bad: /好幾(?=$|[，。！？]|喔|耶|啊|欸)/g, fix: '好擠' },
    // 煮：我來煮、要煮飯（ㄓㄨˇ：主、住…）
    { bad: /(?<=[來要先去再在會想幫你我他她自己])主(?=$|[，。！？]|飯|麵|湯|咖啡|開水|一下|好了)/g, fix: '煮' },
    // 訂：訂票、訂位、把票訂好（ㄉㄧㄥˋ：定）；決定、確定等不受影響
    { bad: /(?<![決確固約規肯穩一預])定(?=票|位|房間|機票|車票|飯店|旅館|便當|餐廳|蛋糕)|(?<=(票|位子|座位|房間|飯店|機票|車票|餐廳|蛋糕|便當|桌|披薩|花束)[^，。！？]{0,3})(?<![決確固約規肯穩一預])定(?=好|了|$|[，。！？])/g, fix: '訂' },
    // 交作業（作業在後面）：明天要交美術作業
    { bad: /[叫較腳教焦膠角](?=(美術|數學|英文|國文|自然|社會|歷史|地理|物理|化學|生物|音樂|體育|暑假|寒假|回家|期末|期中)?(作業|報告|功課|考卷|論文))/g, fix: '交' },
    // 胃：我胃不舒服、胃痛（ㄨㄟˋ：為、位、味…）
    { bad: /(?<=^|[我你他她的有])[為位味未衛謂喂](?=不太舒服|不舒服|很痛|好痛|在痛|痛(?!苦)|酸|潰瘍|食道|鏡|藥|口不好|口很好)/g, fix: '胃' },
    // 滷（教育部寫法）：滷肉飯、滷蛋、滷味
    { bad: /魯(?=肉飯|肉|味|蛋|汁|豆腐|雞腿|白菜)/g, fix: '滷' },
    // 痠（肌肉、身體）：腰很痠、痠痛；酸辣、酸味不受影響
    { bad: /(?<=(腰|腳|腿|肩膀|脖子|手臂|手|背|肌肉|眼睛|全身|小腿|打完針|打針)[^，。！？]{0,4})酸(?![辣甜味奶性雨菜梅])|酸(?=痛|麻|軟)/g, fix: '痠' },
    // 請人教：可以教我寫、能不能教我怎麼做
    { bad: /(?<=可以|能不能|可不可以|會不會)叫(?=我|你)(?=.(怎麼|寫|做|煮|彈|畫|唱|念|算|用|開|游|騎|拍|修|說))/g, fix: '教' },
    // 比價：比過價、比較過價
    { bad: /(?<=比過|比較過)架/g, fix: '價' },
    // 我買禮物給我媽（我給我自己不會用「嗎」問）
    { bad: /(?<=^我[^你您妳，。！？]{0,12}給我)嗎$/g, fix: '媽' },
    // 句尾的「嗎」：可以再改善嗎、這樣可以嗎（還沒打聲調時「媽」常會先跑出來）；我媽、你媽、阿媽、叫媽這類不受影響
    { bad: /(?<![我你妳他她您的老阿爸姑舅姨伯叔奶祖乾後繼親媽爹大小叫想找問跟和給陪帶看])媽(?=$|[，。！？ ])/g, fix: '嗎' },
    // 幫我加、幫你加（打到一半句子停在這裡時）；幫我家人、幫我家裡後面有接東西，不受影響
    { bad: /(?<=幫(我|你|妳|他|她|忙))家(?=$|[，。！？ ])/g, fix: '加' },
    // 亂加、再加、不要加、可以加：這些字後面接的是動作，不會是「家」
    // （單字「家」比「加」常見，前後文模型又沒收到「亂加」，所以會選錯）；家人、家裡、家長這類後面有接字的不受影響
    { bad: /(?<=亂|再|別|先|不用|不要|可以|能|又|還|也|就)家(?![人裡中具族庭園鄉長用事務電教屬門])/g, fix: '加' },
    // 請人坐：要不要先坐一下、請坐一下（後面沒有接事情時）
    { bad: /(?<=要不要先?|請先?|先進來)做(?=一下吧?(?:$|[，。！？]))/g, fix: '坐' },
    // 坐位置：這個位置可以坐嗎、椅子可以坐
    { bad: /(?<=(位置|位子|座位|空位|椅子|沙發|板凳)[^，。！？]{0,4})做(?=嗎|吧|$|[，。！？]|下|著)/g, fix: '坐' },
    // 變瘦：你最近是不是瘦了（受傷、受了苦後面有接東西，不受影響）
    { bad: /(?<=變|是不是|好像|又|真的|最近|有|沒有)受(?=了(?:$|[，。！？]|嗎|耶|喔|吧|呢|[一二三四五六七八九十幾\d]+公斤))/g, fix: '瘦' },
    // 嚐嚐看：要不要嚐嚐看、你可以嚐嚐
    { bad: /(?<=要不要|可以|來|先|幫我|讓我|給我)常常(?=看?(?:$|[，。！？]|吧|嗎|喔))/g, fix: '嚐嚐' },
    // 吃藥：這個藥飯後吃、這種藥一天吃三次
    { bad: /(?<=這個|這種|那個|那種|這包|這顆|這瓶|那包|那顆)要(?=(飯後|飯前|睡前|空腹|一天|每天|早晚|三餐)[^，。！？]{0,6}(吃|服|擦|用|喝|點|抹))/g, fix: '藥' },
    // 約見面：我們機場見、明天門口見（房間、時間、中間等不受影響）
    { bad: /(?<=^(我們|你們|大家|那就|那我們|明天|今天|晚上|下午|早上|待會|等一下|等等|晚點|改天|週末|下週|到時候)[^，。！？]{0,6})(?<![房時中空之期瞬夜晚民人區世田洗衛隔車套單雙樓])間(?=$|[，。！？]|囉|喔|吧)/g, fix: '見' },
    // 電腦程式：程式一直出現錯誤、寫程式
    { bad: /城市(?=[^，。！？]{0,4}(錯誤|當掉|閃退|bug|BUG|跑不動|執行|編譯|碼))|(?<=寫|跑|執行|安裝|改)城市/g, fix: '程式' },
    // 搬東西：我來幫你搬、一起搬家
    { bad: /(?<=幫你|幫妳|幫我|幫他|幫她|幫忙|一起|我來)班(?=$|[，。！？]|家|東西|走|過去|過來|上去|下來|進來|出去|吧|嗎)/g, fix: '搬' },
    // 漲價：油價又漲了、房租一直漲
    { bad: /(?<=(價|價格|房租|租金|薪水|學費|電費|水費|股票|股價)(又|一直|再|都|也|竟然|突然|又再)?)長(?=了|到|得|很|好|$|[，。！？]|價|幅)/g, fix: '漲' },
    // 搭車坐過頭、坐過站
    { bad: /做(?=過站)|(?<=^[我你他她]?)做(?=過頭了?$)/g, fix: '坐' },
    // 整晚沒睡、一夜沒睡
    { bad: /(?<=(整晚|整夜|昨晚|一整晚|通宵|一夜|一整天|幾天)[^，。！？]{0,3}沒有?)說/g, fix: '睡' },
    // 簽收包裹：幫你簽收、代簽收
    { bad: /(?<=幫你|幫妳|幫我|幫忙|代為?)牽手|牽手(?=包裹|快遞|掛號|貨)/g, fix: '簽收' },
    // 洗碗：碗我來洗、洗碗（今晚洗澡等不受影響）
    { bad: /(?<![今昨明傍每當夜])晚(?=(我|你|他|她|就|都|先)?(來|去)?洗)|(?<=洗)晚(?=$|[，。！？]|了|吧|嗎|盤|筷)/g, fix: '碗' },
    // 先墊錢：我先墊一下、幫你墊
    { bad: /(?<=先|幫你|幫妳|幫我|我來|你先)電(?=一下|著|錢)|電(?=付)/g, fix: '墊' },
    // 付錢：我們分開付、我來付（ㄈㄨˋ：父、婦、副…）
    { bad: /(?<=分開|一起|我來|你來|誰|自己|現金|刷卡|線上|手機|先|要|再)[父婦副負腹傅赴](?=$|[，。！？]|錢|款|帳|費|了|吧|嗎|就好)/g, fix: '付' },
    // 繳稅、稅要記得繳
    { bad: /^[說睡](?=要?記得[繳腳攪狡]|要[繳腳攪狡]|繳)|(?<=繳|報|所得|營業|退|扣)[說睡]/g, fix: '稅' },
    { bad: /(?<=(稅|費|帳單|罰單|貸款|房租)[^，。！？]{0,6})[腳攪狡](?=$|[，。！？]|了|嗎|吧)/g, fix: '繳' },
    // 修東西的師傅（拜師的才是師父）
    { bad: /(?<!拜|我的|大)師父(?=[^，。！？]{0,8}(會來|來修|來裝|修|裝|到了|弄))|(?<=水電|冷氣|裝潢|修理|搬家|計程車|油漆|廚房)師父/g, fix: '師傅' },
    // 花枯了：陽台的花枯了、草都枯掉了
    { bad: /(?<=(陽台|花園|院子|花盆|花瓶|窗台)的?)話(?=[^，。！？]{0,3}(哭|枯|開|謝|凋|澆|死))/g, fix: '花' },
    { bad: /(?<=([花草樹]|葉子|盆栽|植物|話)(都|快|又|已經)?)哭(?=了|掉|萎|死)/g, fix: '枯' },
    // 帶人：帶他熟悉環境、帶你去參觀
    { bad: /待(?=(他|她|你|妳|我|他們|你們|大家|新人)(熟悉|參觀|認識|逛|出去玩|去看|去玩|去吃|去逛))/g, fix: '帶' },
    // 背書：背單字、背課文
    { bad: /被(?=[^，。！？]{0,3}(單字|課文|台詞|公式|乘法|書))/g, fix: '背' },
    // 頭暈
    { bad: /(?<=頭(好|很|有點|一直|會|超)?)運/g, fix: '暈' },
    // 湯要趁熱喝（中藥的湯藥另外有線索）
    { bad: /湯藥/g, unless: /中藥|草藥|煎|藥材|中醫/, fix: '湯要' },
    // 麵：這個麵有嚼勁、麵條、麵包
    { bad: /(?<=這個|這碗|那碗|吃|煮|的)面(?=[^，。！？]{0,3}(嚼勁|Q|好吃|太軟|太硬|糊|湯))|面(?=條|線|包|粉|攤|店)/g, fix: '麵' },
    // 坐車：坐我的車、坐公車（做模型不受影響）
    { bad: /做(?=([我你他她]的)?(車|公車|捷運|火車|高鐵|飛機|計程車|船)(?!模型|的模型))/g, fix: '坐' },
    // 訂（口語的預約、訂購）：被訂走、一起訂、訂一個小的、已經訂好了；「時間定好了」前面有主詞，不受影響
    { bad: /(?<=被)定(?=走)|(?<=一起|誰要|誰想|幫我|幫你)定(?=$|[，。！？]|嗎|吧)|定(?=一?[個份盒張間桌組][大小中]?的?$)|(?<=^(已經|都|我|我們|你|有|還沒|先)?)定好(?=了|$|嗎)/g, fix: '訂' },
    // 再＋重疊動詞：我們再想想、再看看（「在想想」不是正常說法）
    { bad: /在(?=(想想|看看|試試|問問|聊聊|說說|找找|算算|查查|考慮考慮|研究研究|討論討論))/g, fix: '再' },
    // 有消息再跟你說、確定了再告訴我（「我在跟你說」前面沒有這些，不受影響）
    { bad: /(?<=(消息|結果|確定|決定|到了|回來|之後|以後|看完|弄好|好了|知道|有空|有結果)[^，。！？]{0,2})在(?=(跟|和|告訴|通知|回)(你|我|他|妳|大家))/g, fix: '再' },
    // 洗好再還你（喜好 → 洗好）
    { bad: /喜好[在再](?=[還給拿放用穿])/g, fix: '洗好再' },
    { bad: /(?<=[洗修弄寫用看吃做煮])好在(?=[還給拿放用說去來寄傳])/g, fix: '好再' },
    // 響：鬧鐘沒響、電話一直響
    { bad: /(?<=(鬧鐘|電話|手機|門鈴|鈴聲|警報|鈴|喇叭)[^，。！？]{0,4})想(?=了|起|$|[，。！？]|個不停|很久|好久)/g, fix: '響' },
    // 報：報手機號碼、報房號、報名字
    { bad: /抱(?=(手機|電話|號碼|房號|名字|身分證|生日|會員|地址|帳號|姓名|統編|學號))/g, fix: '報' },
    // 牌（品牌）：要買哪一牌的、平常那牌就好
    { bad: /(?<=(平常|常用|習慣|一樣|同一|原本|之前|你|我)[那這的]?)排(?=的|就好|比較|嗎|呢|$)|(?<=(買|用|喝|吃|要|挑|選)[^，。！？]{0,3}[哪那這]一?)排/g, fix: '牌' },
    // 紙箱要壓扁、紙箱拿去回收
    { bad: /只想(?=要?(壓扁|回收|拆開|拆掉|丟掉|收起來|拿去))/g, fix: '紙箱' },
    // 戴：戴安全帽、戴口罩、戴首飾
    { bad: /帶(?=好?(安全帽|帽子|口罩|眼鏡|隱形眼鏡|手錶|戒指|項鍊|耳環|首飾|手套|假牙|牙套)(?!去|來|回|給|出))/g, fix: '戴' },
    // 載我一程
    { bad: /(?<=送)([我你他她]|你們|我們)?一[成城]/g, fix: (m) => m.slice(0, -1) + '程' },
    { bad: /[載宰再在]([我你他她]|你們|我們)?一[^程，。！？](?=$|[，。！？]|吧|嗎|喔|好嗎)/g, fix: (m) => '載' + m.slice(1, -1) + '程' },
    // 等等在出口見：「再」和「見」要一起改（fix 可以是函式，照原長度換字）
    { bad: /(?<=^(等等|等一下|待會|晚點|明天|今天|晚上|下午|早上|我們|大家))[再在][^，。！？再在]{1,4}?[件間建鍵劍艦健漸箭賤薦踐濺鑑鑒澗](?=$|[，。！？]|囉|喔|吧)/g, fix: (m) => '在' + m.slice(1, -1) + '見' },
    // 打針：打完針手好痠
    { bad: /(?<=打完?|打了)真(?=$|[，。！？]|後|以後|之後|手)/g, fix: '針' },
    // 倒水：要倒水、幫我倒水
    { bad: /(?<=[要去幫來先我你]|記得)到(?=水(?:$|[，。！？]|了|吧|嗎|給|喝))/g, fix: '倒' },
    // 沒有線索時，第三人稱用「他」、第二人稱用「你」；有女性線索才留「她」「妳」
    { bad: /她/g, unless: /[女媽姐姊妹婆嫂姨姑娘妻奶孕裙]|太太|小姐|老婆|公主|化妝|口紅|求婚|嫁/, fix: '他' },
    { bad: /妳/g, unless: /[女媽姐姊妹婆嫂姨姑娘妻奶孕裙]|太太|小姐|老婆|公主|化妝|口紅|求婚|嫁/, fix: '你' },
  ];

  // 檢查整句：回傳 { bonus：加減分, fixes：[{ i：在 text 裡的位置, w：正確寫法 }] }
  // canWrite(nodes, i, w)：text 第 i 個字起換成 w 合不合注音；不合的規則不扣分也不補句
  function checkUsage(nodes, left, canWrite) {
    const text = nodes.map((x) => x.w).join('');
    const all = (left || '') + text;
    const off = all.length - text.length;
    const picked = new Array(all.length).fill(false);
    let pos = off;
    for (const x of nodes) { for (let k = 0; k < x.w.length; k++) picked[pos + k] = !!x.picked; pos += x.w.length; }
    let bonus = 0;
    const fixes = [];
    for (let i = off; i < all.length; i++) {
      const ch = all[i];
      if ((ch !== '再' && ch !== '在') || picked[i]) continue;
      const want = zaiWant(all, i);
      if (want && ch !== want && (!canWrite || canWrite(nodes, i - off, want))) { bonus -= Engine.USAGE_PENALTY; fixes.push({ i: i - off, w: want }); }
    }
    for (const rule of USAGE) {
      if (rule.unless && rule.unless.test(all)) continue;
      for (const m of all.matchAll(rule.bad)) {
        if (m.index < off) continue;
        let mine = false;
        for (let k = m.index; k < m.index + m[0].length; k++) mine = mine || picked[k];
        if (mine) continue;
        const w = typeof rule.fix === 'function' ? rule.fix(m[0]) : rule.fix;
        if (!w || w.length !== m[0].length) { bonus -= Engine.USAGE_PENALTY; continue; }
        // 只檢查真的有換掉的字
        let ok = true;
        for (let k = 0; k < w.length && ok; k++) if (w[k] !== m[0][k] && canWrite) ok = canWrite(nodes, m.index - off + k, w[k]);
        if (!ok) continue;
        bonus -= Engine.USAGE_PENALTY;
        fixes.push({ i: m.index - off, w });
      }
    }
    return { bonus, fixes };
  }

  // 把 fixes 套進候選句（詞的切法不變，只換字）
  function applyFixes(nodes, fixes) {
    const chars = [...nodes.map((x) => x.w).join('')];
    for (const f of fixes) [...f.w].forEach((c, k) => { chars[f.i + k] = c; });
    let at = 0;
    return nodes.map((x) => {
      const w = chars.slice(at, at + x.w.length).join('');
      at += x.w.length;
      return w === x.w ? x : Object.assign({}, x, { w });
    });
  }

  Engine.USAGE_PENALTY = 6;
  Engine.FIX_COST = 1; // 補出來的候選句：詞庫裡這樣寫的機會比較低，稍微扣一點
  // 單字的少見讀音（會 ㄎㄨㄞˋ 只在「會計」裡用）：比最常見讀音低 MINOR_GAP 以上就再扣 MINOR_SINGLE
  Engine.MINOR_GAP = 3;
  Engine.MINOR_SINGLE = 3;
  Engine.FIX_TOP = 20; // 只替前 20 名補
  Engine.SEGMENT_COST = -3;
  Engine.TONE_MISS = 5;
  Engine.CHAT_BONUS = 3;
  Engine.ABBR_SINGLE = 4; // 只打聲母的單字扣分（避免亂湊）
  Engine.COLLOQ_WEIGHT = 0.5; // 只打聲母時，口語詞頻佔的比重
  Engine.EASY_REFUND = 4; // 口語常用單字（我、要、在…）只打聲母時不扣單字分
  Engine.MEDIAL_ABBR = 2; // 沒打聲調的 ㄧㄨㄩ 當簡拼（不是完整的音）時扣分
  // 「常不常見」的權重：1＝完全照統計機率；越小越以「跟前後文搭不搭」為主
  Engine.UNIGRAM_WEIGHT = 1;

  // ───────────────────────── 組字狀態機 ─────────────────────────
  // 處理按鍵 → 更新狀態 → 回傳要送出的文字。網頁和之後的 Windows 版共用。
  class Composer {
    constructor(engine, opts) {
      this.engine = engine;
      this.opts = Object.assign({ autoCommitAt: 24, pageSize: 9 }, opts || {});
      this.mode = 'zh';
      this.lastCommittedWord = '';
      this.justTyped = false; // 上一個鍵剛送出字（打完字緊接著按 Ctrl＋, 還是全形逗號）
      this.lastCommit = null; // 剛送出的那段（反悔重選：緊接著按 ↓ 叫回組字區）
      this.stats = { chars: 0, picks: 0, commits: 0, cleanCommits: 0 };
      this.daily = {}; // 打字週報：每天的統計（只存在這台電腦）
      // 這兩個不能放在 reset()（每次送字、按 Esc 都會呼叫，放進去常用符號和剪貼簿記錄就被清掉）
      this.symConfig = { order: [], favs: [], recent: [], last: '' };
      this.clips = [];  // 剪貼簿記錄：[{t: 文字, pin: 是否釘選}]，新的在前；釘選的存檔，沒釘的只留在記憶體
      this.reset();
    }

    reset() {
      this.syls = [];
      this.cursor = 0;
      this.pending = '';
      this.enDone = '';
      this.raw = ''; // 這個音按過的鍵（英文字母），用來認出直接打的英文（null＝對不上，不用）
      this.locks = [];
      this.cand = null; // { list, page, hi }
      this.symbol = null; // { tab, page, hi }
      this.picksThisRound = 0;
      this.result = { nodes: [], text: '' };
      this.reopened = ''; // 反悔叫回來的原文：按 Esc 原封不動放回去
    }

    // ── 打字週報：每天記幾個數字和常打的詞，只留最近 60 天 ──
    track(field, n) {
      const d = new Date();
      const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      let day = this.daily[key];
      if (!day) {
        day = this.daily[key] = { chars: 0, commits: 0, clean: 0, picks: 0, ai: 0, reopen: 0, rescue: 0, words: {} };
        const keys = Object.keys(this.daily).sort();
        while (keys.length > 60) delete this.daily[keys.shift()];
      }
      if (field === 'word') {
        day.words[n] = (day.words[n] || 0) + 1;
        const ws = Object.keys(day.words);
        if (ws.length > 400) for (const w of ws) if (day.words[w] < 2) delete day.words[w];
      } else day[field] = (day[field] || 0) + (n == null ? 1 : n);
    }

    // 最近 7 天跟再前 7 天比較
    weeklyReport(now) {
      const base = new Date(now || Date.now());
      const keyOf = (back) => { const d = new Date(base); d.setDate(d.getDate() - back); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
      const sum = (from, to) => {
        const t = { chars: 0, commits: 0, clean: 0, picks: 0, ai: 0, reopen: 0, rescue: 0, days: 0, words: {}, best: null };
        for (let b = from; b < to; b++) {
          const k = keyOf(b), d = this.daily[k];
          if (!d || !d.chars) continue;
          t.days++;
          for (const f of ['chars', 'commits', 'clean', 'picks', 'ai', 'reopen', 'rescue']) t[f] += d[f] || 0;
          for (const [w, c] of Object.entries(d.words || {})) t.words[w] = (t.words[w] || 0) + c;
          if (!t.best || d.chars > t.best.chars) t.best = { day: k, chars: d.chars };
        }
        t.top = Object.entries(t.words).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([w, c]) => ({ w, c }));
        delete t.words;
        return t;
      };
      return { week: sum(0, 7), last: sum(7, 14) };
    }

    get composing() { return this.syls.length > 0 || this.pending.length > 0; }

    recompute() {
      this.result = this.engine.convert(this.syls, { locks: this.symbolLock(this.syls, this.locks), leftWord: this.lastCommittedWord });
    }

    // 打注音本身：ㄏ空白 先顯示「ㄏ」，接著一個一個加空白（ㄠ空白、再按 3）會連成「ㄏㄠˇ」。
    // 整個組字區都是這種一個符號的音（lit）才這樣顯示；中間打了一般的字，就照平常組字
    symbolLock(syls, locks) {
      if (!syls.length) return locks;
      if (syls.every((x) => x.lit)) return locks.length ? locks : syls.map((x, i) => ({ s: i, e: i + 1, w: sylText(x) }));
      if (!this.opts.strict) return locks;
      // 簡拼要好幾個連在一起（ㄋㄏ → 你好）；夾在完整注音中間、單獨一個的聲母就是注音符號本身（ㄊ ㄎㄞ ㄊㄡˊ → ㄊ開頭）
      // 還在打的音不算（ㄉㄐ 打到一半先顯示字），選字窗還是可以選回「他」
      const abbr = (x) => x && x.tone === null && isAbbr(x.body);
      const extra = [];
      syls.forEach((x, i) => {
        if (x.pending || x.tone !== null || !isInitialOnly(x.body)) return;
        if (abbr(syls[i - 1]) || abbr(syls[i + 1])) return;
        if (locks.some((L) => L.s <= i && L.e > i)) return;
        extra.push({ s: i, e: i + 1, w: x.body });
      });
      return extra.length ? locks.concat(extra) : locks;
    }

    // 這個剛打完的音要不要當成注音符號本身：第一個必須是不能單獨成音的聲母（ㄏ空白），之後只要前面都是，一個符號的音都算
    isLiteral(body, tone, before) {
      if (!this.opts.strict || [...body].length !== 1 || !before.every((x) => x.lit)) return false;  // 不打聲調的打法要靠聲母簡拼，不適用
      return before.length > 0 || (tone === null && isInitialOnly(body));
    }

    // 畫面要顯示的內容：還在打的那個音也先當成「沒打聲調」轉成字，
    // 這樣只打聲母（ㄉㄐㄏ）時不用按 Enter 就看得到「大家好」，可以直接按 ↓ 選字。
    // 回傳 { nodes, cursor, pendingIndex }，pendingIndex 是還在打的那個音的位置（沒有就是 -1）
    view() {
      if (!this.pending) return { nodes: this.result.nodes, cursor: this.cursor, pendingIndex: -1 };
      const at = this.cursor;
      const syls = this.syls.slice();
      const body = this.orderedPending();
      if (this.rawShown()) syls.splice(at, 0, { body: this.raw, tone: '', punct: true });
      else syls.splice(at, 0, { body, tone: null, lit: this.isLiteral(body, null, this.syls), pending: true });
      const locks = this.locks.filter((L) => !(L.s < at && L.e > at)).map((L) => (L.s >= at ? { s: L.s + 1, e: L.e + 1, w: L.w } : L));
      const res = this.engine.convert(syls, { locks: this.symbolLock(syls, locks), leftWord: this.lastCommittedWord });
      return { nodes: res.nodes, cursor: at + 1, pendingIndex: at };
    }

    orderedPending() { return [...this.pending].sort((a, b) => slotOf(a) - slotOf(b)).join(''); }

    // ── Tab 預測 ──
    // 游標在最後、沒有在打的音時，看結尾的 2～6 個字是不是某些詞的開頭（結尾越長越優先）；
    // 回傳 [{ w: 整個詞, rest: 要補的字, r, p: 已經打的字數 }]，最多 MAX_PREDICT 個
    predictions() {
      if (this.mode !== 'zh' || this.pending || this.cand || this.symbol || this.cursor !== this.syls.length || this.syls.length < 2) return [];
      const chars = [...this.result.text];
      if (chars.length !== this.syls.length) return [];
      const index = this.engine.predictIndex();
      const out = [];
      const push = (x) => { if (out.length < Composer.MAX_PREDICT && !out.some((y) => y.rest === x.rest)) out.push(x); };
      // 1. 把詞補完（打「懂你」→ 注音）
      for (let p = Math.min(6, chars.length); p >= 2; p--) {
        if (this.syls.slice(-p).some((x) => x.punct)) continue;
        for (const hit of index.get(chars.slice(-p).join('')) || []) {
          push({ w: hit.w, rest: [...hit.w].slice(p).join(''), add: hit.r.split(' ').slice(p).join(' '), p });
        }
      }
      // 2. 下一個詞（打「不好」→ 意思、看、說、用…）
      const last = this.result.nodes[this.result.nodes.length - 1];
      if (last && !this.syls[this.syls.length - 1].punct) {
        for (const x of this.engine.nextWords(last.w)) push({ w: x.w, rest: x.w, add: x.r, p: 0 });
      }
      return out;
    }

    prediction() { return this.predictions()[0] || null; }

    // 按 Tab：只有一個預測就直接補上；有好幾個就打開選字窗讓你選
    tabPredict() {
      const preds = this.predictions();
      if (!preds.length) return false;
      if (preds.length === 1) return this.acceptPrediction(preds[0]);
      const n = this.syls.length;
      const list = preds.map((pred) => ({ s: n - pred.p, e: n, w: pred.rest, r: pred.add, pred }));
      this.cand = { list, more: [], page: 0, hi: 0, title: 'Tab 預測' };
      return true;
    }

    // 把預測的字補進組字區，整個詞鎖起來
    acceptPrediction(pred) {
      pred = pred || this.prediction();
      if (!pred) return false;
      const add = pred.add.split(' ');
      const start = this.syls.length - pred.p;
      for (const x of add) {
        const [body, tone] = splitTone(x);
        this.insertSyllable({ body, tone });
      }
      // 補完的詞整個鎖起來；下一個詞只鎖補上的部分
      this.locks = this.locks.filter((L) => L.e <= start);
      this.locks.push({ s: start, e: start + pred.p + add.length, w: pred.w });
      this.recompute();
      return true;
    }

    // ── 中英混打：中文模式直接打英文字 ──
    // 微軟打法一個音要按聲調或空白才結束，打 meeting 時有些鍵湊不出音會被擋掉或換掉（按過的鍵比注音多）。
    // 按空白（或 Enter、標點）結束時，按過的鍵是英文字、而且注音拼不出字，就放英文；
    // 注音也拼得出字（pm 也是 ㄩㄣ）就照注音，英文排進選字窗
    englishWord() {
      const w = this.raw;
      if (!this.opts.strict || !w || w.length < 2) return '';
      if (!this.engine.dict.en.has(w)) return this.unknownEnglish() ? w : '';
      const body = this.orderedPending();
      const typed = w.length > [...this.pending].length;
      const hasWord = (this.engine.dict.byReading.get(body) || []).some((e) => e.w !== body);
      // 前面緊接著數字或英文（3pm、iphone app）也當英文
      const prev = this.syls[this.cursor - 1];
      const afterLatin = prev && prev.punct && /^[0-9A-Za-z]$/.test(prev.body);
      return typed || !hasWord || afterLatin ? w : '';
    }

    // 打到一半就顯示英文：有鍵被擋掉／換掉，而且按過的鍵是某個英文字的開頭
    rawShown() {
      const w = this.raw;
      return !!(this.opts.strict && w && w.length > [...this.pending].length && (this.engine.dict.isEnglishPrefix(w) || this.unknownEnglish()));
    }

    // 單字表沒有的英文（tab）：三個字母以上、有母音，而且至少兩個鍵湊不出音被擋掉／換掉（打注音很少連錯兩次）
    unknownEnglish() {
      const w = this.raw;
      return !!(w && w.length >= 3 && /[aeiouy]/.test(w) && w.length - [...this.pending].length >= 2);
    }

    // 組字區、選字窗顯示的「還在打的音」
    pendingShown() { return this.rawShown() ? this.raw : this.orderedPending(); }

    // 記下這次按的鍵；湊不出音被擋掉的鍵，如果是在打英文字就不要嗶
    trackRaw(k, sym, fresh, out) {
      if (slotOf(sym) === 3 || !this.pending) { this.raw = ''; return; }
      if (fresh) this.raw = '';
      const ch = /^Key[A-Z]$/.test(k.code) ? k.code.slice(3).toLowerCase() : null;
      if (this.raw === null || !ch) { this.raw = null; return; }
      this.raw += ch;
      if (out.beep && this.engine.dict.isEnglishPrefix(this.raw)) delete out.beep;
    }

    // 把英文字放進組字區（一個字母一格，跟英文模式打的一樣）
    insertEnglish(w) {
      for (const ch of w) this.insertSyllable({ body: ch, tone: '', punct: true });
      this.enDone = w;
    }

    // 中文模式打完一個英文字（我想email）：英文跟前面的字直接送出，不留在組字區（不用再按 Enter 消掉底線）
    // 游標在句子中間（插進去的英文）就照舊留著
    flushEnglish(out) {
      const w = this.enDone;
      this.enDone = '';
      if (!w || this.pending || this.cand || this.symbol || this.cursor !== this.syls.length) return;
      this.commitAll(out);
      this.lastCommittedWord = w;
    }

    // 回傳 { handled, commit }
    handleKey(k) {
      this.lcKept = false;
      const out = this.handleKeyInner(k);
      this.flushEnglish(out);
      if (!MODIFIER_CODES.includes(k.code)) {
        this.justTyped = !!out.commit && this.mode === 'zh';
        if (!this.lcKept) this.lastCommit = null; // 中間按了別的鍵，就不能反悔了
      }
      return out;
    }

    // 緊接著按 ↓ 能不能把剛送出的那段叫回來
    canReopen() { return this.mode === 'zh' && !this.composing && !this.cand && !this.symbol && !!this.lastCommit; }

    // 反悔重選：剛送出的那段放回組字區（外殼照 out.replace 把畫面上那段換回有底線的組字區）
    reopenLast(out) {
      const lc = this.lastCommit;
      this.lastCommit = null;
      this.syls = lc.syls.map((x) => Object.assign({}, x));
      this.locks = lc.locks.map((L) => Object.assign({}, L));
      this.cursor = this.syls.length;
      this.lastCommittedWord = lc.leftWord;
      this.recompute();
      this.reopened = lc.text;
      out.replace = lc.text;
      out.handled = true;
      this.track('reopen');
      // 剛打的是一串數字（12500）：直接打開選字窗，裡面有 壹萬貳仟伍佰、12,500 這些寫法
      if (this.syls.every((x) => x.punct && /^[0-9]$/.test(x.body))) this.openCandidates();
    }

    // 沒在打字時直接送出的數字（數字鍵盤）：連續的記成一段，之後也能按 ↓ 叫回來換寫法
    notePlainDigit(p, out) {
      if (!/^[0-9]$/.test(p)) return;
      const lc = this.lastCommit && this.lastCommit.plain ? this.lastCommit : { plain: true, syls: [], locks: [], text: '', leftWord: this.lastCommittedWord };
      lc.syls.push({ body: p, tone: '', punct: true });
      lc.text += p;
      this.lastCommit = lc;
      this.lcKept = true;
    }

    // Ctrl＋標點要不要打全形符號：打字中，或剛送出字緊接著按（Ctrl＋/ 例外，留給程式註解）
    ctrlPunctTyping(k) {
      return this.composing || (this.mode === 'zh' && (k.code === 'Comma' || k.code === 'Period' || k.code === 'Quote')) || (this.justTyped && this.mode === 'zh' && k.code !== 'Slash');
    }

    handleKeyInner(k) {
      const out = { handled: false, commit: '' };
      const combo = (k.shift ? 'Shift+' : '') + k.code;

      if (k.ctrl || k.alt || k.meta) {
        if (this.symbol && !(k.ctrl && k.code === 'Space')) return this.handleSymbolKey(k, out);
        if (k.ctrl && k.code === 'Space') { this.toggleMode(out); out.handled = true; }
        // 反悔重選：剛送出緊接著按 Ctrl＋↓（單按 ↓ 留給程式，搜尋框、下拉選單才能往下選）
        else if (k.ctrl && !k.alt && !k.shift && k.code === 'ArrowDown' && this.canReopen()) this.reopenLast(out);
        else if (k.ctrl && !k.alt && !k.shift && k.code === 'Backquote' && !this.symbol) { this.symbolOpen(); out.handled = true; }  // Ctrl＋`：符號面板（單獨按 ` 就是打 `）
        else if (k.ctrl && !this.symbol && !this.cand && this.ctrlPunctTyping(k) && punctOf(k)) {
          // 打字中（或剛打完字）按 Ctrl＋標點打全形符號；其他時候不接，留給程式的快捷鍵（Ctrl＋/ 註解、Ctrl＋[ ] 縮排）
          this.typePunct(punctOf(k), out);
          out.handled = true;
        }
        return out;
      }

      if (this.symbol) return this.handleSymbolKey(k, out);
      if (this.cand) return this.handleCandKey(k, out);

      if (this.mode === 'en') {
        // 英文模式：沒在打字就交給程式；組字區有字就把英文接在後面，前面的中文之後還能選字
        if (!this.composing) return out;
        const ch = enCharOf(k);
        if (ch !== undefined) {
          this.insertSyllable({ body: ch, tone: '', punct: true });
          this.maybeAutoCommit(out);
          out.handled = true;
          return out;
        }
      } else {
        const sym = !k.shift && KEYMAP[k.code];
        if (sym) {
          // 英文字打完沒按空白就接著打注音（我想email給你）：按過的鍵已經是完整的英文字、
          // 再接這個鍵就不可能是英文字了，英文字就到這裡，這個鍵開始下一個字
          const ch = /^Key[A-Z]$/.test(k.code) ? k.code.slice(3).toLowerCase() : '';
          if (this.pending && this.raw && this.engine.dict.en.has(this.raw) && this.englishWord() &&
              (ch ? !this.engine.dict.isEnglishPrefix(this.raw + ch) : slotOf(sym) !== 3)) {
            const w = this.raw;
            this.pending = '';
            this.raw = '';
            this.insertEnglish(w);
            this.flushEnglish(out);
          }
          const fresh = !this.pending;
          this.typeSymbol(sym, out);
          this.trackRaw(k, sym, fresh, out);
          out.handled = true;
          return out;
        }

        if (punctOf(k)) {
          // 還沒打任何字時，不按 Ctrl/Shift 的 ' [ ] 是半形（打字中才是 、「」）
          const half = !this.composing && !k.ctrl && !k.shift && EN_PLAIN[k.code];
          this.typePunct(half || punctOf(k), out);
          out.handled = true;
          return out;
        }

        if ((k.shift && /^Key[A-Z]$/.test(k.code)) || /^Numpad\d$/.test(k.code)) {
          // Shift＋字母打大寫英文、數字鍵盤打數字：組字區有字就接在後面（前面的字還能選），沒有就直接送出
          this.typePunct(enCharOf(k), out);
          out.handled = true;
          return out;
        }
      }

      switch (k.code) {
        case 'Space':
          out.handled = true;
          // 打到一半按空白是一聲；組字區有字時空白放進組字區（不送出，要送出按 Enter），沒在打字時直接打出空白
          if (this.pending) this.finishSyllable('');
          else if (this.composing) this.typePunct(' ', out);
          else out.commit += ' ';
          break;
        case 'Enter':
        case 'NumpadEnter':
          if (!this.composing) break;
          this.commitAll(out);
          out.handled = true;
          break;
        case 'Backspace':
          if (!this.composing) break;
          out.handled = true;
          // 照注音的排法從後面刪（先打 ㄧㄠ 再打 ㄉ，顯示 ㄉㄧㄠ，刪的是 ㄠ）
          if (this.pending && this.rawShown()) this.replayRaw(this.raw.slice(0, -1));
          else if (this.pending) { this.pending = this.orderedPending().slice(0, -1); this.raw = null; }
          else if (this.cursor > 0) this.removeSyllable(this.cursor - 1);
          break;
        case 'Delete':
          if (!this.composing) break;
          out.handled = true;
          if (!this.pending && this.cursor < this.syls.length) this.removeSyllable(this.cursor);
          break;
        case 'Escape':
          if (!this.composing) break;
          out.handled = true;
          if (this.pending) { this.pending = ''; this.raw = ''; }
          else if (this.reopened) { out.commit += this.reopened; this.reset(); } // 反悔叫回來又不改：原文放回去
          else this.reset();
          break;
        case 'ArrowLeft':
          if (!this.composing) break;
          out.handled = true;
          this.flushPending();
          this.cursor = Math.max(0, this.cursor - 1);
          break;
        case 'ArrowRight':
          if (!this.composing) break;
          out.handled = true;
          this.flushPending();
          this.cursor = Math.min(this.syls.length, this.cursor + 1);
          break;
        case 'Home':
          if (!this.composing) break;
          out.handled = true; this.flushPending(); this.cursor = 0;
          break;
        case 'End':
          if (!this.composing) break;
          out.handled = true; this.flushPending(); this.cursor = this.syls.length;
          break;
        case 'ArrowDown':
          if (!this.composing) break;
          out.handled = true;
          this.flushPending();
          this.openCandidates();
          break;
        case 'ArrowUp':
          if (this.composing) out.handled = true;
          break;
        case 'Tab':
          // 有預測（灰字提示）就補上；沒有就跟其他按鍵一樣
          if (!k.shift && this.tabPredict()) { out.handled = true; break; }
          // falls through
        default:
          // 其他按鍵（例如 Tab）：先把組字區送出，再交給原本的行為
          if (this.composing && !k.shift && k.code !== 'ShiftLeft' && k.code !== 'ShiftRight') {
            this.commitAll(out);
          }
      }
      return out;
    }

    // 標點：放進組字區（跟微軟注音一樣有底線，前面的字之後還能選），按 Enter 才送出
    // 沒在打字時打半形符號（Shift＋數字的 !@#、大寫英文、數字鍵盤）不開組字區，直接送出
    typePunct(p, out) {
      if (!this.composing && /^[\x21-\x7e]$/.test(p)) { out.commit += p; if (this.mode === 'zh') this.notePlainDigit(p, out); return; }
      this.flushPending();
      this.insertSyllable({ body: p, tone: '', punct: true });
      this.maybeAutoCommit(out);
    }

    typeSymbol(sym, out) {
      const slot = slotOf(sym);
      if (slot === 3) {
        if (this.pending) { this.finishSyllable(sym); return; }
        // 沒有正在打的音，就幫前一個沒聲調的音補上聲調
        const prev = this.syls[this.cursor - 1];
        if (prev && prev.punct) {
          this.commitAll(out);
          out.commit += sym;
        } else if (prev && (prev.tone === null || (prev.lit && prev.tone === ''))) {
          prev.tone = sym;
          delete prev.loose;
          this.dropLocksTouching(this.cursor - 1, this.cursor);
          this.recompute();
        } else if (prev && prev.tone === '' && this.opts.strict) {
          // 空白鍵打完的字再按聲調鍵：把這個字換成注音本身（ㄨㄛ空白 3 → ㄨㄛˇ）
          prev.tone = sym;
          delete prev.loose;
          this.dropLocksTouching(this.cursor - 1, this.cursor);
          this.locks.push({ s: this.cursor - 1, e: this.cursor, w: prev.body + sym });
          this.recompute();
        } else if (prev && this.opts.strict) {
          // 已經打好聲調的字後面再按聲調鍵：送出組字區，接著打出聲調符號（我ˇ）
          this.commitAll(out);
          out.commit += sym;
        } else if (!this.syls.length) {
          out.commit += sym;  // 沒在打字時單按聲調鍵：直接打出聲調符號（跟微軟注音一樣；數字用右邊數字鍵盤）
        }
        return;
      }
      // 前一個字打成沒有這個音（ㄍㄛˋ），接著補的符號放進去湊得出國語的音，就是在補打漏掉的符號：
      // 拿掉聲調變回還沒打完的 ㄍㄨㄛ，聲調重新打
      if (!this.pending && this.repairPrev(sym)) return;
      // 微軟打法：一個音要按聲調或空白鍵才結束，打到同一個位置（聲母、介音、韻母）的符號就換掉原本的，
      // 所以 ㄊㄨㄢ 再按 ㄍ 會變 ㄍㄨㄢ，先打 ㄜ 再打 ㄇ 也會排成 ㄇㄜ
      // 換上去之後湊不出國語的音（ㄈㄦ）就不收這個符號，回報 beep 讓外殼發出提示音
      if (this.opts.strict) {
        const next = [...this.pending].filter((c) => slotOf(c) !== slot).join('') + sym;
        if (!this.engine.dict.canFormSyllable(next)) { out.beep = true; return; }
        this.pending = next;
        this.maybeAutoCommit(out);
        return;
      }
      // 新的符號放不進目前的音（例如連打兩個聲母），就把目前的音當成沒聲調送進組字區
      // 放得進、但拼起來不是國語會有的音（ㄗ＋ㄧ、ㄅ＋ㄩ），也一樣：前一個當簡拼，新的符號開始下一個字
      const filled = [...this.pending].map(slotOf);
      const joined = [...this.pending + sym].sort((a, b) => slotOf(a) - slotOf(b)).join('');
      if (filled.some((s) => s >= slot) || (this.pending && !this.engine.dict.isSyllablePrefix(joined))) this.finishSyllable(null);
      this.pending += sym;
      this.maybeAutoCommit(out);
    }

    repairPrev(sym) {
      if (this.replaying) return false;
      const prev = this.syls[this.cursor - 1];
      if (!prev || prev.punct || prev.tone === null) return false;
      const has = (body) => (this.engine.dict.byReading.get(body + prev.tone) || []).some((e) => e.w !== body + prev.tone);
      if (has(prev.body)) return false;
      const body = [...prev.body].filter((c) => slotOf(c) !== slotOf(sym)).concat(sym).sort((a, b) => slotOf(a) - slotOf(b)).join('');
      if (!this.engine.dict.canFormSyllable(body)) return false;
      this.removeSyllable(this.cursor - 1);
      this.pending = body;
      return true;
    }

    finishSyllable(tone) {
      if (!this.pending) return;
      const en = tone === '' || tone === null ? this.englishWord() : '';
      if (en) {
        this.pending = '';
        this.raw = '';
        this.insertEnglish(en);
        return;
      }
      const alt = tone === '' && this.raw && this.engine.dict.en.has(this.raw) ? this.raw : '';
      this.raw = '';
      const body = this.orderedPending();
      // 只打聲母再按空白鍵：ㄓ、ㄗ 這類本身就是一個音的照一聲處理（知、資），
      // ㄉ、ㄐ、ㄏ 這類不能單獨成音的就當成聲母縮寫，結束這個音但保留組字區讓你選字
      // （詞庫把注音符號本身也收成字，例如「ㄏ」，所以要排除掉）
      if (tone === '' && isInitialOnly(body) && !(this.engine.dict.byReading.get(body) || []).some((e) => e.w !== body)) tone = null;
      // 空白鍵的一聲是「優先一聲」，其他聲調也可能（例如 ㄩ空白 也能配到「魚」）；
      // 微軟打法聲調是自己按的，一聲就只配一聲（ㄒㄧㄢ空白 不會出現 現在）
      const syl = tone === '' && !this.opts.strict ? { body, tone, loose: true } : { body, tone };
      if (this.isLiteral(body, tone, this.syls)) syl.lit = true;
      if (alt) syl.en = alt; // 也可能是英文（pm）：選字窗裡列出來
      this.insertSyllable(syl);
      this.pending = '';
    }

    flushPending() { if (this.pending) this.finishSyllable(null); }

    // 打英文打到一半按 Backspace：照剩下的鍵重打一次這個音
    replayRaw(raw) {
      this.pending = '';
      this.replaying = true;
      const codes = {};
      for (const [code, sym] of Object.entries(KEYMAP)) if (/^Key/.test(code)) codes[code.slice(3).toLowerCase()] = sym;
      for (const ch of raw) if (codes[ch]) this.typeSymbol(codes[ch], { commit: '' });
      this.replaying = false;
      this.raw = this.pending ? raw : '';
    }

    insertSyllable(syl) {
      const at = this.cursor;
      this.locks = this.locks.filter((L) => !(L.s < at && L.e > at)).map((L) => (L.s >= at ? { s: L.s + 1, e: L.e + 1, w: L.w } : L));
      this.syls.splice(at, 0, syl);
      this.cursor = at + 1;
      this.recompute();
    }

    removeSyllable(idx) {
      this.locks = this.locks.filter((L) => !(L.s <= idx && L.e > idx)).map((L) => (L.s > idx ? { s: L.s - 1, e: L.e - 1, w: L.w } : L));
      this.syls.splice(idx, 1);
      if (this.cursor > idx) this.cursor--;
      this.recompute();
    }

    dropLocksTouching(s, e) { this.locks = this.locks.filter((L) => !(L.s < e && L.e > s)); }

    maybeAutoCommit(out) {
      // 組字區太長就把最前面的詞先送出，跟一般輸入法一樣
      while (this.syls.length >= this.opts.autoCommitAt && this.result.nodes.length > 1) {
        const first = this.result.nodes[0];
        this.engine.user.learn([first], this.lastCommittedWord);
        this.countStats(first.e - first.s, first.picked ? 1 : 0, false);
        out.commit += first.w;
        this.lastCommittedWord = first.w;
        const len = first.e - first.s;
        this.syls.splice(0, len);
        this.cursor = Math.max(0, this.cursor - len);
        this.locks = this.locks.filter((L) => L.s >= len).map((L) => ({ s: L.s - len, e: L.e - len, w: L.w }));
        this.recompute();
      }
    }

    commitAll(out) {
      this.flushPending();
      if (!this.syls.length) { this.reset(); return; }
      const res = this.result;
      // 注音符號本身（ㄏ、ㄏㄠˇ）不當成用字習慣學起來
      const learnable = res.nodes.filter((nd) => !/[ㄅ-ㄩˊˇˋ˙]/.test(nd.w) && !this.syls[nd.s].punct);
      if (learnable.length) this.engine.user.learn(learnable, this.lastCommittedWord);
      this.countStats(this.syls.length, this.picksThisRound, true);
      this.lastSubmission = { reading: formatReading(this.syls), text: res.text, picks: this.picksThisRound };
      out.commit += res.text;
      // 週報：送出幾個字、一次就對幾次、常打的詞（兩個字以上的中文詞）
      this.track('chars', this.syls.filter((x) => !x.punct).length);
      this.track('commits');
      if (!this.picksThisRound) this.track('clean');
      for (const nd of learnable) if (/^[一-鿿]{2,}$/.test(nd.w)) this.track('word', nd.w);
      const lc = { syls: this.syls.map((x) => Object.assign({}, x)), locks: this.locks.map((L) => Object.assign({}, L)), text: res.text, leftWord: this.lastCommittedWord };
      const last = res.nodes[res.nodes.length - 1];
      this.lastCommittedWord = last ? last.w : '';
      this.reset();
      this.lastCommit = lc;
      this.lcKept = true;
    }

    countStats(chars, picks, isRound) {
      this.stats.chars += chars;
      if (isRound) {
        this.stats.commits++;
        if (!picks) this.stats.cleanCommits++;
      }
    }

    // 切換中英不送出組字區，英文接在後面，最後按 Enter 一起送出。
    // 打到一半還沒打聲調的注音丟掉：通常是想打英文卻打成注音（打 apple 變成ㄇㄣ），切英文時順便清掉
    toggleMode(out) {
      this.pending = '';
      this.cand = null;
      this.symbol = null;
      this.mode = this.mode === 'zh' ? 'en' : 'zh';
      this.justTyped = false;
      this.lastCommit = null;
    }

    // 忘了切中文、用英文打出注音的按鍵（2284ru8 → ㄉㄚˋ ㄐㄧㄚ…）：在沒打字時用中文重打一次。
    // 每個鍵都要拼得出音、至少兩個字、三分之一以上的字有按聲調鍵，才算是打錯模式（真的英文很少這樣）；不像就還原、回傳 false
    // force：使用者自己要求（連按兩下 Shift），只要每個鍵都拼得出音就換，不看像不像
    retypeAsZhuyin(keys, force) {
      if (this.composing || !keys.length) return false;
      const mode = this.mode;
      this.mode = 'zh';
      let ok = true;
      for (const k of keys) {
        const o = this.handleKey(k);
        if (o.commit || o.beep || this.cand || this.symbol) { ok = false; break; }
      }
      this.flushPending();
      // 有按聲調鍵（3 4 6 7）的字；空白鍵的一聲不算，英文字後面本來就常打空白（pp空白 不能變成「恩」）
      const toned = this.syls.filter((x) => x.tone && 'ˊˇˋ˙'.includes(x.tone)).length;
      ok = ok && this.syls.length > 0 && (force || (toned >= 2 && toned * 3 >= this.syls.length) || (toned === 0 && this.syls.length >= 2 && this.syls.every((x) => x.tone === '' && x.body.length >= 3))) &&
        !this.syls.some((x) => x.punct || x.lit) && !this.result.nodes.some((n) => n.fallback);
      if (!ok) { this.reset(); this.mode = mode; }
      return ok;
    }

    // ── 選字窗 ──
    openCandidates() {
      if (!this.syls.length) return;
      let list = this.engine.candidatesAt(this.syls, this.cursor);
      if (!list.length) return;
      // 目前結果用的那個詞排第一個高亮，方便看出現在選的是什麼
      const cur = this.result.nodes.find((n) => list.some((c) => c.s === n.s && c.e === n.e));
      // 很少見的字（醟）不放在一般選字窗，按 → 全部展開才排在最後面
      const more = list.filter((c) => c.rare && !(cur && c.s === cur.s && c.e === cur.e && c.w === cur.w));
      if (more.length) list = list.filter((c) => !more.includes(c));
      const at = cur ? list.findIndex((c) => c.s === cur.s && c.e === cur.e && c.w === cur.w) : -1;
      if (at > 0) list.unshift(list.splice(at, 1)[0]);
      // 注音本身固定在第一頁最後一個，被往後擠一格就移回來
      if (at > 8 && list[9] && list[9].bpmf) list.splice(8, 0, list.splice(9, 1)[0]);
      this.cand = { list, more, page: 0, hi: 0 };
    }

    candPage() {
      const ps = this.opts.pageSize;
      const { list, page } = this.cand;
      return list.slice(page * ps, page * ps + ps);
    }

    selectCandidate(c) {
      if (c.pred) { this.cand = null; this.acceptPrediction(c.pred); return; }
      if (c.lit) {
        // 選了日期、數字的寫法：那幾個音換成這串字（當符號放著，不會被學成詞）
        const extra = [...c.w].length - (c.e - c.s);
        this.locks = this.locks.filter((L) => !(L.s < c.e && L.e > c.s)).map((L) => (L.s >= c.e ? { s: L.s + extra, e: L.e + extra, w: L.w } : L));
        this.syls.splice(c.s, c.e - c.s, ...[...c.w].map((ch) => ({ body: ch, tone: '', punct: true })));
        if (this.cursor > c.s) this.cursor = Math.max(c.s, this.cursor + extra);
        if (this.cursor > this.syls.length) this.cursor = this.syls.length;
        this.cand = null;
        this.recompute();
        return;
      }
      if (c.en) {
        // 選了英文：把這個音換成英文字母
        const extra = c.w.length - 1;
        this.locks = this.locks.filter((L) => !(L.s < c.e && L.e > c.s)).map((L) => (L.s >= c.e ? { s: L.s + extra, e: L.e + extra, w: L.w } : L));
        this.syls.splice(c.s, 1, ...[...c.w].map((ch) => ({ body: ch, tone: '', punct: true })));
        if (this.cursor > c.s) this.cursor += extra;
        this.cand = null;
        this.recompute();
        return;
      }
      this.locks = this.locks.filter((L) => !(L.s < c.e && L.e > c.s));
      this.locks.push({ s: c.s, e: c.e, w: c.w });
      this.picksThisRound++;
      this.stats.picks++;
      this.track('picks');
      this.cand = null;
      if (this.cursor < this.syls.length) this.cursor = c.e;
      this.recompute();
    }

    handleCandKey(k, out) {
      out.handled = true;
      const ps = this.opts.pageSize;
      const c = this.cand;
      if (c.expanded) return this.handleGridKey(k, out);
      // Tab 預測的清單：再按一次 Tab 選高亮的那個
      if (k.code === 'Tab' && c.title === 'Tab 預測') { this.selectCandidate(c.list[c.hi]); return out; }
      const pages = Math.ceil(c.list.length / ps);
      const digit = /^(Digit|Numpad)([1-9])$/.exec(k.code);
      if (digit && !k.shift) {
        const item = this.candPage()[Number(digit[2]) - 1];
        if (item) this.selectCandidate(item);
        return out;
      }
      switch (k.code) {
        case 'Escape': this.cand = null; break;
        case 'Enter': case 'NumpadEnter': this.selectCandidate(c.list[c.hi]); break;
        case 'ArrowRight':
          // 按右鍵把全部候選字攤開成表格，不用一頁一頁翻
          if (c.more.length) { c.list = c.list.concat(c.more); c.more = []; }
          if (c.list.length > ps) { c.expanded = true; this.scrollGrid(); }
          break;
        case 'ArrowDown': c.hi = Math.min(c.list.length - 1, c.hi + 1); c.page = Math.floor(c.hi / ps); break;
        case 'ArrowUp': c.hi = Math.max(0, c.hi - 1); c.page = Math.floor(c.hi / ps); break;
        case 'Space': case 'PageDown':
          c.page = (c.page + 1) % pages; c.hi = c.page * ps; break;
        case 'PageUp': case 'ArrowLeft':
          c.page = (c.page - 1 + pages) % pages; c.hi = c.page * ps; break;
        default: {
          // 直接繼續打注音：關掉選字窗並把這個鍵當成新的輸入
          this.cand = null;
          return this.handleKey(k);
        }
      }
      return out;
    }

    // 攤開的候選字表：直的一行 GRID_PER_COL 個，滿了往右再開一行，一次顯示 GRID_COLS 行；
    // ← → 換行、↑ ↓ 在這一行裡移動、數字 1～9（0 是第 10 個）選高亮那一行的字、空白往右翻、Esc 收回成一般選字窗
    candGrid() {
      const c = this.cand, per = Composer.GRID_PER_COL;
      const totalCols = Math.ceil(c.list.length / per);
      const items = c.list.slice(c.left * per, (c.left + Composer.GRID_COLS) * per);
      return { per, totalCols, left: c.left, hiCol: Math.floor(c.hi / per), items };
    }

    scrollGrid() {
      const c = this.cand, per = Composer.GRID_PER_COL, V = Composer.GRID_COLS;
      const col = Math.floor(c.hi / per);
      if (c.left === undefined) c.left = 0;
      if (col < c.left) c.left = col;
      if (col >= c.left + V) c.left = col - V + 1;
    }

    handleGridKey(k, out) {
      const c = this.cand, per = Composer.GRID_PER_COL, last = c.list.length - 1;
      const col = Math.floor(c.hi / per);
      const digit = /^(Digit|Numpad)([0-9])$/.exec(k.code);
      if (digit && !k.shift) {
        const n = Number(digit[2]);
        const item = n > 0 && n <= per && c.list[col * per + n - 1];
        if (item) this.selectCandidate(item);
        return out;
      }
      switch (k.code) {
        case 'Escape': c.expanded = false; c.left = undefined; c.page = Math.floor(c.hi / this.opts.pageSize); return out;
        case 'Enter': case 'NumpadEnter': this.selectCandidate(c.list[c.hi]); return out;
        case 'ArrowRight': if ((col + 1) * per <= last) c.hi = Math.min(last, c.hi + per); break;
        case 'ArrowLeft': if (col > 0) c.hi -= per; break;
        case 'ArrowDown': if (c.hi % per < per - 1 && c.hi < last) c.hi++; break;
        case 'ArrowUp': if (c.hi % per > 0) c.hi--; break;
        case 'Space': case 'PageDown': c.hi = Math.min(last, c.hi + per * Composer.GRID_COLS); break;
        case 'PageUp': c.hi = Math.max(0, c.hi - per * Composer.GRID_COLS); break;
        default:
          this.cand = null;
          return this.handleKey(k);
      }
      this.scrollGrid();
      return out;
    }

    // ── 符號面板：一頁一頁的符號，分頁可以調順序，「常用」放自己的符號 ──
    // symConfig 存在使用者資料裡：{ order: 分頁順序, favs: 常用的符號, last: 上次停在哪一頁 }
    symbolTabs() {
      const cfg = this.symConfig;
      const ids = (cfg.order || []).filter((id) => SYMBOL_ORDER.includes(id));
      SYMBOL_ORDER.forEach((id, n) => {
        if (ids.includes(id)) return;
        const prev = n > 0 ? ids.indexOf(SYMBOL_ORDER[n - 1]) : -1;  // 新分頁放在預設順序的前一頁後面
        ids.splice(prev + 1, 0, id);
      });
      return ids.map((id) => {
        const t = SYMBOL_TABS.find((x) => x.id === id);
        return id === 'clip' ? Object.assign({}, t, { items: this.clipList().map((c) => c.t) }) : id === 'fav' ? Object.assign({}, t, { items: cfg.favs || [] }) : id === 'recent' ? Object.assign({}, t, { items: cfg.recent || [] }) : t;
      });
    }

    symbolOpen() {
      const tabs = this.symbolTabs();
      let i = tabs.findIndex((t) => t.id === this.symConfig.last);
      if (i < 0 || !tabs[i].items.length) i = Math.max(0, tabs.findIndex((t) => t.items.length));
      this.symbol = { tab: i, page: 0, hi: 0 };
    }

    symbolTab() { return this.symbolTabs()[this.symbol.tab]; }

    // 這一頁的樣子：幾欄幾列
    // 使用者可以拖視窗右下角調大小：三種格子（符號／顏文字／剪貼簿）各自記著自己的欄數、列數
    symbolKind() { const t = this.symbolTab(); return t.kbd ? 'kbd' : t.wide ? 'wide' : t.clip ? 'clip' : 'grid'; }

    symbolLayout() {
      const kind = this.symbolKind();
      if (kind === 'kbd') return { cols: 12, rows: 4, per: 48, bcols: 12, brows: 4 };
      const base = kind === 'wide' ? [3, 6] : kind === 'clip' ? [3, 5] : [SYMBOL_PAGE.cols, SYMBOL_PAGE.rows];  // 顏文字比較長、剪貼簿一個方塊一筆
      const lim = kind === 'grid' ? [base[0], 30, 2, 16] : [base[0], 8, 2, 14];  // 欄數下限（不能比原本窄，不然上面的分頁和下面的按鈕放不下）、上限、列數下限、上限
      const sz = (this.symConfig.size || {})[kind] || base;
      const cols = Math.max(lim[0], Math.min(lim[1], Math.round(sz[0]) || base[0])), rows = Math.max(lim[2], Math.min(lim[3], Math.round(sz[1]) || base[1]));
      return { cols, rows, per: cols * rows, bcols: base[0], brows: base[1] };
    }

    // 外殼拖了視窗右下角：把目前這種格子改成 cols × rows，頁碼跟著換算（原本第一個看到的還是看得到）
    symbolResize(cols, rows) {
      const kind = this.symbolKind();
      if (kind === 'kbd' || !this.symbol) return;
      const old = this.symbolLayout(), first = this.symbol.page * old.per;
      this.symConfig.size = Object.assign({}, this.symConfig.size, { [kind]: [Number(cols) || old.cols, Number(rows) || old.rows] });
      const lay = this.symbolLayout();
      this.symConfig.size[kind] = [lay.cols, lay.rows];  // 存的是夾過上下限之後的
      this.symbol.page = Math.min(Math.floor(first / lay.per), this.symbolPages() - 1);
      this.symbol.hi = Math.min(this.symbol.hi, Math.max(0, this.symbolPage().length - 1));
      this.symConfig.changed = true;
    }

    symbolPages() { return Math.max(1, Math.ceil(this.symbolTab().items.length / this.symbolLayout().per)); }

    symbolPage() {
      const s = this.symbol, per = this.symbolLayout().per;
      return this.symbolTab().items.slice(s.page * per, s.page * per + per);
    }

    symbolLabels() {
      if (this.symbolTab().clip) {
        const list = this.clipList(), per = this.symbolLayout().per, base = this.symbol.page * per;
        return this.symbolPage().map((t, i) => { const one = t.replace(/\s+/g, ' ').trim(), cut = [...one]; return (list[base + i] && list[base + i].pin ? '★ ' : '') + (cut.length > 40 ? cut.slice(0, 40).join('') + '…' : one); });
      }
      return this.symbolPage().map((ch) => SYMBOL_LABELS[ch] || ch);
    }

    // ── 剪貼簿記錄（Ctrl＋C 過的東西）：釘選的排最前面、清空時不會被刪 ──
    clipList() { return this.clips.filter((c) => c.pin).concat(this.clips.filter((c) => !c.pin)); }

    clipAdd(text) {
      if (typeof text !== 'string' || !text.trim() || text.length > 2000) return;
      const at = this.clips.findIndex((c) => c.t === text);
      let pin = false;
      if (at >= 0) { pin = this.clips[at].pin; this.clips.splice(at, 1); }
      this.clips.unshift({ t: text, pin });
      let n = 0;
      this.clips = this.clips.filter((c) => c.pin || ++n <= 50);  // 沒釘選的最多留 50 筆
      if (pin) this.symConfig.changed = true;
    }

    // 貼過（或再複製）的移到最前面
    clipTouch(text) {
      const at = this.clips.findIndex((c) => c.t === text);
      if (at <= 0) return;
      const [c] = this.clips.splice(at, 1);
      this.clips.unshift(c);
      if (c.pin) this.symConfig.changed = true;
    }

    // 拖曳排順序：整份清單的第 from 個拖到第 to 個（可以跨頁）
    clipMove(from, to) {
      if (this.symbol.sel) return;
      const list = this.clipList(), per = this.symbolLayout().per;
      const a = from, b = to;
      if (a === b || a < 0 || b < 0 || a >= list.length || b >= list.length) return;
      const [c] = list.splice(a, 1);
      list.splice(b, 0, c);
      this.clips = list;
      this.symConfig.changed = true;
      this.symbol.page = Math.floor(to / per);
      this.symbol.hi = to % per;
    }

    // 釘選／取消釘選這頁第 i 筆
    clipTogglePin(i) {
      const text = this.symbolPage()[i];
      const c = this.clips.find((x) => x.t === text);
      if (!c) return;
      c.pin = !c.pin;
      this.symConfig.changed = true;
      const max = Math.max(0, this.symbolPages() - 1);
      if (this.symbol.page > max) this.symbol.page = max;
    }

    // 刪這頁第 i 筆：沒釘選的直接刪，釘選的先問（s.confirm 有值＝正在等確認）
    clipDeleteAt(i) {
      const s = this.symbol, text = this.symbolPage()[i];
      if (text === undefined) return;
      const c = this.clips.find((x) => x.t === text);
      if (!c) return;
      if (c.pin) { s.confirm = text; return; }
      this.clips = this.clips.filter((x) => x !== c);
      this.symConfig.changed = true;
      const max = Math.max(0, this.symbolPages() - 1);
      if (s.page > max) s.page = max;
      s.hi = Math.min(s.hi, Math.max(0, this.symbolPage().length - 1));
    }

    clipDeleteConfirmed() {
      const s = this.symbol, text = s.confirm;
      s.confirm = null;
      if (!text) return;
      this.clips = this.clips.filter((x) => x.t !== text);
      this.symConfig.changed = true;
      const max = Math.max(0, this.symbolPages() - 1);
      if (s.page > max) s.page = max;
      s.hi = Math.min(s.hi, Math.max(0, this.symbolPage().length - 1));
    }

    // 清空：沒釘選的全部刪掉
    clipClear() {
      this.clips = this.clips.filter((c) => c.pin);
      this.symConfig.changed = true;
      if (this.symbol) { this.symbol.page = 0; this.symbol.hi = 0; }
    }

    // 面板下面的特別按鈕：常用＝把剛複製的東西加進常用；剪貼簿＝清空
    symbolExtra(i = 0) {
      const tab = this.symbolTab(), s = this.symbol;
      if (s.confirm) { if (i === 0) this.clipDeleteConfirmed(); else s.confirm = null; return; }
      if (tab.clip && s.sel) {  // 選取模式：全選／刪除所選／取消
        if (i === 0) this.clipSelAll();
        else if (i === 1) this.clipSelAll(true);
        else if (i === 2) this.clipSelPin();
        else if (i === 3) this.clipSelDelete();
        else s.sel = null;
        return;
      }
      if (tab.clip) { this.clipClear(); return; }
      if (tab.id === 'fav') {
        const t = this.clips.length ? this.clips[0].t : '';
        const one = t.replace(/\s+/g, ' ').trim();
        const favs = this.symConfig.favs = this.symConfig.favs || [];
        if (one && one.length <= 20 && !favs.includes(one) && favs.length < 200) { favs.push(one); this.symConfig.changed = true; }
      }
    }

    symbolExtras() {
      const tab = this.symbolTab(), s = this.symbol;
      if (s.confirm) return ['刪除(Enter)', '取消(Esc)'];
      if (tab.clip && s.sel) { const n = s.sel.length, allPin = n > 0 && this.clips.filter((c) => s.sel.includes(c.t)).every((c) => c.pin); return ['全選', '不含★', `${allPin ? '取消★' : '★釘選'}(${n})`, `刪除(${n})`, '取消']; }
      return tab.clip ? ['清空（不含釘選）'] : tab.id === 'fav' ? ['＋加入剛複製的'] : [];
    }

    // ── 剪貼簿的選取模式（長按某一筆進入）：勾選多筆一起刪除 ──
    clipSelStart(i) {
      const t = this.symbolPage()[i];
      if (t === undefined || !this.symbolTab().clip) return;
      this.symbol.sel = [t];
    }

    clipSelToggle(i) {
      const t = this.symbolPage()[i], s = this.symbol;
      if (t === undefined || !s.sel) return;
      const at = s.sel.indexOf(t);
      if (at >= 0) s.sel.splice(at, 1); else s.sel.push(t);
    }

    clipSelAll(skipPinned) {
      const s = this.symbol, all = this.clipList().filter((c) => !(skipPinned && c.pin)).map((c) => c.t);
      s.sel = s.sel && s.sel.length === all.length ? [] : all;  // 已經全選了，再按一次就全部取消
    }

    // 把勾選的全部釘選；如果勾的本來就全是釘選的，就改成全部取消釘選
    clipSelPin() {
      const s = this.symbol;
      if (!s.sel || !s.sel.length) return;
      const hit = this.clips.filter((c) => s.sel.includes(c.t)), to = !hit.every((c) => c.pin);
      hit.forEach((c) => { c.pin = to; });
      s.sel = null;
      this.symConfig.changed = true;
      const max = Math.max(0, this.symbolPages() - 1);
      if (s.page > max) s.page = max;
      s.hi = Math.min(s.hi, Math.max(0, this.symbolPage().length - 1));
    }

    clipSelDelete() {
      const s = this.symbol;
      if (!s.sel || !s.sel.length) { s.sel = null; return; }
      this.clips = this.clips.filter((c) => !s.sel.includes(c.t));
      s.sel = null;
      this.symConfig.changed = true;
      const max = Math.max(0, this.symbolPages() - 1);
      if (s.page > max) s.page = max;
      s.hi = Math.min(s.hi, Math.max(0, this.symbolPage().length - 1));
    }

    // 外殼要畫的：所有分頁的名字、現在是哪一頁、這頁的符號
    symbolView() {
      const s = this.symbol, lay = this.symbolLayout(), tab = this.symbolTab();
      return { tabs: this.symbolTabs().map((t) => t.name), tab: s.tab, items: tab.kbd ? tab.items : this.symbolLabels(), cols: lay.cols, rows: lay.rows, bcols: lay.bcols, brows: lay.brows, hi: tab.kbd ? -1 : s.hi, page: s.page, pages: this.symbolPages(), kbd: !!tab.kbd, wide: !!tab.wide, clip: !!tab.clip, selMode: !!s.sel, confirm: !!s.confirm, selected: tab.clip ? this.symbolPage().map((t) => !!(s.sel && s.sel.includes(t))) : [], extras: this.symbolExtras(), fav: tab.id === 'fav', recent: tab.id === 'recent', title: tab.name };
    }

    symbolSetTab(i) {
      if (this.symbol) this.symbol.confirm = null;
      const n = this.symbolTabs().length;
      this.symbol.tab = ((i % n) + n) % n;
      this.symbol.page = 0; this.symbol.hi = 0;
      this.symConfig.last = this.symbolTab().id;
    }

    // 把第 from 個分頁拖到第 to 個位置（滑鼠拖曳分頁），目前選的分頁跟著它走
    symbolMoveTab(from, to) {
      const tabs = this.symbolTabs().map((t) => t.id), n = tabs.length;
      if (!(from >= 0 && from < n && to >= 0 && to < n) || from === to) return;
      const cur = tabs[this.symbol.tab];
      const [t] = tabs.splice(from, 1);
      tabs.splice(to, 0, t);
      this.symConfig.order = tabs;
      this.symbol.tab = tabs.indexOf(cur);
      this.symConfig.changed = true;
    }

    // 目前分頁往左（-1）或往右（+1）挪一格，順序存起來
    symbolPageTo(p) {  // 拖捲軸：直接跳到第 p 頁
      const s = this.symbol;
      if (!s) return;
      const to = Math.max(0, Math.min(this.symbolPages() - 1, p | 0));
      if (to !== s.page) { s.page = to; s.hi = 0; }
    }

    // 滑鼠滾輪翻頁（不繞圈：到底就停）
    symbolScroll(dir) {
      const s = this.symbol, pages = this.symbolPages();
      if (!s) return;
      const to = Math.max(0, Math.min(pages - 1, s.page + dir));
      if (to !== s.page) { s.page = to; s.hi = 0; }
    }

    symbolReorder(dir) {
      const tabs = this.symbolTabs().map((t) => t.id), i = this.symbol.tab, j = i + dir;
      if (j < 0 || j >= tabs.length) return;
      [tabs[i], tabs[j]] = [tabs[j], tabs[i]];
      this.symConfig.order = tabs;
      this.symbol.tab = j;
      this.symbol.page = 0; this.symbol.hi = 0;
    }

    // 把這頁第 i 個符號加進（或移出）「常用」
    symbolToggleFav(i) {
      if (this.symbolTab().clip) { this.clipTogglePin(i); return; }
      const ch = this.symbolPage()[i];
      if (ch === undefined) return;
      const favs = this.symConfig.favs = this.symConfig.favs || [];
      const at = favs.indexOf(ch);
      if (at >= 0) favs.splice(at, 1); else if (favs.length < 200) favs.push(ch);
      const tab = this.symbolTab();
      if (tab.id === 'fav') { const max = Math.max(0, this.symbolPages() - 1); if (this.symbol.page > max) this.symbol.page = max; this.symbol.hi = Math.min(this.symbol.hi, Math.max(0, this.symbolPage().length - 1)); }
      this.symConfig.changed = true;
    }

    // 選了這頁第 i 個：keep＝選完面板還開著（滑鼠連續點）；沒有就關掉
    symbolPick(i, out, keep) {
      const ch = this.symbolPage()[i];
      if (ch === undefined) return;
      this.symbol.confirm = null;
      if (this.symbol.sel) { this.clipSelToggle(i); return; }  // 選取模式：點一下是勾選，不是貼上
      const s = this.symbol;
      const fromRecent = this.symbolTab().id === 'recent', fromClip = this.symbolTab().clip;
      this.symbol = null;
      this.putSymbol(ch, out);
      if (!fromRecent && !fromClip) this.symbolRecent(ch);
      if (fromClip) this.clipTouch(ch);  // 貼過的排到最前面  // 在「最近使用」裡點不重排，格子才不會在滑鼠底下亂跑
      if (keep) this.symbol = s;
    }

    // 記下最近用的符號（最新的在最前面，最多 60 個）
    symbolRecent(ch) {
      const r = this.symConfig.recent = this.symConfig.recent || [];
      const at = r.indexOf(ch);
      if (at === 0) return;
      if (at > 0) r.splice(at, 1);
      r.unshift(ch);
      if (r.length > 60) r.length = 60;
      this.symConfig.changed = true;
    }

    // 符號面板選的符號跟標點一樣：組字區有字就放進組字區，沒有就直接送出
    pickSymbol(ch, out) {
      this.symbol = null;
      this.putSymbol(ch, out);
    }

    // 沒在打字就直接送出（像手機的表情鍵盤，點了就輸入）；組字區有字就接在後面
    putSymbol(ch, out) {
      if (this.composing) this.typePunct(ch, out);
      else { out.commit = (out.commit || '') + ch; out.handled = true; }
    }

    handleSymbolKey(k, out) {
      out.handled = true;
      const s = this.symbol;
      const tab = this.symbolTab();
      if (k.code === 'Space' && k.ctrl) { this.symbol = null; out.handled = false; return out; }
      // Ctrl＋D：加入或移出常用
      if (k.alt || k.meta) { out.handled = false; return out; }  // 程式的快捷鍵照常用，面板留著
      // 刪釘選的項目前的確認：Enter 刪除、Esc 取消，其他鍵先不理（以免誤刪）
      if (s.confirm) {
        if (k.code === 'Enter' || k.code === 'NumpadEnter') this.clipDeleteConfirmed();
        else if (k.code === 'Escape') s.confirm = null;
        return out;
      }
      // 剪貼簿：Delete 刪掉游標停的那一筆（釘選的要先確認）
      if (k.code === 'Delete' && tab.clip && !s.sel && this.clipList().length) { this.clipDeleteAt(s.hi); return out; }
      // Backspace（和沒有在選取時的 Delete）交給程式，面板留著：邊貼符號邊修改文字
      if (k.code === 'Backspace' || (k.code === 'Delete' && !s.sel)) { out.handled = false; return out; }
      // Ctrl＋← →：游標左右移一個字元（外殼自己移，不管程式的「整詞」規則）
      if (k.ctrl && !k.shift && (k.code === 'ArrowLeft' || k.code === 'ArrowRight')) { out.moveCaret = k.code === 'ArrowLeft' ? -1 : 1; return out; }
      // 用鍵盤選取程式裡的文字：Shift＋方向鍵、Ctrl＋Shift＋方向鍵、Home、End 交給程式（面板留著）
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(k.code) && (k.shift || k.ctrl || k.code === 'Home' || k.code === 'End')) { out.handled = false; return out; }
      if (s.sel && !k.ctrl) {  // 剪貼簿選取模式：Esc 取消、Delete 刪除所選、Enter／空白勾選
        if (k.code === 'Escape') { s.sel = null; return out; }
        if (k.code === 'Delete') { this.clipSelDelete(); return out; }
      }
      if (k.ctrl) {
        if (k.code === 'KeyD' && !tab.kbd) this.symbolToggleFav(s.hi);
        else out.handled = false;  // Ctrl＋A C V X Z…：交給程式（面板開著也能複製貼上）
        return out;
      }
      switch (k.code) {
        case 'Escape': if (!tab.kbd || !k.shift) this.symbol = null; return out;
        case 'Backquote':
          if (k.shift && tab.kbd) break;
          this.symbol = null;
          return out;
        case 'Tab': this.symbolSetTab(s.tab + (k.shift ? -1 : 1)); return out;
        case 'BracketLeft': if (!tab.kbd) { this.symbolSetTab(s.tab - 1); return out; } break;  // [ ]：左右換分頁（單手也順）
        case 'BracketRight': if (!tab.kbd) { this.symbolSetTab(s.tab + 1); return out; } break;
        default: break;
      }
      // 全形鍵盤：按哪個鍵就打哪個全形字，空白鍵是全形空白，面板開著可以連續打
      if (tab.kbd) {
        if (['Enter', 'NumpadEnter', 'ArrowLeft', 'ArrowRight'].includes(k.code)) { this.symbol = null; return this.handleKeyInner(k); }
        if (k.code === 'ArrowDown') { this.symbolSetTab(s.tab + 1); return out; }
        if (k.code === 'ArrowUp') { this.symbolSetTab(s.tab - 1); return out; }
        const ch = k.code === 'Space' ? '\u3000' : kbdChar(k.code.replace(/^Numpad/, 'Digit'), k.shift);
        if (ch) { this.pickSymbol(ch, out); this.symbol = s; }
        return out;
      }
      const lay = this.symbolLayout(), n = this.symbolPage().length, pages = this.symbolPages();
      const digit = /^(Digit|Numpad)([1-9])$/.exec(k.code);
      if (digit) { if (Number(digit[2]) <= n) this.symbolPick(Number(digit[2]) - 1, out); return out; }
      // 方向鍵：到頁尾／頁首會接著翻到下一頁／上一頁（上下鍵保持同一欄）
      const flip = (dp, hi) => {
        s.page += dp;
        const m = this.symbolPage().length;
        s.hi = Math.max(0, Math.min(m - 1, hi));
      };
      const go = (d) => {
        const to = s.hi + d;
        if (to >= 0 && to < n) { s.hi = to; return; }
        if (to < 0 && s.page > 0) { flip(-1, Infinity); return; }
        if (to >= n && s.page < pages - 1) { flip(1, 0); return; }
      };
      const goV = (d) => {
        const to = s.hi + d * lay.cols, col = s.hi % lay.cols;
        if (to >= 0 && to < n) { s.hi = to; return; }
        if (d > 0) {
          if (s.page < pages - 1) { s.page++; const m = this.symbolPage().length; s.hi = Math.min(col, m - 1); }
          else if (Math.floor(s.hi / lay.cols) < Math.floor((n - 1) / lay.cols)) s.hi = n - 1;  // 最後一排比較短：落在最後一個
        } else if (s.page > 0) {
          s.page--;
          const m = this.symbolPage().length, lastRow = Math.floor((m - 1) / lay.cols);
          s.hi = Math.min(lastRow * lay.cols + col, m - 1);
        }
      };
      switch (k.code) {
        case 'ArrowLeft': go(-1); break;
        case 'ArrowRight': go(1); break;
        case 'ArrowUp': goV(-1); break;
        case 'ArrowDown': goV(1); break;
        case 'Enter': case 'NumpadEnter': this.symbolPick(s.hi, out); break;
        case 'Space': case 'PageDown': if (pages > 1) { s.page = (s.page + 1) % pages; s.hi = 0; } break;
        case 'PageUp': if (pages > 1) { s.page = (s.page - 1 + pages) % pages; s.hi = 0; } break;
        default: break;
      }
      return out;
    }
  }

  Composer.MAX_PREDICT = 9; // Tab 預測最多列幾個（一頁）
  Dictionary.NEUTRAL_MISS = 0.5; // 詞裡的輕聲照原本聲調打時扣的分
  Dictionary.RARE_CHAR = -16; // 單字分數低於這個就算少見字（約只留常用的六千字）
  Composer.GRID_PER_COL = 9; // 攤開的候選字表：直的一行幾個
  Composer.GRID_COLS = 11; // 一次顯示幾行

  // 有沒有只打聲母（簡拼）的音節
  const hasAbbr = (syls) => syls.some((s) => s.tone === null && isAbbr(s.body));
  // 我的詞典（my-words.txt）：一行一個詞，# 後面是說明。
  //   懂你注音                 → 中文詞，注音自動猜（每個字用最常見的讀音）
  //   重慶 ㄔㄨㄥˊ ㄑㄧㄥˋ        → 破音字猜錯時，自己在後面寫注音（一聲不用寫）
  //   kubernetes               → 英文字：中文模式直接打得出來
  // 回傳 { zh: [{ w, r }], en: [字], bad: [看不懂的行] }
  function parseMyWords(text, dict) {
    const zh = [], en = [], bad = [];
    for (const raw of String(text || '').split(/\r?\n/)) {
      const line = raw.replace(/#.*/, '').trim();
      if (!line) continue;
      if (/^[A-Za-z][A-Za-z0-9.+-]*$/.test(line)) { en.push(line.toLowerCase()); continue; }
      const m = /^(\S+)(?:\s+([ㄅ-ㄩˊˇˋ˙\s]+))?$/.exec(line);
      if (!m || /[A-Za-z0-9]/.test(m[1])) { bad.push(raw); continue; }
      const w = m[1];
      const r = m[2] ? m[2].trim().split(/\s+/).join(' ') : dict.guessReading(w);
      if (!r || r.split(' ').length !== [...w].length) { bad.push(raw); continue; }
      zh.push({ w, r });
    }
    return { zh, en, bad };
  }

  // 英文模式打出來的字（retypeAsZhuyin 用來核對畫面上的字）
  const typedText = (keys) => keys.map(enCharOf).join('');
  const api = { KBD_ROWS, SYMBOL_TABS, KBD_CHAR: kbdChar, chineseNumber, numberChoices, dateChoices, parseMyWords, typedText, Dictionary, UserModel, LanguageModel, Engine, Composer, KEYMAP, PUNCT, punctOf, SYMBOLS, parseReading, formatReading, slotOf, hasAbbr };
  root.ShunDa = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
