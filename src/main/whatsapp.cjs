// Steps in WhatsApp Desktop, done by remote control: open the team group, find and copy the team
// leader's map, post a picture with a caption, and take pictures of the chat while scrolling back.
// Every step looks at the screen first (Claude) and checks the result, so nothing is sent into the
// wrong chat. All dependencies are passed in, so the steps can be tested without Windows.

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

/** Is the open chat the group we want? ("Team Wien" vs "Team Wien 🏠" or "team wien") */
function sameChat(title, group) {
  const a = norm(title), b = norm(group);
  if (!a || !b) return false;
  return a === b || (b.length >= 4 && a.startsWith(b));
}

/** Is `sender` the team leader? Names in WhatsApp may carry a "~", a surname or a phone number. */
function sameName(sender, leader) {
  const a = norm(sender), b = norm(leader);
  if (!a || !b) return false;
  return a === b || a.startsWith(b) || b.startsWith(a);
}

const BROWSERS = /^(chrome|msedge|firefox|opera|brave|vivaldi|iexplore)$/i;

class WhatsApp {
  /**
   * @param deps.desktop    Desktop (find, activate, rect, capture, click, wheel, keys, foreground, minimize, launch)
   * @param deps.look       async (image {mediaType, base64, width, height}) -> screen state (see claude.cjs ScreenState)
   * @param deps.clipboard  { readImagePng(), writeImagePng(buf), writeText(s), clear() }
   * @param deps.shrink     (pngBuffer, maxSide) -> { mediaType, base64, width, height, scale }  (scale = sent px / screen px)
   * @param deps.crop       (pngBuffer, {x, y, w, h}) -> pngBuffer
   */
  constructor({ desktop, look, clipboard, shrink, crop, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {}, group, leader, maximize = true }) {
    Object.assign(this, { desktop, look, clipboard, shrink, crop, sleep, log, group, leader, maximize });
    this.win = null;
    this.before = null; // window that was in front before we started
  }

  /** Finds the WhatsApp Desktop window (starts WhatsApp if needed) and brings it to the front. */
  async activate() {
    if (this.before === null) this.before = await this.desktop.foreground().catch(() => 0);
    let wins = await this.candidates();
    if (!wins.length) {
      this.log('WhatsApp läuft nicht – wird gestartet …');
      await this.desktop.launch('shell:AppsFolder\\5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App').catch(() => {});
      for (let i = 0; i < 10 && !wins.length; i++) { await this.sleep(2000); wins = await this.candidates(); }
      if (!wins.length) throw new Error('WhatsApp Desktop wurde nicht gefunden. Ist es installiert und angemeldet?');
      await this.sleep(6000); // chats load
    }
    this.win = wins[0];
    const ok = await this.desktop.activate(this.win.hwnd, this.maximize);
    await this.sleep(700);
    if (!ok) this.log('Hinweis: WhatsApp ließ sich nicht sicher in den Vordergrund holen.');
    this.rect = await this.desktop.rect(this.win.hwnd);
    if (this.rect.w < 300 || this.rect.h < 300) throw new Error('Das WhatsApp-Fenster ist zu klein oder nicht sichtbar.');
  }

  async candidates() {
    const all = await this.desktop.find('whatsapp');
    return all
      .filter((w) => !BROWSERS.test(w.process))
      .filter((w) => /whatsapp/i.test(w.process) || (/applicationframehost/i.test(w.process) && /^whatsapp/i.test(w.title)))
      .sort((a, b) => Number(/whatsapp/i.test(b.process)) - Number(/whatsapp/i.test(a.process)));
  }

  /** Picture of the WhatsApp window + Claude's description, with click positions on the screen. */
  async see() {
    const png = await this.desktop.capture(this.rect);
    const img = this.shrink(png, 1560);
    const st = await this.look({ mediaType: img.mediaType || 'image/png', base64: img.base64, width: img.width, height: img.height });
    const k = img.scale;
    const pt = (p) => (p ? { x: this.rect.x + p.x / k, y: this.rect.y + p.y / k } : null);
    const box = (b) => (b ? { x0: this.rect.x + b.x0 / k, y0: this.rect.y + b.y0 / k, x1: this.rect.x + b.x1 / k, y1: this.rect.y + b.y1 / k } : null);
    return {
      png,
      raw: st,
      view: st.view,
      title: st.open_chat_title,
      target: pt(st.target_in_chat_list),
      search: pt(st.search_box),
      input: pt(st.message_input),
      chatArea: box(st.chat_area),
      copyItem: pt(st.copy_menu_item),
      caption: pt(st.caption_input),
      viewerImage: box(st.viewer_image),
      toBottom: pt(st.scroll_to_bottom_button),
      images: (st.images || []).map((i) => ({ ...i, center: pt(i.center) })),
    };
  }

  /** Opens the team group and checks that it really is open. */
  async openGroup() {
    await this.activate();
    for (let attempt = 0; attempt < 5; attempt++) {
      const v = await this.see();
      if (v.view === 'not_whatsapp') throw new Error('Im Vordergrund ist nicht WhatsApp.');
      if (v.view === 'chat' && sameChat(v.title, this.group)) return v;
      if (['image_viewer', 'context_menu', 'media_preview'].includes(v.view)) {
        await this.desktop.keys('escape');
        await this.sleep(700);
        continue;
      }
      if (v.target) {
        await this.desktop.click(v.target.x, v.target.y);
        await this.sleep(1500);
        continue;
      }
      if (v.search) {
        this.log(`Suche die Gruppe „${this.group}“ …`);
        await this.desktop.click(v.search.x, v.search.y);
        await this.sleep(400);
        await this.desktop.keys('ctrl+a');
        this.clipboard.writeText(this.group);
        await this.desktop.keys('ctrl+v');
        await this.sleep(1800);
        const w = await this.see();
        if (w.target) {
          await this.desktop.click(w.target.x, w.target.y);
          await this.sleep(1500);
        }
        continue;
      }
      break;
    }
    throw new Error(`Die Gruppe „${this.group}“ ließ sich nicht öffnen.`);
  }

