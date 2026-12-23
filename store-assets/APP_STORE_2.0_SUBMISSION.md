# FLYP 2.0.0 — App Store submission pack

Prepared 23 Dec 2026 for TestFlight **build 21** (version 2.0.0, bundle
`com.flyp.social`, App Store Connect app 6807461188). It replaces the public
1.0.1 from 19 Sep 2026.

Everything below describes what the app **does today**. Coins, gifts and the
wallet are switched off and hidden in this version (no in-app purchases yet),
so the listing must **not** mention them.

Copy each block into App Store Connect as it is.

---

## 1. App Review Information (Notes)

**Sign-in required:** yes.
**Username / password:** from `store-assets/REVIEWER-LOGIN.txt` (account 1).
Put account 2 in the notes as below.

```
1. APP PURPOSE
FLYP is a social app for Arabic speakers: short clips and voice clips, live
audio rooms, stories, private and group chats, voice and video calls, a
walkie-talkie mode in chats, and a friends map.

2. TEST ACCOUNTS (no 2-step code, no email link needed)
Account 1: <email 1> / <password 1>
Account 2: <email 2> / <password 2>
Sign in with "I already have an account" → email and password.
To test chat, calls and walkie-talkie, sign in to Account 2 on a second device
(or ask us and we will be online), open Chat → New message → search
"applereview".

3. HOW TO REACH THE MAIN FEATURES
- Home: For You and Following feeds of clips and videos. Double tap likes.
- Explore: who is live now. Search finds people, sounds and hashtags.
- + (Create): record or upload a clip, a voice clip, a story, or go live
  (an audio room).
- Chat: messages, photos, voice messages, polls, groups, disappearing
  messages, voice and video calls, and the walkie-talkie (radio icon in a chat).
- Profile → ☰ Settings: privacy, blocked accounts, Community Guidelines,
  Terms, Privacy Policy, and account deletion (Settings → "Deactivate or
  delete" → Delete my account; deletion is completed inside the app).

4. SAFETY (Guideline 1.2)
- Everyone must agree to the Terms of Use (zero tolerance for objectionable
  content and abusive users) when creating an account.
- Report: the flag button on every clip and video, Report on each comment,
  the … button in a live room (or tap any speaker or live comment), and … on
  any profile (Report / Block).
- Block: … on any profile. From a chat: tap the name at the top → the
  person's profile → … → Block. Blocking removes the person from your feed
  and stops them contacting you at once.
- Public text and images are screened automatically before they are
  published; reports are reviewed by our team within 24 hours, the content is
  removed and the account is banned when it breaks the rules.
- Contact: support@flyp-sa.com

5. PERMISSIONS
- Camera / microphone: recording clips, voice messages, live audio, calls.
- Photos: choosing pictures to share; saving media the user picks.
- Location "while using": friends map and tagging a place, only when the
  user turns it on.
- Location "always" + background location: ONLY when the user chooses
  "Share live location" in a chat for a set time (15 min, 1 h or 8 h), like
  WhatsApp. It updates their pin for friends while the app is closed and stops
  by itself when the time ends.
- Background audio / VoIP: live audio rooms, calls and the walkie-talkie keep
  working with the screen locked.
- Contacts: only when the user picks one contact to send in a chat; nothing
  else is read or uploaded.

6. NO PURCHASES
This version has no in-app purchases, subscriptions or paid features.

7. EXTERNAL SERVICES
Supabase (accounts, database, storage), Agora (calls, live audio,
walkie-talkie), Cloudflare (media delivery), Google Gemini (automatic content
screening), Klipy (GIF search), Apple Push Notification service.

8. REGIONS
The app works the same in every region. Interface in Arabic, English and 7
other languages.
```

---

## 2. What's New in This Version

English:
```
FLYP 2.0 is a complete rebuild.
• New look: the Night Owl logo and a clean black-and-white design
• Live audio rooms you can join from Explore
• Clips and voice clips up to 5 minutes, with double tap to like
• Walkie-talkie in chats that keeps running while you use the rest of the app
• Disappearing messages, polls, groups and voice and video calls
• Share your live location with friends for a set time
• A short intro tour for new users
• Faster, smoother and in 9 languages
```

