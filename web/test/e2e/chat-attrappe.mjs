// An imitation of a messenger's group chat as a web page, for tests: photographed in a headless browser it
// gives chat screenshots without any real person on them, and the test knows where every name is.
const SENDERS = { // made-up people; the colours are of the kind messengers give to group members
  anna: { name: 'Anna Beispiel', light: '#1fa855', dark: '#06cf9c' },
  berta: { name: 'Berta M.', light: '#d62b6a', dark: '#ff72a1', phone: '+00 000 1234567' },
  carl: { name: 'Carl', light: '#7f66ff', dark: '#a791ff' },
  dora: { name: 'Dora Muster-Probe', light: '#e26c00', dark: '#fa6533' },
};
const LOOK = {
  light: { wall: '#efeae2', header: '#ffffff', headText: '#111b21', in: '#ffffff', out: '#d9fdd3', text: '#111b21', meta: '#667781', pill: '#ffffff', link: '#027eb5', quote: '#f5f6f6' },
  dark: { wall: '#0b141a', header: '#1f2c34', headText: '#e9edef', in: '#202c33', out: '#005c4b', text: '#e9edef', meta: '#8696a0', pill: '#182229', link: '#53bdeb', quote: '#1a2329' },
};

/** A group chat as a page. `messages`: { from, text, time, quote?: { from, text }, link? } | { date } | { own, text, time } */
export function chatPage(theme, avatars, messages) {
  const c = LOOK[theme];
  const colour = (id) => SENDERS[id][theme];
  let lastFrom = null;
  const rows = messages.map((m) => {
    if (m.date) { lastFrom = null; return `<div class="pill" data-kind="date">${m.date}</div>`; }
    if (m.photo) {
      // a photo of a house-number sign, sent into the chat: a textured wall, the blue sign with white writing
      const first = lastFrom !== m.from; lastFrom = m.from;
      const avatar = avatars ? (first ? `<div class="avatar" data-kind="avatar" style="background:linear-gradient(135deg, ${colour(m.from)}, #888)"></div>` : '<div class="avatar none"></div>') : '';
      const nameLine = first ? `<div class="nameline"><span class="name" data-kind="name" data-sender="${m.from}" style="color:${colour(m.from)}">${SENDERS[m.from].name}</span></div>` : '';
      return `<div class="row">${avatar}<div class="bubble in">${nameLine}<div class="photo"><div class="sign" data-kind="sign">${m.photo}</div></div><span class="meta"><span data-kind="time">${m.time}</span></span></div></div>`;
    }
    if (m.own) { lastFrom = null; return `<div class="row own"><div class="bubble out"><span class="text" data-kind="text">${m.text}</span><span class="meta"><span data-kind="time">${m.time}</span> <span class="ticks">✓✓</span></span></div></div>`; }
    const first = lastFrom !== m.from; lastFrom = m.from;
    const s = SENDERS[m.from];
    const nameLine = first ? `<div class="nameline"><span class="name" data-kind="name" data-sender="${m.from}" style="color:${colour(m.from)}">${s.phone ? '<span class="tilde">~ </span>' : ''}${s.name}</span>${s.phone ? `<span class="phone" data-kind="phone">${s.phone}</span>` : ''}</div>` : '';
    const quote = m.quote ? `<div class="quote" style="border-color:${colour(m.quote.from)}"><div class="name" data-kind="quotename" data-sender="${m.quote.from}" style="color:${colour(m.quote.from)}">${SENDERS[m.quote.from].name}</div><div class="qtext" data-kind="text">${m.quote.text}</div></div>` : '';
    const link = m.link ? ` <span class="link" data-kind="link">${m.link}</span>` : '';
    const avatar = avatars ? (first ? `<div class="avatar" data-kind="avatar" style="background:linear-gradient(135deg, ${colour(m.from)}, #888)"></div>` : '<div class="avatar none"></div>') : '';
    return `<div class="row">${avatar}<div class="bubble in">${nameLine}${quote}<span class="text" data-kind="text">${m.text}</span>${link}<span class="meta"><span data-kind="time">${m.time}</span></span></div></div>`;
  }).join('\n');
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; } html, body { margin: 0; }
    body { font: 14.2px/19px Roboto, "Helvetica Neue", Arial, sans-serif; background: ${c.wall}; color: ${c.text}; }
    .status { height: 24px; background: ${c.header}; color: ${c.headText}; font-size: 12px; padding: 4px 14px; }
    header { height: 56px; background: ${c.header}; color: ${c.headText}; display: flex; align-items: center; gap: 10px; padding: 0 12px; }
    header .pic { width: 36px; height: 36px; border-radius: 50%; background: linear-gradient(45deg, #c7a, #47c); }
    header b { display: block; font-size: 16px; } header small { color: ${c.meta}; font-size: 12px; }
    main { padding: 6px 0 20px; }
    .row { display: flex; align-items: flex-start; gap: 6px; padding: 1px 10px; margin-top: 2px; } .row.own { justify-content: flex-end; }
    .avatar { width: 28px; height: 28px; border-radius: 50%; flex: none; margin-top: 2px; } .avatar.none { background: none; }
    .bubble { max-width: 78%; padding: 6px 8px 7px 9px; border-radius: 8px; position: relative; } .bubble.in { background: ${c.in}; } .bubble.out { background: ${c.out}; }
    .nameline { display: flex; justify-content: space-between; gap: 18px; font-size: 12.8px; font-weight: 500; line-height: 17px; margin-bottom: 1px; }
    .tilde { color: ${c.meta}; } .phone { color: ${c.meta}; font-weight: 400; font-size: 11px; }
    .quote { background: ${c.quote}; border-left: 4px solid; border-radius: 5px; padding: 4px 10px 5px 8px; margin: 2px 0 4px; font-size: 13px; }
    .quote .name { font-weight: 500; font-size: 12.8px; line-height: 17px; } .qtext { color: ${c.meta}; }
    .meta { float: right; margin: 6px 0 -4px 12px; font-size: 11px; color: ${c.meta}; } .ticks { color: #53bdeb; }
    .link { color: ${c.link}; }
    .photo { width: 230px; height: 170px; border-radius: 6px; margin: 2px 0 4px; display: flex; align-items: center; justify-content: center;
      background: repeating-linear-gradient(37deg, #b9a48a 0 2px, #9c8a73 2px 3px, #c7b59c 3px 5px), #a8957c; }
    .sign { background: #1c3e8c; color: #fff; font: bold 15px Arial, sans-serif; padding: 9px 12px; border-radius: 3px; box-shadow: 0 0 0 2px #fff inset; }
    .pill { width: max-content; margin: 10px auto 8px; background: ${c.pill}; color: ${c.meta}; font-size: 12.5px; padding: 4px 12px; border-radius: 8px; }
  </style></head><body>
    <div class="status" data-kind="header">20:31</div>
    <header data-kind="header"><div class="pic"></div><div><b>Team Wien</b><small>Anna, Berta, Carl, Dora, Du</small></div></header>
    <main>${rows}</main></body></html>`;
}

export const DAY = [
  { date: 'Heute' },
  { from: 'anna', text: 'Porzellangasse 62', time: '13:42' },
  { from: 'berta', text: 'Rotenlöwengasse 22', time: '13:43' },
  { from: 'anna', text: 'Stiege 2', time: '13:50' },
  { own: true, text: 'Bin jetzt in der Liechtensteinstraße 30', time: '13:52' },
  { from: 'carl', text: '17 auch', time: '13:55', quote: { from: 'berta', text: 'Rotenlöwengasse 22' } },
  { from: 'dora', text: 'Pause um drei beim Lokal an der Ecke, wer kommt mit?', time: '14:05' },
  { from: 'dora', text: 'Meine Nummer falls wer anruft:', link: '+00 000 7654321', time: '14:06' },
  { from: 'berta', text: 'Grünentorgasse 9 komplett, niemand da im zweiten Stock', time: '14:10' },
  { own: true, text: 'Passt', time: '14:11' },
  { from: 'carl', text: 'Seegasse 4', time: '14:20' },
  { from: 'anna', photo: 'Schelleing. 31', time: '14:31' },
];
export const LATER = [
  { from: 'carl', text: 'Seegasse 6', time: '15:01' },
  { from: 'berta', text: 'Hahngasse 12', time: '15:03' },
  { from: 'anna', text: 'Pramergasse 3', time: '15:10', quote: { from: 'carl', text: 'Seegasse 6' } },
];