  /** Scrolls to the newest message. */
  async toNewest(v) {
    if (v.toBottom) {
      await this.desktop.click(v.toBottom.x, v.toBottom.y);
      await this.sleep(1200);
    }
    const a = v.chatArea;
    if (a) {
      await this.desktop.wheel((a.x0 + a.x1) / 2, (a.y0 + a.y1) / 2, -60);
      await this.sleep(900);
    }
  }

  /** Map pictures of the team leader in the open chat (newest last), filtered by `isToday(date_label)`. */
  leaderMaps(v, isToday = () => true) {
    return v.images.filter((i) => i.is_map && i.center && sameName(i.sender, this.leader) && isToday(i.date_label));
  }

  /** Copies a picture of the chat at full size: context menu "Kopieren", otherwise from the picture viewer. */
  async copyImage(at) {
    this.clipboard.clear();
    await this.desktop.click(at.x, at.y, { right: true });
    await this.sleep(900);
    const v = await this.see();
    if (v.view === 'context_menu' && v.copyItem) {
      await this.desktop.click(v.copyItem.x, v.copyItem.y);
      await this.sleep(1200);
      const png = this.clipboard.readImagePng();
      if (png && png.length > 5000) return { png, via: 'Kopieren' };
    } else if (v.view === 'context_menu') {
      await this.desktop.keys('escape');
      await this.sleep(500);
    }
    // the picture viewer shows it large: cut it out of a screen picture
    await this.desktop.click(at.x, at.y);
    await this.sleep(2200);
    const w = await this.see();
    try {
      if (w.view !== 'image_viewer' || !w.viewerImage) throw new Error('Das Bild des Teamleiters ließ sich nicht öffnen.');
      const b = w.viewerImage;
      const png = this.crop(w.png, { x: Math.round(b.x0 - this.rect.x), y: Math.round(b.y0 - this.rect.y), w: Math.round(b.x1 - b.x0), h: Math.round(b.y1 - b.y0) });
      return { png, via: 'Bildbetrachter' };
    } finally {
      await this.desktop.keys('escape');
      await this.sleep(700);
    }
  }

  /**
   * Posts a picture with a caption into the group. With dryRun everything is checked up to the
   * point of pasting (group open, input found), but nothing is put into the chat.
   */
  async post(png, caption, { dryRun = false } = {}) {
    const v = await this.openGroup();
    if (!v.input) throw new Error('Das Eingabefeld des Chats wurde nicht gefunden – nichts gesendet.');
    if (dryRun) return { sent: false, dryRun: true };
    this.clipboard.writeImagePng(png);
    await this.desktop.click(v.input.x, v.input.y);
    await this.sleep(400);
    await this.desktop.keys('ctrl+v');
    await this.sleep(2500);
    let w = await this.see();
    if (w.view !== 'media_preview') { await this.sleep(2000); w = await this.see(); }
    if (w.view !== 'media_preview') throw new Error('Die Sende-Vorschau ist nicht aufgegangen – nichts gesendet.');
    this.clipboard.writeText(caption);
    if (w.caption) {
      await this.desktop.click(w.caption.x, w.caption.y);
      await this.sleep(300);
    }
    await this.desktop.keys('ctrl+v');
    await this.sleep(700);
    await this.desktop.keys('enter');
    await this.sleep(3500);
    const x = await this.see();
    if (x.view === 'media_preview') throw new Error('Senden hat nicht geklappt – die Vorschau ist noch offen.');
    return { sent: true };
  }

  /**
   * Takes pictures of the chat from the newest message backwards until `enough(messages)` says the
   * day is complete. `read(png)` transcribes one picture. Returns the transcriptions, oldest first.
   */
  async readChat({ read, enough, maxScreens = 25 }) {
    const v = await this.openGroup();
    if (!v.chatArea) throw new Error('Der Nachrichtenbereich wurde nicht gefunden.');
    await this.toNewest(v);
    const a = v.chatArea;
    const area = { x: Math.round(a.x0), y: Math.round(a.y0), w: Math.round(a.x1 - a.x0), h: Math.round(a.y1 - a.y0) };
    const cx = area.x + area.w / 2, cy = area.y + area.h / 2;
    // About 60 % of the visible height per step (a notch is ~100 px), so neighbouring pictures overlap.
    const notches = Math.max(2, Math.round((area.h * 0.6) / 100));
    const batches = [];
    let prev = null;
    for (let i = 0; i < maxScreens; i++) {
      const png = await this.desktop.capture(area);
      if (prev && png.equals(prev)) break; // start of the chat reached
      prev = png;
      const msgs = await read(png);
      batches.unshift(msgs);
      if (enough(msgs)) break;
      await this.desktop.wheel(cx, cy, notches);
      await this.sleep(1300); // WhatsApp loads older messages
    }
    return batches;
  }

  /** Puts back the window that was in front before. */
  async restore() {
    if (this.before) await this.desktop.activate(this.before, false).catch(() => {});
    this.before = null;
  }
}

module.exports = { WhatsApp, sameChat, sameName, norm };