Arabic:
```
FLYP 2.0 نسخة جديدة بالكامل.
• شكل جديد: شعار البومة وتصميم أسود وأبيض أنيق
• غرف بث صوتي مباشر تنضم لها من صفحة الاستكشاف
• مقاطع ومقاطع صوتية حتى ٥ دقائق، مع الضغط مرتين للإعجاب
• اللاسلكي (Walkie-talkie) في المحادثات ويستمر أثناء استخدامك لبقية التطبيق
• رسائل تختفي، واستطلاعات، ومجموعات، ومكالمات صوتية ومرئية
• شارك موقعك المباشر مع أصدقائك لمدة تختارها
• جولة تعريفية قصيرة للمستخدمين الجدد
• أسرع وأسلس وبـ ٩ لغات
```

---

## 3. Name, subtitle, promotional text, keywords

| Field | Limit | English (en-US) | Arabic (ar-SA) |
|---|---|---|---|
| Name | 30 | `FLYP: Live Audio & Clips` (24) | `FLYP فلاي - بث صوتي ومقاطع` (26) |
| Subtitle | 30 | `Talk live with your people` (26) | `تكلّم مباشر مع ناسك` (19) |

Promotional text (170):
- EN: `Go live in audio rooms, share clips and voice clips, and stay close to friends with chat, calls and walkie-talkie.`
- AR: `ابدأ بثًا صوتيًا مباشرًا، وشارك المقاطع والمقاطع الصوتية، وابقَ قريبًا من أصدقائك بالمحادثات والمكالمات واللاسلكي.`

Keywords (100, comma-separated, no spaces):
- EN: `live,audio,rooms,voice,chat,walkie,talkie,stories,clips,friends,map,calls,arabic,social,podcast`
- AR: `بث,مباشر,صوت,غرف,دردشة,محادثة,قصص,مقاطع,اصدقاء,خريطة,مكالمات,لاسلكي,سعودي,عربي,تواصل`

---

## 4. Description

English:
```
FLYP is where Arabic speakers go live, share moments and stay close to friends.

LIVE AUDIO ROOMS
Start a live audio room in seconds and invite people up to speak. Listeners
comment and react as it happens. Find who is live right now in Explore.

CLIPS AND VOICE CLIPS
Share clips and voice clips up to 5 minutes with a cover photo, a caption and
hashtags. Highlights from your lives become clips your followers can replay.
Double tap to like, comment, save, repost and share.

STORIES
Photos and videos that disappear after 24 hours, with music, and a list of who
watched.

CHAT, CALLS AND WALKIE-TALKIE
Private and group chats with photos, voice messages, polls, contacts and
documents. Turn on disappearing messages with a swipe. Make voice and video
calls, or switch on walkie-talkie in a chat to talk instantly – it keeps
running while you use the rest of the app.

FRIENDS MAP
Share your location with friends only when you want, or share your live
location for 15 minutes, 1 hour or 8 hours.

SAFE BY DESIGN
Private account option, control who can message or comment, report and block
anyone, and delete your account any time from Settings.

Available in Arabic, English, Urdu, Hindi, Indonesian, Turkish, French,
Spanish and Chinese.

Terms of Use: https://flyp-sa.com/terms
Privacy Policy: https://flyp-sa.com/privacy
```

Arabic:
```
FLYP هو المكان اللي تبث فيه مباشر، وتشارك لحظاتك، وتبقى قريب من أصدقائك.

غرف البث الصوتي المباشر
ابدأ غرفة صوتية مباشرة خلال ثوانٍ وادعُ الناس للتحدث. المستمعون يعلّقون ويتفاعلون
لحظة بلحظة. اكتشف من يبث الآن من صفحة الاستكشاف.

المقاطع والمقاطع الصوتية
شارك مقاطع ومقاطع صوتية حتى ٥ دقائق مع صورة غلاف ووصف ووسوم. لقطات بثك تصير
مقاطع يعيد متابعوك سماعها. اضغط مرتين للإعجاب، وعلّق واحفظ وأعد النشر وشارك.

القصص
صور وفيديوهات تختفي بعد ٢٤ ساعة، مع موسيقى، وتعرف من شاهدها.

المحادثات والمكالمات واللاسلكي
محادثات خاصة وجماعية مع الصور والرسائل الصوتية والاستطلاعات وجهات الاتصال
والملفات. فعّل الرسائل المختفية بسحبة. مكالمات صوتية ومرئية، أو شغّل اللاسلكي في
المحادثة وتكلّم فورًا، ويستمر أثناء استخدامك لبقية التطبيق.

خريطة الأصدقاء
شارك موقعك مع أصدقائك فقط وقت ما تبي، أو شارك موقعك المباشر لمدة ١٥ دقيقة أو
ساعة أو ٨ ساعات.

أمانك أولًا
حساب خاص، تحكّم بمن يراسلك أو يعلّق، أبلغ عن أي شخص واحظره، واحذف حسابك متى
شئت من الإعدادات.

متوفر بالعربية والإنجليزية والأردية والهندية والإندونيسية والتركية والفرنسية
والإسبانية والصينية.

شروط الاستخدام: https://flyp-sa.com/terms
سياسة الخصوصية: https://flyp-sa.com/privacy
```

