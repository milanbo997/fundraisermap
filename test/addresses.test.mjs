import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseText, mergeMessages, resolveVisits, dayFromLabel } from '../src/core/addresses.mjs';

const batches = JSON.parse(readFileSync(new URL('./fixtures/2026-11-19-messages.json', import.meta.url), 'utf8'));

test('parseText', () => {
  assert.deepEqual(parseText('tigergasse 38'), { kind: 'address', street: 'tigergasse', numbers: ['38'] });
  assert.deepEqual(parseText('Josefstädterstraße 47-49'), { kind: 'address', street: 'Josefstädterstraße', numbers: ['47-49'] });
  assert.deepEqual(parseText('pfeil-gasse 20'), { kind: 'address', street: 'pfeil-gasse', numbers: ['20'] });
  assert.deepEqual(parseText('Piaristengasse 38, 36 und 31'), { kind: 'address', street: 'Piaristengasse', numbers: ['38', '36', '31'] });
  assert.deepEqual(parseText('Lerchenfelder Straße 106/2'), { kind: 'address', street: 'Lerchenfelder Straße', numbers: ['106'] });
  assert.deepEqual(parseText('3a'), { kind: 'numbers', numbers: ['3a'] });
  assert.deepEqual(parseText('26 - 28'), { kind: 'numbers', numbers: ['26-28'] });
  assert.equal(parseText('Dora die beste die es gibt'), null);
  assert.equal(parseText('😂😂'), null);
  assert.equal(parseText('Pause bis 15 Uhr'), null);
});

test('merge removes duplicates from overlapping screenshots and sorts by time', () => {
  const shuffled = [batches[2], batches[0], batches[0].slice(-3), batches[3], batches[1]];
  const merged = mergeMessages(shuffled);
  assert.equal(merged.length, batches.flat().length);
  assert.equal(merged[0].time, '13:38');
  assert.equal(merged.at(-1).time, '18:49');
});

test('resolves quotes, chains and number-only messages for 19.11.2026', () => {
  const visits = resolveVisits(mergeMessages(batches), { myName: 'Ich' });
  const got = visits.map((v) => `${v.time} ${v.person}: ${v.street} ${v.number} [${v.status}]`);
  assert.deepEqual(got, [
    '13:38 Anna: tigergasse 38 [ok]',
    '13:43 Ich: Piaristengasse 38 [ok]',
    '13:51 Ich: Piaristengasse 36 [ok]',
    '13:55 Ich: Piaristengasse 31 [ok]',
    '13:56 Anna: tigerstraße 34 [ok]',
    '14:02 Anna: tigerstraße 29 [ok]',
    '14:11 Teamleiter: Tigergasse 26-28 [ok]',
    '14:19 Berta: Piaristengasse 29 [ok]', // quotes my "31"
    '14:20 Teamleiter: Tigergasse 24 [ok]',
    '14:27 Berta: Piaristengasse 23 [ok]',
    '14:28 Teamleiter: Tigergasse 21 [ok]',
    '14:34 Anna: tigergasse 19 [ok]',
    '14:38 Anna: pfeil-gasse 20 [ok]',
    '14:43 Anna: pfeil-gasse 21 [ok]',
    '14:45 Ich: pfeil-gasse 32 [ok]', // quotes Anna's "21"
    '14:50 Ich: pfeil-gasse 17 [ok]',
    '14:55 Teamleiter: Pfeilgasse 23 [ok]',
    '15:00 Berta: Piaristengasse 13 [ok]', // quotes her own "23" = Piaristengasse
    '15:08 Teamleiter: Tigergasse 17 [ok]',
    '15:13 Berta: Piaristengasse 11 [ok]',
    '15:28 Anna: albertgasse 11 [ok]',
    '15:29 Berta: Piaristengasse 18 [ok]', // her own "11" = Piaristengasse, not Albertgasse
    '15:35 Anna: albertgasse 19 [ok]',
    '15:43 Anna: albertgasse 21 [ok]',
    '16:35 Anna: albertgasse 26 [unsicher]', // Anna wrote "21" twice (Pfeilgasse + Albertgasse)
    '16:36 Teamleiter: Josefstädterstraße 57 [ok]',
    '16:48 Anna: albertgasse 24 [unsicher]',
    '16:50 Teamleiter: Josefstädterstraße 53 [ok]',
    '16:54 Teamleiter: Josefstädterstraße 47-49 [ok]',
    '17:05 Berta: Pfeilgasse 26 [ok]',
    '17:16 Berta: Albertgasse 14 [ok]',
    '17:30 Anna: albertgasse 12 [ok]',
    '17:37 Berta: albertgasse 10 [ok]',
    '17:45 Berta: albertgasse 3a [unsicher]', // no quote
    '17:54 Anna: albertgasse 5 [unsicher]', // no quote
    '17:56 Ich: Josefstädterstraße 46 [ok]',
    '17:57 Ich: Josefstädterstraße 38 [ok]',
    '18:10 Anna: lerchenfelderstraße 106 [ok]',
    '18:37 Ich: Josefstädterstraße 29 [ok]',
    '18:43 Anna: lerchenfelderstraße 104 [ok]',
    '18:49 Anna: tigergasse 4 [ok]',
  ]);
});

