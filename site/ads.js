/* =========================================================
   FLYP - ads panel on the web (flyp-sa.com/ads)
   The same ads as "Promote on FLYP" in the app: sign in with
   the FLYP account, create, edit, pause and delete. Every ad
   is approved in the admin panel before it shows (0187).
   All text goes in with textContent, never as HTML.
   ========================================================= */
(function () {
  'use strict';
  var root = document.getElementById('ads');
  if (!root) return;
  var URL_ = 'https://vfkwipvinmnybilcrdzr.supabase.co';
  // The public ("publishable") key: safe in a page, every table is guarded.
  var KEY = 'sb_publishable_dgWbaJlmKOgP3VDEriA7Lg_LDHOiomD';
  var L = function (en, ar) { return document.documentElement.lang === 'en' ? en : ar; };

  if (!window.supabase) {
    root.textContent = L('This page could not load. Check your connection and refresh.', 'تعذّر تحميل الصفحة. تحقق من الاتصال ثم حدّث الصفحة.');
    return;
  }
  var sb = window.supabase.createClient(URL_, KEY, { auth: { storageKey: 'flyp-ads-auth', detectSessionInUrl: false } });

  var MAX_SIDE = 1440;
  var DAYS = [3, 7, 14, 30];
  var LANGS = [['ar', 'العربية'], ['en', 'English'], ['zh', '简体中文'], ['hi', 'हिन्दी'], ['ur', 'اردو'], ['fr', 'Français'], ['es', 'Español'], ['tr', 'Türkçe'], ['id', 'Bahasa Indonesia']];
  var CTAS = function () {
    return { more: L('Learn more', 'اعرف المزيد'), shop: L('Shop now', 'تسوّق الآن'), book: L('Book now', 'احجز الآن'), contact: L('Contact us', 'تواصل معنا'), download: L('Download', 'تنزيل'), follow: L('View profile', 'عرض الحساب'), listen: L('Listen', 'استمع') };
  };
  var STATES = function () {
    return { pending: L('In review', 'قيد المراجعة'), running: L('Running', 'يظهر الآن'), scheduled: L('Scheduled', 'مجدول'), paused: L('Paused', 'متوقف مؤقتًا'), rejected: L('Not approved', 'لم تتم الموافقة'), stopped: L('Stopped by FLYP', 'أوقفه FLYP'), ended: L('Ended', 'انتهى') };
  };
  function errText(e) {
    var m = (e && e.message) || '';
    var map = {
      bad_headline: L('Write a headline of at least 2 letters.', 'اكتب عنوانًا من حرفين على الأقل.'),
      image_required: L('Choose a picture for your ad.', 'اختر صورة لإعلانك.'),
      bad_picture: L('That picture could not be read. Try a JPG or PNG.', 'تعذّرت قراءة الصورة. جرّب JPG أو PNG.'),
      bad_link: L('Enter a full link, like yourshop.com', 'اكتب رابطًا كاملًا مثل yourshop.com'),
      bad_clip: L('Choose the clip to promote.', 'اختر المقطع الذي تريد ترويجه.'),
      private_account: L('Your account is private, so people could not open it. Make it public in the app: Settings, Privacy.', 'حسابك خاص فلن يتمكن الناس من فتحه. اجعله عامًا من التطبيق: الإعدادات ثم الخصوصية.'),
      too_many_ads: L('You have the most open ads allowed. Delete one or wait for one to end.', 'لديك أقصى عدد من الإعلانات المفتوحة. احذف واحدًا أو انتظر انتهاءه.'),
      ad_not_found: L('This ad is no longer available.', 'هذا الإعلان لم يعد متاحًا.'),
      'Invalid login credentials': L('That email and password do not match. If you sign in with Apple, first set a password in the app: Settings, Password.', 'البريد أو كلمة المرور غير صحيحة. إذا كنت تسجّل الدخول عبر Apple فعيّن كلمة مرور من التطبيق: الإعدادات ثم كلمة المرور.')
    };
    return map[m] || L('Something went wrong. Check your connection and try again.', 'حدث خطأ ما. تحقق من الاتصال وحاول مرة أخرى.');
  }

  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids === undefined ? [] : kids).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return el;
  }
  function show() { root.replaceChildren.apply(root, [].slice.call(arguments).filter(Boolean)); }
  function errBox() { return h('p', { class: 'a-err', role: 'alert', hidden: true }); }
  function say(box, e) { box.textContent = errText(e); box.hidden = false; box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  function pic(a) { return a.image_url || (a.clip && a.clip.cover_url) || (a.owner && a.owner.avatar_url) || ''; }
  function rpc(fn, args) {
    return sb.rpc(fn, args || {}).then(function (r) { if (r.error) throw r.error; return r.data; });
  }

  var me = null;       // the signed-in person's profile
  var draw = function () {}; // redraws the current view (language switch)
  var dirty = false;   // the editor holds unsent work

  // ---------- sign in ----------
  function viewLogin() {
    draw = viewLogin; dirty = false;
    var email = h('input', { class: 'a-in', type: 'email', autocomplete: 'username', dir: 'ltr', required: true });
    var pass = h('input', { class: 'a-in', type: 'password', autocomplete: 'current-password', dir: 'ltr', required: true });
    var err = errBox();
    var go = h('button', { class: 'btn', type: 'submit', text: L('Sign in', 'تسجيل الدخول') });
    show(h('form', {
      class: 'a-card a-login', onsubmit: function (ev) {
        ev.preventDefault(); err.hidden = true; go.disabled = true;
        sb.auth.signInWithPassword({ email: email.value.trim(), password: pass.value })
          .then(function (r) { if (r.error) throw r.error; return start(); })
          .catch(function (e) { say(err, e); })
          .then(function () { go.disabled = false; });
      }
    }, [
      h('h2', { text: L('Sign in', 'تسجيل الدخول') }),
      h('p', { class: 'a-muted', text: L('Use the email and password of your FLYP account.', 'استخدم البريد وكلمة المرور لحسابك في FLYP.') }),
      h('label', { class: 'a-f' }, [L('Email', 'البريد الإلكتروني'), email]),
      h('label', { class: 'a-f' }, [L('Password', 'كلمة المرور'), pass]),
      err, h('div', { class: 'a-btns' }, go),
      h('p', { class: 'a-muted', style: 'margin-top:16px' }, L('No account yet? Create one in the FLYP app first.', 'ليس لديك حساب؟ أنشئ حسابًا في تطبيق FLYP أولًا.'))
    ]));
  }

  // ---------- list ----------
  function viewList(note) {
    note = typeof note === 'string' ? note : '';
    draw = function () { viewList(note); }; dirty = false;
    var list = h('div', { class: 'a-list' }, h('p', { class: 'a-muted', text: L('Loading…', 'جارٍ التحميل…') }));
    var err = errBox();
    show(
      note ? h('p', { class: 'a-ok', role: 'status', text: note }) : null,
      h('div', { class: 'a-bar' }, [
        h('span', { class: 'a-who', text: me.name || me.handle || '' }),
        h('button', { class: 'a-act', type: 'button', text: L('Sign out', 'تسجيل الخروج'), onclick: function () { sb.auth.signOut({ scope: 'local' }).then(viewLogin); } }),
        h('button', { class: 'btn btn-sm', type: 'button', text: L('Create an ad', 'إنشاء إعلان'), onclick: function () { viewEdit(null); } })
      ]), err, list);
    rpc('my_ads').then(function (ads) {
      list.replaceChildren.apply(list, ads.length ? ads.map(function (a) { return card(a, err); }) : [
        h('div', { class: 'a-card' }, [h('h2', { text: L('You have no ads yet', 'ليس لديك إعلانات بعد') }), h('p', { class: 'a-muted', text: L('Create one and we will review it.', 'أنشئ إعلانًا وسنراجعه.') })])
      ]);
    }).catch(function (e) { list.replaceChildren(); say(err, e); });
  }
  function card(a, err) {
    function act(label, run, bad) {
      var b = h('button', { class: 'a-act' + (bad ? ' bad' : ''), type: 'button', text: label });
      b.addEventListener('click', function () {
        var p = run(); if (!p) return;
        b.disabled = true;
        p.then(function () { viewList(); }).catch(function (e) { b.disabled = false; say(err, e); });
      });
      return b;
    }
    var img = pic(a);
    var num = function (n) { return Number(n || 0).toLocaleString(L('en', 'ar')); };
    return h('article', { class: 'a-card a-ad' }, [
      img ? h('img', { class: 'a-thumb', src: img, alt: '', referrerpolicy: 'no-referrer' }) : h('div', { class: 'a-thumb' }),
      h('div', {}, [
        h('h3', { text: a.headline }),
        h('span', { class: 'a-state ' + a.state, text: STATES()[a.state] || a.state }),
        a.review_note && (a.state === 'rejected' || a.state === 'stopped') ? h('p', { class: 'a-muted', text: L('Reason: ', 'السبب: ') + a.review_note }) : null,
        h('p', { class: 'a-muted' }, h('span', { dir: 'ltr', text: a.starts_on + ' → ' + a.ends_on })),
        h('div', { class: 'a-nums' }, [
          h('div', {}, [h('b', { text: num(a.views) }), h('span', { text: L('People reached', 'أشخاص شاهدوه') })]),
          h('div', {}, [h('b', { text: num(a.taps) }), h('span', { text: L('Taps', 'نقرات') })])
        ]),
        h('div', { class: 'a-acts' }, [
          a.state === 'running' || a.state === 'scheduled' ? act(L('Pause', 'إيقاف مؤقت'), function () { return rpc('set_ad_paused', { p_id: a.id, p_paused: true }); }) : null,
          a.state === 'paused' ? act(L('Resume', 'استئناف'), function () { return rpc('set_ad_paused', { p_id: a.id, p_paused: false }); }) : null,
          a.state !== 'stopped' ? act(a.state === 'ended' ? L('Run again', 'تشغيل مرة أخرى') : L('Edit', 'تعديل'), function () { viewEdit(a); }) : null,
          act(L('Delete', 'حذف'), function () {
            return window.confirm(L('Delete this ad? It stops showing and its numbers are removed.', 'حذف هذا الإعلان؟ سيتوقف ظهوره وتُحذف أرقامه.')) ? rpc('delete_ad', { p_id: a.id }) : null;
          }, true)
        ])
      ])
    ]);
  }

  // ---------- create / edit ----------
  function viewEdit(ad) {
    var len = ad ? Math.round((Date.parse(ad.ends_on) - Date.parse(ad.starts_on)) / 864e5) + 1 : 7;
    form({
      id: ad ? ad.id : null, state: ad ? ad.state : null,
      kind: ad ? ad.kind : 'business', headline: ad ? ad.headline : '', body: ad ? ad.body : '', link: (ad && ad.link_url) || '',
      cta: ad && ad.kind === 'business' ? ad.cta : 'more', clip: ad ? ad.highlight_id : null, langs: (ad && ad.langs) || [],
      days: DAYS.reduce(function (x, y) { return Math.abs(y - len) < Math.abs(x - len) ? y : x; }),
      image_url: ad ? ad.image_url : null, blob: null, shown: ad ? ad.image_url : null, clips: null
    });
  }
  // `s` holds everything typed, so a language switch redraws without losing it.
  function form(s) {
    draw = function () { form(s); };
    var err = errBox();
    var prev = h('div', { class: 'a-phone', 'aria-hidden': 'true' });
    function cta() { return s.kind === 'business' ? s.cta : s.kind === 'profile' ? 'follow' : 'listen'; }
    function preview() {
      var c = (s.clips || []).filter(function (x) { return x.id === s.clip; })[0];
      var src = s.shown || (s.kind === 'clip' && c && c.cover_url) || me.avatar_url;
      prev.replaceChildren.apply(prev, (src ? [h('img', { class: 'a-blur', src: src, alt: '' }), h('img', { class: 'a-full', src: src, alt: '' })] : []).concat(h('div', { class: 'a-foot' }, [
        h('span', { class: 'a-tag', text: L('Ad', 'إعلان') }), h('b', { text: me.name || me.handle || '' }),
        h('h4', { text: s.headline.trim() || L('Your headline', 'عنوان إعلانك') }), s.body.trim() ? h('p', { text: s.body.trim() }) : null,
        h('div', { class: 'a-cta', text: CTAS()[cta()] })
      ])));
    }
    function changed() { dirty = true; preview(); }
    function options(name, type, opts, isOn, pick) {
      return h('div', { class: 'a-opts' }, opts.map(function (o) {
        return h('label', { class: 'a-opt' }, [h('input', { type: type, name: name, checked: isOn(o[0]), onchange: function (e) { pick(o[0], e.target.checked); changed(); } }), o[1]]);
      }));
    }
    function group(title, kids) { return h('fieldset', { class: 'a-f' }, [h('legend', { text: title })].concat(kids)); }
    function text(title, key, max, tag, ph) {
      var count = h('span', { class: 'a-count', dir: 'ltr', text: s[key].length + '/' + max });
      var i = h(tag, { class: 'a-in', maxlength: String(max), rows: tag === 'textarea' ? '3' : null, placeholder: ph, value: s[key], oninput: function () { s[key] = i.value; count.textContent = i.value.length + '/' + max; changed(); } });
      return h('label', { class: 'a-f' }, [title, count, i]);
    }

    var fileText = h('span');
    function drawFile() { fileText.textContent = s.shown ? L('Change picture', 'تغيير الصورة') : L('Choose a picture', 'اختر صورة'); }
    drawFile();
    var file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', onchange: function () {
      var f = file.files[0]; if (!f) return;
      err.hidden = true;
      shrink(f).then(function (b) { s.blob = b; s.shown = URL.createObjectURL(b); drawFile(); changed(); }).catch(function () { say(err, { message: 'bad_picture' }); });
    } });

    var clipBox = h('div', { class: 'a-clips' });
    function drawClips() {
      if (!s.clips) { clipBox.replaceChildren(h('p', { class: 'a-muted', text: L('Loading…', 'جارٍ التحميل…') })); return; }
      if (!s.clips.length) { clipBox.replaceChildren(h('p', { class: 'a-muted', text: L('You have no clips yet. Post one in the app first.', 'ليس لديك مقاطع بعد. انشر مقطعًا من التطبيق أولًا.') })); return; }
      clipBox.replaceChildren.apply(clipBox, s.clips.map(function (c) {
        var img = c.cover_url || me.avatar_url;
        return h('label', {}, [h('input', { type: 'radio', name: 'clip', checked: s.clip === c.id, onchange: function () { s.clip = c.id; changed(); } }),
          img ? h('img', { src: img, alt: '', referrerpolicy: 'no-referrer' }) : h('span', { class: 'a-noimg' }), c.title || L('(no title)', '(بلا عنوان)')]);
      }));
    }
    if (s.kind === 'clip') {
      drawClips();
      if (!s.clips) sb.from('live_highlights').select('id, title, cover_url').eq('host_id', me.id).order('created_at', { ascending: false }).limit(60)
        .then(function (r) { if (r.error) { say(err, r.error); return; } s.clips = r.data; drawClips(); preview(); });
    }

    var link = h('input', { class: 'a-in', type: 'text', inputmode: 'url', dir: 'ltr', autocapitalize: 'none', maxlength: '500', placeholder: 'yourshop.com', value: s.link, oninput: function () { s.link = link.value; dirty = true; } });
    var send = h('button', { class: 'btn', type: 'submit', text: L('Send for review', 'إرسال للمراجعة') });
    var f = h('form', { class: 'a-card', novalidate: true, onsubmit: submit }, [
      h('h2', { text: s.id ? L('Edit ad', 'تعديل الإعلان') : L('New ad', 'إعلان جديد') }),
      group(L('What do you want to promote?', 'ماذا تريد أن تروّج؟'), options('kind', 'radio', [['business', L('A business', 'نشاط تجاري')], ['profile', L('My profile', 'حسابي')], ['clip', L('One of my clips', 'أحد مقاطعي')]], function (v) { return s.kind === v; }, function (v) { s.kind = v; dirty = true; form(s); })),
      s.kind === 'clip' ? group(L('Choose a clip', 'اختر مقطعًا'), clipBox) : null,
      group(s.kind === 'business' ? L('Picture', 'الصورة') : L('Picture (optional)', 'الصورة (اختياري)'), h('div', { class: 'a-opts' }, h('label', { class: 'a-opt' }, [file, fileText]))),
      text(L('Headline', 'العنوان'), 'headline', 60, 'input', L('Fresh coffee in Riyadh', 'قهوة طازجة في الرياض')),
      text(L('Text (optional)', 'النص (اختياري)'), 'body', 200, 'textarea', L('Say what makes it special', 'اذكر ما يميّزه')),
      s.kind === 'business' ? h('label', { class: 'a-f' }, [L('Link', 'الرابط'), link]) : null,
      s.kind === 'business' ? group(L('Button', 'الزر'), options('cta', 'radio', ['more', 'shop', 'book', 'contact', 'download'].map(function (k) { return [k, CTAS()[k]]; }), function (v) { return s.cta === v; }, function (v) { s.cta = v; })) : null,
      group(L('Who should see it?', 'من يجب أن يراه؟'), [
        h('p', { class: 'a-muted', style: 'font-weight:400;margin-top:4px', text: L('Everyone, unless you pick app languages here.', 'الجميع، إلا إذا اخترت لغات التطبيق هنا.') }),
        options('langs', 'checkbox', LANGS, function (v) { return s.langs.indexOf(v) >= 0; }, function (v, on) { s.langs = s.langs.filter(function (x) { return x !== v; }).concat(on ? [v] : []); })
      ]),
      group(L('For how long?', 'لأي مدة؟'), [
        options('days', 'radio', DAYS.map(function (n) { return [n, L(n + ' days', n + (n <= 10 ? ' أيام' : ' يومًا'))]; }), function (v) { return s.days === v; }, function (v) { s.days = v; }),
        h('p', { class: 'a-muted', style: 'font-weight:400;margin-top:8px', text: L('It starts when we approve it.', 'يبدأ عند الموافقة عليه.') + (s.id && s.state !== 'rejected' ? ' ' + L('Changes are checked again before the ad shows.', 'تُراجَع التعديلات مرة أخرى قبل ظهور الإعلان.') : '') })
      ]),
      err,
      h('div', { class: 'a-btns' }, [send, h('button', { class: 'btn btn-ghost', type: 'button', text: L('Cancel', 'إلغاء'), onclick: function () {
        if (!dirty || window.confirm(L('Leave without sending? What you wrote will be lost.', 'الخروج دون إرسال؟ ستفقد ما كتبته.'))) viewList();
      } })])
    ]);

    function submit(ev) {
      ev.preventDefault(); err.hidden = true;
      var url = null;
      if (s.kind === 'business') {
        var raw = s.link.trim().replace(/^http:\/\//i, 'https://');
        url = /^https:\/\//i.test(raw) ? raw : 'https://' + raw;
        if (!s.blob && !s.image_url) return say(err, { message: 'image_required' });
      }
      if (s.kind === 'clip' && !s.clip) return say(err, { message: 'bad_clip' });
      if (s.headline.trim().length < 2) return say(err, { message: 'bad_headline' });
      if (s.kind === 'business' && !/^https:\/\/[^\s\/]+\.[^\s]+$/i.test(url)) return say(err, { message: 'bad_link' });
      send.disabled = true; send.textContent = L('Sending…', 'جارٍ الإرسال…');
      var day = function (n) { return new Date(Date.now() + n * 864e5).toISOString().slice(0, 10); };
      upload().then(function (image) {
        return rpc('save_ad', { p_id: s.id, p: { kind: s.kind, headline: s.headline.trim(), body: s.body.trim(), image_url: image, link_url: url, cta: cta(), highlight_id: s.kind === 'clip' ? s.clip : null, langs: s.langs.length ? s.langs : null, starts_on: day(0), ends_on: day(s.days - 1) } });
      }).then(function () {
        viewList(L('Sent for review. You will get a notification in the app when it is decided.', 'أُرسل للمراجعة. سيصلك إشعار في التطبيق بالقرار.'));
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }).catch(function (e) { say(err, e); send.disabled = false; send.textContent = L('Send for review', 'إرسال للمراجعة'); });
    }
    function upload() {
      if (!s.blob) return Promise.resolve(s.image_url);
      var path = me.id + '/' + crypto.randomUUID() + '.jpg';
      return sb.storage.from('ads').upload(path, s.blob, { contentType: 'image/jpeg' }).then(function (r) {
        if (r.error) throw r.error;
        // Kept, so a second try after a refusal does not upload it again.
        s.image_url = sb.storage.from('ads').getPublicUrl(path).data.publicUrl; s.blob = null;
        return s.image_url;
      });
    }
    preview();
    show(h('div', { class: 'a-edit' }, [f, h('div', { class: 'a-prev' }, [h('p', { class: 'a-muted', style: 'margin-bottom:8px;font-weight:700', text: L('Preview', 'معاينة') }), prev])]));
  }
  // Any picture becomes a JPEG of at most 1440 px (and loses its location data).
  function shrink(f) {
    return createImageBitmap(f).then(function (b) {
      var k = Math.min(1, MAX_SIDE / Math.max(b.width, b.height));
      var c = document.createElement('canvas');
      c.width = Math.round(b.width * k); c.height = Math.round(b.height * k);
      var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(b, 0, 0, c.width, c.height);
      return new Promise(function (ok, no) { c.toBlob(function (o) { return o ? ok(o) : no(new Error('bad_picture')); }, 'image/jpeg', 0.86); });
    });
  }

  function start() {
    return sb.auth.getSession().then(function (r) {
      var s = r.data && r.data.session;
      if (!s) { viewLogin(); return; }
      return sb.from('profiles').select('id, name, handle, avatar_url').eq('id', s.user.id).single().then(function (p) {
        if (p.error) throw p.error;
        me = p.data; viewList();
      });
    });
  }
  window.addEventListener('beforeunload', function (e) { if (dirty) e.preventDefault(); });
  new MutationObserver(function () { draw(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  start().catch(viewLogin);
})();
