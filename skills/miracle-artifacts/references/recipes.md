# Working examples

Read the one that matches the page. They show behaviour only; how the page looks comes from `miracle-artifact-design`.

## A dashboard that stays current

`data/readings.json` holds the rows. The headline is written by the same function that draws, so words and chart cannot disagree.

```html
<h1>The house is using <span id="now">...</span></h1>
<p id="asof">Waiting for the first reading.</p>
<div id="week"></div>
<script src="viz.js"></script>
<script src="app.js"></script>
```

```js
viz.chart('#week', { type: 'line', data: 'readings', x: 'at', y: 'kw', unit: 'kW', title: 'The last seven days' });
hub.data.on('readings', rows => {
  if (!rows || !rows.length) return;
  const last = rows[rows.length - 1];
  document.getElementById('now').textContent = last.kw.toFixed(1) + ' kW';
  document.getElementById('asof').textContent = 'Read at ' + new Date(last.at).toLocaleString();
});
```

Feed it from cron: `miracle.py data ID readings --append '{"at":"2026-12-23T14:00","kw":3.1}' --keep 2000`. Always show when the last reading was: a dead feed otherwise looks like calm.

## A calculator that remembers

Work out the answer on every `input`, save quietly, and never let a failed save break the sum. Capability: `store`.

```js
const field = document.getElementById('rate'), out = document.getElementById('out');
function show() { const v = parseFloat(field.value); out.textContent = v > 0 ? '$' + Math.round(3838 * v / 100).toLocaleString() : 'Enter a price'; }
field.addEventListener('input', () => { show(); hub.store.set('rate', field.value).catch(() => {}); });
hub.store.get('rate').then(v => { if (v) field.value = v; show(); }).catch(show);
show();
```

Put the result in `<output aria-live="polite">`. State the assumption beside it ("3,838 kWh, the same as this year").

## A checklist

Give every item a fixed id, and store the ids that are ticked, not positions: a new version of the page may reorder them.

```js
let done = new Set();
const boxes = [...document.querySelectorAll('input[type=checkbox][data-id]')];
const paint = () => boxes.forEach(b => { b.checked = done.has(b.dataset.id); });
hub.store.get('done').then(v => { done = new Set(v || []); paint(); }).catch(() => {});
boxes.forEach(b => b.addEventListener('change', () => {
  b.checked ? done.add(b.dataset.id) : done.delete(b.dataset.id);
  hub.store.set('done', [...done]).catch(() => { document.getElementById('msg').textContent = 'Not saved. This copy is read only.'; });
}));
```

## A form

Capability `submit`, and `onSubmit` in `artifact.json`. Real labels, one button, and three states: idle, sending, answered.

```js
form.addEventListener('submit', async e => {
  e.preventDefault();
  button.disabled = true; msg.textContent = 'Sending...';
  try {
    const r = await hub.submit(Object.fromEntries(new FormData(form)));
    msg.textContent = r.status === 'waiting' ? 'Sent. It is waiting to be read.' : 'Saved.';
    form.reset();
  } catch (err) { msg.textContent = 'Not sent: ' + err.message; }
  button.disabled = false;
});
```

## Options to choose between

Lay the options out so the difference shows (`miracle-artifact-design`, kind `comparison`), then either a form with `onSubmit: {"do": "resume", ...}` when an errand is waiting for the answer, or `petition.open` when a card with two to four choices is enough. The card is usually enough.

## One page for inside and outside

Check `hub.shared` once and take away what cannot work, instead of letting it fail:

```js
if (hub.shared) document.querySelectorAll('[data-inside]').forEach(el => el.remove());
```

## Seeing a state behind a click

`press.js`, run by `miracle.py check WORK --run press.js`:

```js
document.querySelector('#rate').value = '24';
document.querySelector('#rate').dispatchEvent(new Event('input', { bubbles: true }));
```