---

## 5. URLs

| Field | Value | Status |
|---|---|---|
| Privacy Policy URL | https://flyp-sa.com/privacy | loads (updated 2 Sep 2026) |
| Support URL | https://flyp-sa.com/contact | loads (`/support` is 404 — do not use) |
| Marketing URL | https://flyp-sa.com | loads |

Recommended (not blocking): add Klipy (GIFs) to the privacy policy's list of
services, and mention contacts on the Arabic page as the English one does.

---

## 6. App Privacy (nutrition labels) — must match the app

"Used to track you": **No** for everything (no ads, no tracking SDKs, no
ATT prompt).

| Data type | Collected | Linked to user | Purpose |
|---|---|---|---|
| Name, Email address | Yes | Yes | App functionality |
| Phone number | Only if the user adds it | Yes | App functionality |
| Precise location | Yes (friends map, live location, place tags — user turns it on) | Yes | App functionality |
| Photos or videos | Yes | Yes | App functionality |
| Audio data | Yes (voice clips, voice messages, live audio) | Yes | App functionality |
| Other user content (posts, comments, chat messages, contact cards the user sends) | Yes | Yes | App functionality |
| Contacts | No (only a single card the user picks is sent, as message content) | — | — |
| User ID | Yes | Yes | App functionality |
| Device ID (push token) | Yes | Yes | App functionality |
| Product interaction (plays, likes) | Yes | Yes | App functionality, analytics (own) |
| Crash data | Yes (own error reports) | Yes | App functionality |
| Purchases | No (no purchases in 2.0.0) | — | — |

---

## 7. Age rating (2026 questionnaire)

- User-generated content: **Yes** (with moderation, reporting, blocking).
- Messaging and chat: **Yes**.
- Unrestricted web access: **No**.
- Gambling / contests: **No**.
- Age assurance: users confirm they are 13 or older when signing up; a
  birthday, if given, is checked.
- Expected rating: **13+** (same as 1.0.1).

---

## 8. Screenshots

| Device slot | Size | Source |
|---|---|---|
| iPhone 6.9" | 1290 × 2796 | `store-assets/app-store-2.0/iphone-6.9/en` and `/ar` |
| iPad 13" | 2048 × 2732 | `store-assets/app-store-2.0/ipad-13/en` and `/ar` |

Same design as the 1.0.1 listing: navy background with a glow, a two-line
headline and a short line, and an app screen in a rounded card. Upload the
`en` set to English (U.S.) and the `ar` set to Arabic. Five per device:
welcome, For You feed, live audio room, walkie-talkie chat, camera. The
cards hold the app's own drawn screens (the intro tour's mock-ups, in each
language), not captures of real accounts. Made by `make_store_shots.py`
(kept outside the repo).

---

## 9. Before pressing "Submit for Review"

- [ ] Build 21 selected for version 2.0.0 (opened on an iPhone on 23 Dec: OK)
- [ ] Latest over-the-air update published to **production** (coins hidden)
- [ ] Screenshots uploaded for iPhone 6.9" and iPad 13"
- [ ] Review notes filled with both reviewer logins
- [ ] App Privacy answers match section 6
- [ ] Age rating questionnaire answered
- [ ] Supabase bill paid; server stays up through review
- [ ] No in-app purchases attached to this version