test('second shift: bare numbers without own street, typos, chatter', () => {
  const day2 = JSON.parse(readFileSync(new URL('./fixtures/einsatz-2-messages.json', import.meta.url), 'utf8'));
  const visits = resolveVisits(mergeMessages(day2), { myName: 'Ich' });
  const byTime = (t) => visits.filter((v) => v.time === t).map((v) => `${v.person}: ${v.street} ${v.number} [${v.status}]`);
  assert.deepEqual(byTime('13:49'), ['Berta: Florianigasse 46 [unsicher]']); // no quote, no own street yet -> latest in chat
  assert.match(visits.find((v) => v.time === '13:49').note, /zuletzt im Chat genannte Gasse.*Lukas/);
  assert.deepEqual(byTime('13:58'), ['Berta: Florianigasse 51 [unsicher]']);
  assert.deepEqual(byTime('14:01'), ['Daniel: Josefstädterstraße 70 [ok]', 'Teamleiter: Josefstädterstraße 87 [ok]']);
  assert.deepEqual(byTime('14:07'), ['Berta: Florianigasse 42 [ok]']);
  assert.deepEqual(byTime('14:27'), ['Berta: Florianigasse 41 [unsicher]']);
  assert.deepEqual(byTime('14:28'), []); // chatter
  assert.deepEqual(byTime('14:49'), ['Berta: Fuhrmanngasse 17 [unsicher]']);
  assert.deepEqual(byTime('15:15'), ['Ich: Fuhrmanngasse 13 [ok]']);
  assert.deepEqual(byTime('15:33'), ['Ich: Fuhrmanngasse 4 [ok]']); // chain 13 -> 7 -> 6 -> 4
  assert.deepEqual(byTime('18:04'), ['Berta: Fuhrmanngasse 21 [unsicher]']);
  assert.equal(visits.length, 53); // 54 messages, one is chatter
});

test('staircases, "komplett", reversed ranges and dates from WhatsApp separators', () => {
  const [day1, more] = JSON.parse(readFileSync(new URL('./fixtures/alsergrund-messages.json', import.meta.url), 'utf8'));
  const v1 = resolveVisits(mergeMessages([day1]), { myName: 'Ich' });
  const at = (list, t) => list.filter((v) => v.time === t).map((v) => `${v.person}: ${v.street} ${v.number}${v.stiege ? ` St.${v.stiege}` : ''} [${v.status}]`);
  assert.deepEqual(at(v1, '10:11'), []); // meeting point, no address
  assert.deepEqual(at(v1, '13:50'), ['Teamleiter: Porzellangasse 62 St.2 [ok]']); // not "Porzellangasse 2"
  assert.deepEqual(at(v1, '13:54'), ['Teamleiter: Porzellangasse 62 St.4 [ok]']);
  assert.deepEqual(at(v1, '14:03'), ['Teamleiter: Porzellangasse 62 St.5 [ok]']);
  assert.deepEqual(at(v1, '14:08'), ['Paul: Stroheckgasse 6 [ok]']);
  assert.deepEqual(at(v1, '15:06'), ['Paul: Rögergasse 24-26 [ok]']);
  assert.deepEqual(at(v1, '15:23'), ['Ich: Rögergasse 18 [ok]']);
  assert.deepEqual(at(v1, '17:04'), ['Ich: Glasergasse 5 [ok]', 'Ich: Glasergasse 3 [ok]']);

  const v2 = resolveVisits(mergeMessages([more]), { myName: 'Ich' });
  const one = (t, day) => v2.filter((v) => v.time === t && v.day === day).map((v) => `${v.street} ${v.number}${v.stiege ? ` St.${v.stiege}` : ''}${v.note ? ` (${v.note})` : ''}`);
  assert.deepEqual(one('12:50', '2026-11-11'), ['Rötenlöwengasse 7 St.1 (Stiege 1)']);
  assert.deepEqual(one('13:02', '2026-11-11'), ['Rötenlöwengasse 5']);
  assert.deepEqual(one('13:23', '2026-11-11'), ['Rötenlöwengasse 8']);
  assert.deepEqual(one('13:45', '2026-11-11'), ['Georg Sigl Gasse 3']);
  assert.deepEqual(one('13:32', '2026-11-13'), ['Canisiusgasse 16 (komplett)']);
  // the typo "1û" is not guessed at, but listed as open so that it does not get lost
  assert.deepEqual(one('16:35', '2026-11-12'), ['null  (Nachricht nicht verstanden – bitte Adresse eintragen)', 'Lederergasse 16']);
  assert.deepEqual(one('13:29', '2026-11-12'), ['Skodagasse 14-16']);
  assert.deepEqual([...new Set(v2.map((v) => v.day))], ['2026-11-11', '2026-11-12', '2026-11-13']);
});

test('WhatsApp date separators become dates', async () => {
  const { dayFromLabel } = await import('../src/core/addresses.mjs');
  const today = '2026-11-20'; // a Friday
  assert.equal(dayFromLabel('12.11.2026', today), '2026-11-12');
  assert.equal(dayFromLabel('3.1.2027', today), '2027-01-03');
  assert.equal(dayFromLabel('Heute', today), '2026-11-20');
  assert.equal(dayFromLabel('Gestern', today), '2026-11-19');
  assert.equal(dayFromLabel('Montag', today), '2026-11-16');
  assert.equal(dayFromLabel('Freitag', today), '2026-11-13');
  assert.equal(dayFromLabel(null, today), null);
  assert.equal(dayFromLabel('irgendwas', today), null);
});

test('everyday messages: emoji, filler words, post codes, several addresses in one message', async () => {
  const { splitStatements } = await import('../src/core/addresses.mjs');
  assert.deepEqual(parseText('Porzellangasse 12 ✅'), { kind: 'address', street: 'Porzellangasse', numbers: ['12'] });
  assert.deepEqual(parseText('bin jetzt in der Porzellangasse 12'), { kind: 'address', street: 'Porzellangasse', numbers: ['12'] });
  assert.deepEqual(parseText('Porzellangasse 12, 1090 Wien'), { kind: 'address', street: 'Porzellangasse', numbers: ['12'] });
  assert.deepEqual(parseText('Porzellangasse 12 Top 5 (Hof)'), { kind: 'address', street: 'Porzellangasse', numbers: ['12'] });
  assert.deepEqual(parseText('Nr. 14'), { kind: 'numbers', numbers: ['14'] });
  // streets that begin with "Am", "Im", "Auf der" stay whole
  assert.equal(parseText('Im Werd 5').street, 'Im Werd');
  assert.equal(parseText('Auf der Schmelz 2').street, 'Auf der Schmelz');
  // not addresses
  for (const t of ['Pause 30', 'Treffpunkt 14', 'komme um 14:30', '15 min pause', '+43 660 1234567', 'Linie 5']) assert.equal(parseText(t), null, t);
  assert.deepEqual(splitStatements('Porzellangasse 12, Berggasse 5 und Seegasse 3'), ['Porzellangasse 12', 'Berggasse 5', 'Seegasse 3']);
  assert.deepEqual(splitStatements('Porzellangasse 12, 14 und 16'), ['Porzellangasse 12, 14 und 16']);
  const visits = resolveVisits([{ time: '10:00', sender: 'Anna', is_me: false, text: 'Porzellangasse 12\n14\nBerggasse 5 Stiege 2', quote: null }]);
  assert.deepEqual(visits.map((v) => `${v.street} ${v.number} ${v.status}`), ['Porzellangasse 12 ok', 'Porzellangasse 14 ok', 'Berggasse 5 ok']);
});

test('date separators: no year around New Year, month names, English', () => {
  assert.equal(dayFromLabel('31.12.', '2027-01-05'), '2026-12-31'); // not a day in the future
  assert.equal(dayFromLabel('12. November 2026', '2026-11-20'), '2026-11-12');
  assert.equal(dayFromLabel('Fr., 12. Nov.', '2026-11-20'), '2026-11-12');
  assert.equal(dayFromLabel('Monday', '2026-11-20'), '2026-11-16');
  assert.equal(dayFromLabel('12/11/2026', '2026-11-20'), '2026-11-12');
  assert.equal(dayFromLabel('32.13.2026', '2026-11-20'), null);
});

test('messages that are not quite an address: words after the number, chatter, staircases and doors', () => {
  // words after the number: the address counts, but is to be checked
  assert.deepEqual(parseText('Tigergasse 5 niemand da'), { kind: 'address', street: 'Tigergasse', numbers: ['5'], loose: 'niemand da' });
  const [v] = resolveVisits([{ time: '10:00', sender: 'Anna', is_me: false, text: 'Tigergasse 5 niemand da', quote: null }]);
  assert.equal(v.status, 'unsicher');
  // chatter with a number is not a house number of the last street
  for (const t of ['Noch 10', 'Habe 3', 'Bin um 14', 'Wir treffen uns um 5', 'Tigergasse 5 Uhr', 'noch 3 Häuser']) assert.equal(parseText(t), null, t);
  // staircase/door behind the house number, districts in front
  assert.deepEqual(parseText('Tigergasse 12/3-4').numbers, ['12']);
  assert.deepEqual(parseText('Tigergasse 5-7-9').numbers, ['5', '7', '9']);
  assert.equal(parseText('1., Tigergasse 5').street, 'Tigergasse');
  assert.equal(parseText('Ecke Tigergasse 5').street, 'Tigergasse');
  // not understood but clearly about a street: kept as an open row
  const open = resolveVisits([{ time: '10:05', sender: 'Ben', is_me: false, text: 'war in der Pfeilgasse bei nr 20 keiner da', quote: null }]);
  assert.deepEqual(open.map((x) => [x.street, x.status]), [[null, 'offen']]);
});

test('overlapping screenshots: a message with and without date separator is one message, the day carries over', async () => {
  const { normTime } = await import('../src/core/addresses.mjs');
  assert.deepEqual(['9:05', '2:05 PM', '12:10 am', '14:30'].map(normTime), ['09:05', '14:05', '00:10', '14:30']);
  const first = [{ time: '10:00', sender: 'A', text: 'Tigergasse 1', day: '2026-11-19' }, { time: '10:20', sender: 'A', text: '3', day: '2026-11-19' }];
  const second = [{ time: '10:20', sender: 'A', text: '3', day: null }, { time: '10:40', sender: 'A', text: '5', day: null }];
  const merged = mergeMessages([first, second]);
  assert.deepEqual(merged.map((m) => `${m.text}@${m.day}`), ['Tigergasse 1@2026-11-19', '3@2026-11-19', '5@2026-11-19']);
  // a short quote is not the beginning of a longer text ("2" is not "29")
  const v = resolveVisits([
    { time: '09:00', sender: 'A', is_me: false, text: 'Pfeilgasse 29', quote: null },
    { time: '09:10', sender: 'B', is_me: false, text: 'Tigergasse 2', quote: null },
    { time: '09:20', sender: 'C', is_me: false, text: '4', quote: { sender: 'B', is_me: false, text: 'Tigergasse 2' } },
  ]);
  assert.equal(v.at(-1).street, 'Tigergasse');
});
